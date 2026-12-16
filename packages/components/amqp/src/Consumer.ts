import type * as Rhea from 'rhea';
import type { ILogger } from '@tessere/core';
import { rhea } from './Client';
import { AmqpConnection } from './Connection';
import { AmqpError, toAmqpError } from './Errors';
import type { AmqpBody } from './Formats';
import { isBytes, scriptValue } from './Formats';
import type { AmqpConnectionOptions } from './Settings';

/** How a consumer is made. */
export type AmqpConsumerOptions = {
  /** The brokers, and how to sign in, from `amqpConnection`. */
  readonly connection: AmqpConnectionOptions;
  /** The component's id, which its connection's container id holds. */
  readonly name: string;
  /** The component, as errors name it, such as `AmqpListener 'orders'`. */
  readonly what: string;
  /** The system log. */
  readonly logger: ILogger;
  /** The fields that name the component in the system log's records, such as `{ listener: 'orders' }`. */
  readonly logFields: Readonly<Record<string, string>>;
  /** Milliseconds that connecting, and attaching each address, may take: 30000 if not given. */
  readonly timeout?: number | undefined;
  /** Milliseconds before connecting again after a loss, and attaching again after a detach, for a test. */
  readonly reconnect?: { readonly initial: number; readonly max: number } | undefined;
};

/** An address to read, and how many of its messages the broker may send ahead of their settlement. */
export type Subscription = { readonly address: string; readonly prefetch: number };

/** A message, as the consumer reads it. */
export type ConsumedMessage = {
  /** The address it was read from. */
  readonly address: string;
  readonly body: AmqpBody;
  /** As a text: a number as its digits, a UUID in its usual form, and other bytes in Base64. */
  readonly messageId: string | null;
  readonly correlationId: string | null;
  readonly subject: string | null;
  readonly replyTo: string | null;
  readonly to: string | null;
  readonly contentType: string | null;
  /** Milliseconds since the epoch. */
  readonly creationTime: number | null;
  /** Its application properties, as a script reads them. */
  readonly properties: Readonly<Record<string, unknown>>;
  /** Its message annotations, as a script reads them. */
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly durable: boolean;
  readonly priority: number;
  /** How many of its deliveries failed before, as the broker counts them. */
  readonly deliveryCount: number;
  /** Bytes of its body, for a body of data sections. */
  readonly size: number | undefined;
};

/**
 * How a delivery is settled: `accept`ed; `reject`ed, for the broker to
 * dead-letter; `release`d, back to the queue, which doesn't make it a failed
 * delivery; or `requeue`d, back to the queue, counting a failed delivery.
 */
export type Settlement = 'accept' | 'reject' | 'release' | 'requeue';

/** A message delivered, which the code it is given to settles once. */
export type AmqpDelivery = {
  readonly message: ConsumedMessage;
  /**
   * Aborted once the delivery can't be settled: its connection was lost, its
   * consumer stopped, or the broker settled it itself, as RabbitMQ does
   * after its consumer timeout. The broker delivers it again.
   */
  readonly signal: AbortSignal;
  /**
   * Settles it, unless it can't be: gives whether it did.
   *
   * @param reason For `reject`, why, which the broker may record.
   */
  settle(settlement: Settlement, reason?: string): boolean;
};

/** What a consumer tells the code it runs for. */
export type ConsumerHandlers = {
  /**
   * One message, which should be taken at once: the consumer goes on
   * reading while it is handled.
   */
  message(delivery: AmqpDelivery): void;
};

const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_RECONNECT = { initial: 1_000, max: 60_000 };

// One message's delivery, until it is settled.
type InFlight = { readonly controller: AbortController; settled: boolean };

/**
 * Settles deliveries so that the client writes each outcome but `accept` in
 * a disposition of its own. rhea 3 writes the dispositions of deliveries
 * settled together as ranges, and puts a delivery whose id follows the
 * first's in the first's range whatever its outcome, with the first's: a
 * reject after an accept would reach the broker as an accept. So accepts go
 * together, and any other outcome alone, each batch in a turn of the event
 * loop of its own, once the client has written the batch before it.
 */
export class Settler {
  private readonly queue: { readonly accept: boolean; readonly apply: () => void }[] = [];
  private scheduled = false;

  /** Applies a settlement in its turn. */
  settle(accept: boolean, apply: () => void): void {
    this.queue.push({ accept, apply });
    this.schedule();
  }

  /** Whether settlements wait for their turn. */
  get waiting(): boolean {
    return this.scheduled;
  }

  /** Resolves after the next turn, once the client has written what it settled. */
  turn(): Promise<void> {
    return new Promise((resolve) => {
      setImmediate(resolve);
    });
  }

  private schedule(): void {
    if (this.scheduled || this.queue.length === 0) {
      return;
    }
    this.scheduled = true;
    // After the client's own writes, which it makes on the next tick.
    setImmediate(() => {
      this.scheduled = false;
      this.run();
    });
  }

  private run(): void {
    const first = this.queue.shift();
    if (first === undefined) {
      return;
    }
    first.apply();
    if (first.accept) {
      while (this.queue[0]?.accept === true) {
        this.queue.shift()?.apply();
      }
    }
    this.schedule();
  }
}

// What a receiving link needs of its consumer.
type LinkHost = {
  readonly what: string;
  readonly settler: Settler;
  readonly logger: ILogger;
  readonly logFields: Readonly<Record<string, string>>;
  readonly reconnect: { readonly initial: number; readonly max: number };
  /** Whether it gives no more credit, as when it stops. */
  paused(): boolean;
  /** Whether the consumer has started, and isn't stopping. */
  running(): boolean;
  deliver(delivery: AmqpDelivery): void;
  reattach(link: ReceiverLink): void;
  /** A session of its own for a link, if the connection may have another. */
  session(connection: Rhea.Connection): Rhea.Session | undefined;
  endSession(session: Rhea.Session): void;
};

function text(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (isBytes(value)) {
    return value.byteLength === 16 ? rhea.uuid_to_string(Buffer.from(value)) : Buffer.from(value).toString('base64');
  }
  return typeof value === 'string' ? value : String(scriptValue(value));
}

function time(value: unknown): number | null {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    const date = value as Date;
    return Number.isNaN(date.getTime()) ? null : date.getTime();
  }
  return typeof value === 'number' ? value : null;
}

function record(value: unknown): Record<string, unknown> {
  const read = scriptValue(value);
  return typeof read === 'object' && read !== null && !Array.isArray(read) ? (read as Record<string, unknown>) : {};
}

const Section = (rhea.message.data_section(Buffer.alloc(0)) as object).constructor as new (...args: never[]) => {
  typecode: number;
  content: unknown;
  multiple?: boolean;
};

// A body as the client decodes it, as the formats read it.
// A message without a body is, as rhea writes it, an AMQP value of null.
function bodyOf(body: unknown): AmqpBody {
  if (body === undefined || body === null) {
    return { kind: 'none' };
  }
  if (body instanceof Section) {
    const parts: unknown[] = body.multiple === true ? (body.content as unknown[]) : [body.content];
    if (body.typecode === 0x75) {
      const chunks = parts.map((part) => (isBytes(part) ? part : new Uint8Array(0)));
      return { kind: 'data', bytes: new Uint8Array(Buffer.concat(chunks)) };
    }
    return { kind: 'sequence', values: parts };
  }
  return { kind: 'value', value: body };
}

/** A message as the client decodes it, as the consumer gives it. */
export function consumedMessage(address: string, decoded: unknown): ConsumedMessage {
  const message = (typeof decoded === 'object' && decoded !== null ? decoded : {}) as Record<string, unknown>;
  const body = bodyOf(message.body);
  return {
    address,
    body,
    messageId: text(message.message_id),
    correlationId: text(message.correlation_id),
    subject: text(message.subject),
    replyTo: text(message.reply_to),
    to: text(message.to),
    contentType: text(message.content_type),
    creationTime: time(message.creation_time),
    properties: record(message.application_properties),
    annotations: record(message.message_annotations),
    durable: message.durable === true,
    priority: typeof message.priority === 'number' ? message.priority : 4,
    deliveryCount: typeof message.delivery_count === 'number' ? message.delivery_count : 0,
    size: body.kind === 'data' ? body.bytes.byteLength : undefined,
  };
}

// One receiving link, to one address, which the consumer gives credit as
// its messages are settled.
class ReceiverLink {
  private receiver: Rhea.Receiver | undefined;
  private readonly inFlight = new Map<Rhea.Delivery, InFlight>();
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  // Ends the link as one the broker detached.
  private gone: ((error: AmqpError) => void) | undefined;
  // Why the link went while the consumer started, after the broker had
  // attached it, as when its session ended in the same read.
  private early: AmqpError | undefined;
  // Whether the broker attached the link.
  private open = false;
  // Whether its attach made the broker end the session, and the link is
  // attached on a session of its own from then on, until the connection is
  // lost; and that session.
  private alone = false;
  private session: Rhea.Session | undefined;

  constructor(
    private readonly host: LinkHost,
    readonly subscription: Subscription,
  ) {}

  /** Attaches the link: resolves once the broker has, or rejects when it refuses. */
  attach(connection: Rhea.Connection, timeout: number): Promise<void> {
    const { address } = this.subscription;
    this.open = false;
    this.session = this.alone ? this.host.session(connection) : undefined;
    const receiver = (this.session ?? connection).open_receiver({
      source: { address },
      credit_window: 0,
      autoaccept: false,
      autosettle: true,
    });
    this.receiver = receiver;
    const attached = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new AmqpError(`${this.about()}: the broker didn't attach it in time`, 'AMQP_TIMEOUT'));
      }, timeout);
      receiver.on('receiver_open', (context: Rhea.EventContext) => {
        // A broker that refuses a link attaches it without a source, and
        // detaches it with the error.
        if ((context.receiver?.source as { address?: unknown } | undefined)?.address === undefined) {
          return;
        }
        clearTimeout(timer);
        this.open = true;
        this.attempts = 0;
        this.credit();
        resolve();
      });
      const gone = (error: AmqpError): void => {
        clearTimeout(timer);
        reject(error);
        this.detached(error);
      };
      this.gone = gone;
      receiver.on('receiver_close', (context: Rhea.EventContext) => {
        gone(toAmqpError(context.receiver?.error ?? 'the broker detached it', this.about()));
      });
    });
    receiver.on('receiver_error', () => undefined);
    receiver.on('message', (context: Rhea.EventContext) => {
      this.received(context);
    });
    receiver.on('settled', (context: Rhea.EventContext) => {
      // The broker settled a delivery itself: it delivers it again.
      const delivery = context.delivery;
      const inFlight = delivery === undefined ? undefined : this.inFlight.get(delivery);
      if (delivery !== undefined && inFlight !== undefined && !inFlight.settled) {
        this.forget(delivery, inFlight);
        this.credit();
      }
    });
    receiver.on('receiver_drained', () => {
      // The broker's answer to a drain, after which it has no credit, not
      // even what a consumer that has resumed since then gave it.
      this.credit();
    });
    return attached;
  }

  /**
   * The broker ended a session, as RabbitMQ does for an address that the
   * user has no right to. When it was the link's, the link is gone, as one
   * the broker detached: an attach that waits fails with the broker's error.
   * A link whose attach ended it is attached on a session of its own from
   * then on, so that the next refusal doesn't end the other links too.
   */
  ended(session: Rhea.Session, reason: unknown): void {
    if (this.receiver?.session !== session) {
      return;
    }
    if (!this.open) {
      this.alone = true;
    }
    if (this.session === session) {
      this.session = undefined;
    }
    this.gone?.(toAmqpError(reason ?? 'it gave no reason', `${this.about()}: the broker ended the link's session`));
  }

  /** The consumer has started: a link that went meanwhile is attached again. */
  started(): void {
    const error = this.early;
    this.early = undefined;
    if (error !== undefined) {
      this.detached(error);
    }
  }

  /**
   * The connection was lost: the deliveries in flight are gone, and the
   * link that went is attached on the session it shares, as it was at first.
   */
  disconnected(): void {
    this.alone = false;
    this.lost();
  }

  /** Every delivery in flight is gone, with its connection or its link. */
  lost(): void {
    for (const [delivery, inFlight] of this.inFlight) {
      this.forget(delivery, inFlight);
    }
  }

  /** Detaches the link, which gives the broker back the deliveries in flight. */
  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.receiver?.close();
    this.receiver = undefined;
    this.endSession();
    this.lost();
  }

  /**
   * Takes back the credit the broker has left, without waiting for it: what
   * it has sent already still comes. The broker may have credit that the
   * client doesn't know of, so it is asked even when none seems left.
   */
  drain(): void {
    if (this.receiver?.is_open() === true) {
      this.receiver.drain_credit();
    }
  }

  // The credit the broker should have: what the subscription allows, less
  // the messages it holds. A link that isn't attached gets it once it is.
  credit(): void {
    const receiver = this.receiver;
    if (receiver?.is_open() !== true || this.host.paused()) {
      return;
    }
    // Until it is told not to, the client goes on draining, also over a
    // reconnect: each credit would be taken back at once.
    receiver.drain = false;
    const outstanding = (receiver as unknown as { credit: number }).credit;
    const room = this.subscription.prefetch - this.inFlight.size - outstanding;
    if (room > 0) {
      receiver.add_credit(room);
    }
  }

  private about(): string {
    return `${this.host.what} could not read '${this.subscription.address}'`;
  }

  private received(context: Rhea.EventContext): void {
    const delivery = context.delivery;
    // What still comes after the link's close goes back with the link: an
    // outcome would reach the broker too late to count.
    if (delivery === undefined || this.receiver === undefined) {
      return;
    }
    const inFlight: InFlight = { controller: new AbortController(), settled: false };
    this.inFlight.set(delivery, inFlight);
    const message = consumedMessage(this.subscription.address, context.message);
    this.host.deliver({
      message,
      signal: inFlight.controller.signal,
      settle: (settlement, reason) => {
        if (inFlight.settled || inFlight.controller.signal.aborted) {
          return false;
        }
        inFlight.settled = true;
        this.host.settler.settle(settlement === 'accept', () => {
          // The delivery may have gone with its connection meanwhile.
          if (inFlight.controller.signal.aborted) {
            return;
          }
          this.inFlight.delete(delivery);
          if (settlement === 'accept') {
            delivery.accept();
          } else if (settlement === 'reject') {
            delivery.reject({ condition: 'amqp:internal-error', description: reason ?? 'the consumer rejected it' });
          } else if (settlement === 'release') {
            delivery.release();
          } else {
            delivery.modified({ delivery_failed: true, undeliverable_here: false });
          }
          this.credit();
        });
        return true;
      },
    });
  }

  // Ends the link's session of its own, which it no longer needs.
  private endSession(): void {
    if (this.session !== undefined) {
      this.host.endSession(this.session);
      this.session = undefined;
    }
  }

  private forget(delivery: Rhea.Delivery, inFlight: InFlight): void {
    inFlight.settled = true;
    this.inFlight.delete(delivery);
    inFlight.controller.abort();
  }

  // The broker detached the link, as when its queue was deleted: it is
  // attached again, after a delay that grows, while the consumer runs.
  private detached(error: AmqpError): void {
    this.lost();
    if (this.receiver === undefined) {
      return;
    }
    if (!this.host.running()) {
      // As the consumer starts: once it has, the link is attached again.
      this.early = error;
      return;
    }
    this.receiver = undefined;
    this.endSession();
    const delays = this.host.reconnect;
    const delay = Math.min(delays.initial * 2 ** this.attempts, delays.max);
    this.attempts += 1;
    this.host.logger.warn('The AMQP broker detached a receiver, which is attached again', {
      ...this.host.logFields,
      address: this.subscription.address,
      error: error.message,
      delay,
    });
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.host.reattach(this);
    }, delay);
  }
}

/**
 * Reads messages from a broker's addresses, each on a link of its own, and
 * gives each to the code it runs for, to settle once. The broker sends each
 * link at most its `prefetch` messages ahead of their settlement. It
 * connects again when the connection is lost, and attaches the links again;
 * the deliveries in flight then can't be settled, and the broker delivers
 * them again.
 */
export class AmqpConsumer {
  private readonly connection: AmqpConnection;
  private readonly links: ReceiverLink[] = [];
  private readonly host: LinkHost;
  private handlers: ConsumerHandlers | undefined;
  private paused = false;
  private stopping = false;
  private started = false;

  constructor(private readonly options: AmqpConsumerOptions) {
    this.connection = new AmqpConnection({ ...options, timeout: this.timeout });
    this.connection.watch({
      lost: () => {
        for (const link of this.links) {
          link.disconnected();
        }
      },
      restored: () => undefined,
      ended: (session, error) => {
        for (const link of [...this.links]) {
          link.ended(session, error);
        }
      },
    });
    this.host = {
      what: options.what,
      settler: new Settler(),
      logger: options.logger,
      logFields: options.logFields,
      reconnect: options.reconnect ?? DEFAULT_RECONNECT,
      paused: () => this.paused,
      running: () => this.started && !this.stopping,
      deliver: (delivery) => {
        if (this.handlers === undefined || this.stopping) {
          delivery.settle('release');
          return;
        }
        this.handlers.message(delivery);
      },
      reattach: (link) => {
        void this.reattach(link);
      },
      session: (connection) => this.connection.session(connection),
      endSession: (session) => {
        this.connection.endSession(session);
      },
    };
  }

  private get timeout(): number {
    return this.options.timeout ?? DEFAULT_TIMEOUT;
  }

  /**
   * Connects, signs in, and attaches a link to each address. Resolves once
   * the broker has attached them all.
   *
   * @throws AmqpError if no broker can be reached, one refuses the user, or
   *   one refuses an address, as RabbitMQ refuses a queue that doesn't exist.
   */
  async start(subscriptions: readonly Subscription[], handlers: ConsumerHandlers): Promise<void> {
    this.handlers = handlers;
    this.paused = false;
    this.stopping = false;
    try {
      const connection = await this.connection.open();
      for (const subscription of subscriptions) {
        this.links.push(new ReceiverLink(this.host, subscription));
      }
      await Promise.all(this.links.map((link) => link.attach(connection, this.timeout)));
      this.started = true;
      for (const link of this.links) {
        link.started();
      }
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  /**
   * Gives the broker no more credit, and takes back what it has left, so
   * that it doesn't send a released message straight back. What it has sent
   * already still comes.
   */
  pause(): void {
    if (this.paused) {
      return;
    }
    this.paused = true;
    for (const link of this.links) {
      link.drain();
    }
  }

  /** Gives the broker credit again. */
  resume(): void {
    this.paused = false;
    for (const link of this.links) {
      link.credit();
    }
  }

  /**
   * Sends the outcomes that wait, and closes the links, which gives the
   * broker back what wasn't settled, and the connection.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.started = false;
    // Before the outcomes: the client takes the credit back on the next tick,
    // and they wait for a turn of the event loop.
    this.pause();
    // The broker doesn't count an outcome that comes after its link's close.
    // This ends, since a turn waits for nothing from the broker, and what
    // still comes, and is released, is at most the credit that it had. The
    // links stay meanwhile, to drop their outcomes if the connection is lost.
    while (this.host.settler.waiting) {
      await this.host.settler.turn();
    }
    for (const link of this.links.splice(0)) {
      link.close();
    }
    await this.connection.close();
  }

  // Attaches a link again, after the broker detached it.
  private async reattach(link: ReceiverLink): Promise<void> {
    if (!this.started || this.stopping || !this.links.includes(link)) {
      return;
    }
    try {
      const connection = await this.connection.ready(this.timeout);
      await link.attach(connection, this.timeout);
      this.options.logger.info('The AMQP broker attached a receiver again', {
        ...this.options.logFields,
        address: link.subscription.address,
      });
    } catch {
      // The link's close schedules the next attempt.
    }
  }
}
