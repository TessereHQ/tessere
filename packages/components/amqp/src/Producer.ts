import type * as Rhea from 'rhea';
import type { ILogger } from '@tessere/core';
import { rhea } from './Client';
import { AmqpConnection } from './Connection';
import { AmqpError, toAmqpError } from './Errors';
import type { AmqpSimpleValue } from './Formats';
import type { AmqpConnectionOptions } from './Settings';

/** How a producer is made. */
export type AmqpProducerOptions = {
  /** The brokers, and how to sign in, from `amqpConnection`. */
  readonly connection: AmqpConnectionOptions;
  /** The component's id, which its connection's container id holds. */
  readonly name: string;
  /** The component, as errors name it, such as `AmqpConnector 'events'`. */
  readonly what: string;
  /** The system log. */
  readonly logger: ILogger;
  /** The fields that name the component in the system log's records, such as `{ connector: 'events' }`. */
  readonly logFields: Readonly<Record<string, string>>;
  /** Milliseconds that connecting, attaching to an address, and each send may take: 30000 if not given. */
  readonly timeout?: number | undefined;
  /** Milliseconds before connecting again after a loss, for a test. */
  readonly reconnect?: { readonly initial: number; readonly max: number } | undefined;
};

/** A message to send, as the client takes it. */
export type OutgoingMessage = {
  /** Its body: one data section. */
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly messageId: string;
  readonly correlationId?: string | undefined;
  readonly subject?: string | undefined;
  readonly replyTo?: string | undefined;
  /** Its application properties: a whole number is sent as a long, any other as a double. */
  readonly properties: readonly (readonly [string, AmqpSimpleValue])[];
  /** Its message annotations, each named `x-…`. */
  readonly annotations: readonly (readonly [string, AmqpSimpleValue])[];
  readonly durable: boolean;
  readonly priority?: number | undefined;
  /** Milliseconds it lives. */
  readonly ttl?: number | undefined;
};

const DEFAULT_TIMEOUT = 30_000;
// The links the producer keeps open, one for each address.
const MAX_LINKS = 100;

type Pending = {
  readonly resolve: () => void;
  readonly reject: (error: AmqpError) => void;
};

// A value of a property or an annotation, as AMQP types it: a whole number
// as a long, any other as a double, so that a consumer in another language
// reads the type it expects.
function typed(value: AmqpSimpleValue): unknown {
  if (typeof value !== 'number') {
    return value;
  }
  return Number.isSafeInteger(value) ? rhea.types.wrap_long(value) : rhea.types.wrap_double(value);
}

// One sending link, to one address.
class SenderLink {
  readonly attached: Promise<void>;
  private readonly pending = new Map<Rhea.Delivery, Pending>();
  private readonly waiting = new Set<() => void>();
  private error: AmqpError | undefined;
  private closed = false;
  // Whether the broker attached the link.
  private open = false;
  // Fails the attach that waits.
  private readonly refuse: (error: AmqpError) => void;

  constructor(
    private readonly sender: Rhea.Sender,
    readonly address: string,
    private readonly what: string,
    timeout: number,
    private readonly onClose: () => void,
  ) {
    let refuse: (error: AmqpError) => void = () => undefined;
    this.attached = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        refuse(new AmqpError(`${this.about()}: the broker didn't attach it in time`, 'AMQP_TIMEOUT'));
      }, timeout);
      refuse = (error) => {
        clearTimeout(timer);
        this.fail(error);
        reject(this.error ?? error);
      };
      sender.on('sender_open', (context: Rhea.EventContext) => {
        // A broker that refuses a link attaches it without a target, and
        // detaches it with the error.
        if ((context.sender?.target as { address?: unknown } | undefined)?.address === undefined) {
          return;
        }
        clearTimeout(timer);
        this.open = true;
        resolve();
      });
      sender.on('sender_close', (context: Rhea.EventContext) => {
        refuse(toAmqpError(context.sender?.error ?? 'the broker detached it', this.about()));
      });
    });
    this.refuse = refuse;
    // Nobody may wait for the link: its failure is the sends'.
    this.attached.catch(() => undefined);
    sender.on('sender_error', () => undefined);
    sender.on('sendable', () => {
      for (const wake of [...this.waiting]) {
        wake();
      }
    });
    sender.on('accepted', (context: Rhea.EventContext) => {
      this.settled(context, undefined);
    });
    sender.on('rejected', (context: Rhea.EventContext) => {
      const state = context.delivery?.remote_state as { error?: { condition?: unknown; description?: unknown } };
      const reason = state.error?.description;
      this.settled(
        context,
        new AmqpError(
          `${this.about()}: the broker rejected the message${typeof reason === 'string' && reason !== '' ? `: ${reason}` : ''}`,
          'AMQP_REJECTED',
          typeof state.error?.condition === 'string' ? state.error.condition : undefined,
        ),
      );
    });
    sender.on('released', (context: Rhea.EventContext) => {
      this.settled(
        context,
        new AmqpError(
          `${this.about()}: the broker didn't take the message: it routed it to no queue, or released it`,
          'AMQP_RELEASED',
        ),
      );
    });
    sender.on('modified', (context: Rhea.EventContext) => {
      this.settled(context, new AmqpError(`${this.about()}: the broker didn't take the message`, 'AMQP_RELEASED'));
    });
  }

  /**
   * Sends a message once the link has credit, and resolves once the broker
   * has accepted it.
   */
  async send(message: Rhea.Message, timeout: number): Promise<void> {
    const deadline = Date.now() + timeout;
    await this.attached;
    // The session may have ended right after the broker attached the link,
    // in the same read: the link is gone, though it seemed attached.
    while (this.error !== undefined || !this.sender.sendable()) {
      if (this.error !== undefined) {
        throw this.error;
      }
      await this.wait(deadline - Date.now());
    }
    return new Promise<void>((resolve, reject) => {
      const delivery = this.sender.send(message);
      const timer = setTimeout(
        () => {
          this.pending.delete(delivery);
          reject(
            new AmqpError(
              `${this.about()}: the broker didn't settle the message in time: whether it has it is not known`,
              'AMQP_TIMEOUT',
            ),
          );
        },
        Math.max(deadline - Date.now(), 0),
      );
      this.pending.set(delivery, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  /**
   * The broker ended a session, as RabbitMQ does for an address that the
   * user has no right to. When it was the link's, the link is gone: the
   * attach that waits fails with the broker's error; the sends of a link
   * that was attached, whose session may have ended for another link's sake,
   * fail as when the connection is lost.
   *
   * @returns whether the link's attach ended it.
   */
  ended(session: Rhea.Session, reason: unknown): boolean {
    if (this.sender.session !== session) {
      return false;
    }
    if (!this.open) {
      this.refuse(toAmqpError(reason ?? 'it gave no reason', `${this.about()}: the broker ended the link's session`));
      return true;
    }
    this.lost("the link's session ended");
    this.fail(new AmqpError(`${this.about()}: the broker ended the link's session`, 'AMQP_CONNECTION'));
    return false;
  }

  /**
   * Fails every send in flight: the connection, or the session, that carried
   * them is gone. A link that the producer closed, whose detach the broker
   * hasn't answered, is gone with them.
   */
  lost(why = 'the connection was lost'): void {
    const error = new AmqpError(
      `${this.about()}: ${why} before the broker settled the message: whether it has it is not known`,
      'AMQP_CONNECTION',
    );
    for (const [delivery, pending] of this.pending) {
      this.pending.delete(delivery);
      pending.reject(error);
    }
    if (this.closed) {
      this.refuse(new AmqpError(`${this.about()}: ${why}`, 'AMQP_CONNECTION'));
    }
  }

  close(): void {
    this.closed = true;
    this.sender.close();
  }

  private about(): string {
    return `${this.what} could not send to '${this.address}'`;
  }

  private wait(milliseconds: number): Promise<void> {
    if (milliseconds <= 0) {
      return Promise.reject(
        new AmqpError(`${this.about()}: the broker gave no credit to send in time`, 'AMQP_TIMEOUT'),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const wake = (): void => {
        clearTimeout(timer);
        this.waiting.delete(wake);
        if (this.error === undefined) {
          resolve();
        } else {
          reject(this.error);
        }
      };
      const timer = setTimeout(() => {
        this.waiting.delete(wake);
        reject(new AmqpError(`${this.about()}: the broker gave no credit to send in time`, 'AMQP_TIMEOUT'));
      }, milliseconds);
      this.waiting.add(wake);
    });
  }

  private settled(context: Rhea.EventContext, error: AmqpError | undefined): void {
    const delivery = context.delivery;
    const pending = delivery === undefined ? undefined : this.pending.get(delivery);
    if (delivery === undefined || pending === undefined) {
      return;
    }
    this.pending.delete(delivery);
    if (error === undefined) {
      pending.resolve();
    } else {
      pending.reject(error);
    }
  }

  // The link is gone: its sends fail, and the producer forgets it.
  private fail(error: AmqpError): void {
    if (this.error !== undefined) {
      return;
    }
    this.error = error;
    for (const [delivery, pending] of this.pending) {
      this.pending.delete(delivery);
      pending.reject(error);
    }
    for (const wake of [...this.waiting]) {
      wake();
    }
    this.onClose();
  }
}

/**
 * Sends messages to a broker's addresses, each on a link of its own, kept
 * for the next send, and resolves once the broker has accepted each. It
 * connects when it is first used, or with `connect`, and connects again when
 * the connection is lost.
 */
export class AmqpProducer {
  private readonly connection: AmqpConnection;
  // The links, in the order they were last used.
  private readonly links = new Map<string, SenderLink>();
  // Every link that isn't gone yet: those of links, and those closed for
  // the limit, whose detach, attach or sends the broker may not have
  // answered, which the end of their session or the connection fails.
  private readonly live = new Set<SenderLink>();
  // The addresses whose attach made the broker end the session, in the
  // order they did, until the connection is lost: their links are attached
  // on sessions of their own, so that the next refusal doesn't end the
  // others' links and fail their sends.
  private readonly refused = new Set<string>();
  // The sends in progress, which close waits for.
  private readonly sending = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly options: AmqpProducerOptions) {
    this.connection = new AmqpConnection({ ...options, timeout: this.timeout });
    this.connection.watch({
      lost: () => {
        this.refused.clear();
        for (const link of [...this.live]) {
          link.lost();
        }
      },
      restored: () => undefined,
      ended: (session, error) => {
        for (const link of [...this.live]) {
          if (link.ended(session, error)) {
            this.refused.delete(link.address);
            this.refused.add(link.address);
          }
        }
        // It remembers as many addresses as it keeps links.
        for (const oldest of this.refused) {
          if (this.refused.size <= MAX_LINKS) {
            break;
          }
          this.refused.delete(oldest);
        }
      },
    });
  }

  private get timeout(): number {
    return this.options.timeout ?? DEFAULT_TIMEOUT;
  }

  /**
   * Connects to a broker and signs in, if it hasn't.
   *
   * @throws AmqpError if no broker can be reached, or one refuses the user.
   */
  async connect(): Promise<void> {
    await this.connection.open();
  }

  /**
   * Sends messages to an address, all at once, and resolves once the broker
   * has accepted each.
   *
   * @throws AmqpError for the first message the broker didn't accept; its
   *   message says how many of the others it did.
   */
  async send(address: string, messages: readonly OutgoingMessage[]): Promise<void> {
    if (this.closed) {
      throw new AmqpError(`${this.options.what} is closed, and sends nothing`, 'AMQP_CONNECTION');
    }
    const sending = this.deliver(address, messages);
    this.sending.add(sending);
    try {
      await sending;
    } finally {
      this.sending.delete(sending);
    }
  }

  /**
   * Waits for the outcomes of the messages being sent, each for up to the
   * timeout, and closes the connection (CONN-005). Sends after it fail.
   */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.sending]);
    for (const link of this.live) {
      link.close();
    }
    this.links.clear();
    this.live.clear();
    await this.connection.close();
  }

  // Sends messages on the address's link, and resolves once the broker has
  // accepted each.
  private async deliver(address: string, messages: readonly OutgoingMessage[]): Promise<void> {
    const link = await this.link(address);
    const settled = await Promise.allSettled(messages.map((message) => link.send(this.message(message), this.timeout)));
    const failure = settled.find((result) => result.status === 'rejected');
    if (failure === undefined) {
      return;
    }
    const error = toAmqpError(failure.reason, `${this.options.what} could not send to '${address}'`);
    if (messages.length === 1) {
      throw error;
    }
    const accepted = settled.filter((result) => result.status === 'fulfilled').length;
    throw new AmqpError(
      `${error.message}. The broker accepted ${String(accepted)} of the ${String(messages.length)} messages`,
      error.code,
      error.condition,
      { cause: error.cause },
    );
  }

  // The link to an address: the one there is, or a new one.
  private async link(address: string): Promise<SenderLink> {
    const known = this.links.get(address);
    if (known !== undefined) {
      this.links.delete(address);
      this.links.set(address, known);
      await known.attached;
      return known;
    }
    const connection = await this.connection.ready(this.timeout);
    const session = this.refused.has(address) ? this.connection.session(connection) : undefined;
    // A modified outcome is the broker's, not rhea's released.
    const options = {
      target: { address },
      autosettle: true,
      treat_modified_as_released: false,
    } as Rhea.SenderOptions;
    const link = new SenderLink(
      (session ?? connection).open_sender(options),
      address,
      this.options.what,
      this.timeout,
      () => {
        this.live.delete(link);
        if (session !== undefined) {
          this.connection.endSession(session);
        }
        if (this.links.get(address) === link) {
          this.links.delete(address);
        }
      },
    );
    this.links.set(address, link);
    this.live.add(link);
    if (this.links.size > MAX_LINKS) {
      const [oldest] = this.links.keys();
      if (oldest !== undefined) {
        // It stays live until the broker answers its detach.
        this.links.get(oldest)?.close();
        this.links.delete(oldest);
      }
    }
    await link.attached;
    return link;
  }

  private message(message: OutgoingMessage): Rhea.Message {
    const fields: Record<string, unknown> = {
      message_id: message.messageId,
      content_type: message.contentType,
      creation_time: new Date(),
      durable: message.durable,
      body: rhea.message.data_section(
        Buffer.from(message.body.buffer, message.body.byteOffset, message.body.byteLength),
      ),
    };
    for (const [name, value] of [
      ['correlation_id', message.correlationId],
      ['subject', message.subject],
      ['reply_to', message.replyTo],
      ['priority', message.priority],
      ['ttl', message.ttl],
    ] as const) {
      if (value !== undefined) {
        fields[name] = value;
      }
    }
    if (message.properties.length > 0) {
      fields.application_properties = Object.fromEntries(
        message.properties.map(([name, value]) => [name, typed(value)]),
      );
    }
    if (message.annotations.length > 0) {
      fields.message_annotations = Object.fromEntries(message.annotations.map(([name, value]) => [name, typed(value)]));
    }
    return fields as unknown as Rhea.Message;
  }
}
