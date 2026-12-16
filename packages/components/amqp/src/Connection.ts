import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type * as Rhea from 'rhea';
import type { ILogger } from '@tessere/core';
import { rhea } from './Client';
import { AmqpError, toAmqpError } from './Errors';
import type { AmqpBroker, AmqpConnectionOptions } from './Settings';

/** How a connection to a broker is made. */
export type AmqpConnectionConfig = {
  /** The brokers, and how to sign in, from `amqpConnection`. */
  readonly connection: AmqpConnectionOptions;
  /** The component's id, which the container id holds, so that a broker's management pages name it. */
  readonly name: string;
  /** The component, as errors name it, such as `AmqpListener 'orders'`. */
  readonly what: string;
  /** The system log, for connections lost and restored. */
  readonly logger: ILogger;
  /** The fields that name the component in the system log's records, such as `{ listener: 'orders' }`. */
  readonly logFields: Readonly<Record<string, string>>;
  /** Milliseconds the first connection may take, signing in included: 30000 if not given. */
  readonly timeout?: number | undefined;
  /** Milliseconds before connecting again after a loss: from `initial`, doubled each time, up to `max`. */
  readonly reconnect?: { readonly initial: number; readonly max: number } | undefined;
};

/** What a connection tells the links on it. */
export type ConnectionWatcher = {
  /** The connection was lost: what was in flight on it is gone. */
  lost(): void;
  /** It was opened again, and its links attached again. */
  restored(): void;
  /**
   * The broker ended a session, and with it every link on it, without
   * detaching them: `error` is the broker's reason, if it gave one.
   */
  ended?(session: Rhea.Session, error: unknown): void;
};

const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_RECONNECT = { initial: 100, max: 60_000 };
// How long closing waits for the broker to answer.
const CLOSE_TIMEOUT = 5_000;
// The least time between two records of the same problem of a connection.
const LOG_INTERVAL = 60_000;
// The sessions of their own that a connection gives links, beside the one
// they share: RabbitMQ allows a connection 64 sessions by default.
const MAX_OWN_SESSIONS = 32;

// The parts of a rhea connection that its typings leave out.
type RheaInternals = {
  scheduled_reconnect?: ReturnType<typeof setTimeout> | undefined;
  socket?: { destroy(): void } | undefined;
  set_reconnect(reconnect: boolean): void;
};

function brokerName({ host, port }: AmqpBroker): string {
  return `${isIP(host) === 6 ? `[${host}]` : host}:${String(port)}`;
}

/**
 * One connection to a broker, made when it is first needed. It signs in,
 * connects again, to each broker in turn, when the connection is lost, and
 * counts its connections, so that what belongs to a lost one can be told
 * apart.
 */
export class AmqpConnection {
  private opening: Promise<Rhea.Connection> | undefined;
  private connections = 0;
  // Whether the connection is open now, rather than lost and being opened again.
  private up = false;
  // The connection being made or used: the events of any other, which was
  // closed, are ignored.
  private current: object | undefined;
  // Ends the connection being made, which close calls.
  private cancel: ((error: AmqpError) => void) | undefined;
  private readonly watchers = new Set<ConnectionWatcher>();
  private readonly logged = new Map<string, number>();
  // The broker of the latest attempt.
  private broker: AmqpBroker | undefined;
  // The sessions of their own that links have, and those ended by the
  // client, whose end the broker answers.
  private readonly own = new Set<Rhea.Session>();
  private readonly ending = new WeakSet<Rhea.Session>();

  constructor(private readonly config: AmqpConnectionConfig) {}

  /** Which connection this is: a count that grows each time it connects again. */
  get epoch(): number {
    return this.connections;
  }

  /** The broker of the latest attempt to connect, as `host:port`. */
  get brokerName(): string | undefined {
    return this.broker === undefined ? undefined : brokerName(this.broker);
  }

  /** Tells a watcher when the connection is lost and restored, until the function it gives is called. */
  watch(watcher: ConnectionWatcher): () => void {
    this.watchers.add(watcher);
    return () => {
      this.watchers.delete(watcher);
    };
  }

  /**
   * Connects and signs in, if it hasn't: resolves once the broker has opened
   * the connection. A connection that failed is tried again by the next call.
   *
   * @throws AmqpError if no broker can be reached in time, or one refuses the user.
   */
  open(): Promise<Rhea.Connection> {
    this.opening ??= this.connect().catch((error: unknown) => {
      this.opening = undefined;
      throw error;
    });
    return this.opening;
  }

  /**
   * The connection, once it is open: at once, or, when it was lost, once it
   * is opened again. A link must be attached on an open connection, since
   * the client drops the attach of a link opened while it reconnects.
   *
   * @throws AmqpError if it isn't open within the timeout.
   */
  async ready(timeout: number): Promise<Rhea.Connection> {
    const connection = await this.open();
    if (this.up) {
      return connection;
    }
    return new Promise<Rhea.Connection>((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(new AmqpError(`${this.config.what} is not connected to the broker`, 'AMQP_CONNECTION'));
      }, timeout);
      const stop = this.watch({
        lost: () => undefined,
        restored: () => {
          clearTimeout(timer);
          stop();
          resolve(connection);
        },
      });
    });
  }

  /**
   * A session of its own, for a link whose attach made the broker end the
   * session it shared with others, as RabbitMQ does for an address that the
   * user has no right to, so that the next refusal ends only that session.
   * The link attaches on it at once. There are at most 32 such sessions on a
   * connection: past them, it is undefined, and the link shares the session.
   */
  session(connection: Rhea.Connection): Rhea.Session | undefined {
    if (this.own.size >= MAX_OWN_SESSIONS) {
      return undefined;
    }
    const session = connection.create_session();
    session.begin();
    this.own.add(session);
    return session;
  }

  /** Ends a session of its own that a link no longer needs. */
  endSession(session: Rhea.Session): void {
    if (!this.own.delete(session)) {
      return;
    }
    this.ending.add(session);
    session.end();
  }

  /** Closes the connection. The next `open` makes another. */
  async close(): Promise<void> {
    const opening = this.opening;
    this.opening = undefined;
    this.current = undefined;
    this.up = false;
    this.cancel?.(new AmqpError(`${this.config.what} closed before it connected`, 'AMQP_CONNECTION'));
    this.cancel = undefined;
    if (opening === undefined) {
      return;
    }
    let connection: Rhea.Connection;
    try {
      connection = await opening;
    } catch {
      return;
    }
    this.stopReconnecting(connection);
    if (!connection.is_remote_open()) {
      connection.close();
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CLOSE_TIMEOUT);
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      connection.once('connection_close', done);
      connection.once('disconnected', done);
      connection.close();
    });
  }

  private connect(): Promise<Rhea.Connection> {
    const { connection, what } = this.config;
    const timeout = this.config.timeout ?? DEFAULT_TIMEOUT;
    const delays = this.config.reconnect ?? DEFAULT_RECONNECT;
    const container = rhea.create_container({ id: `tessere-${this.config.name}-${randomUUID().slice(0, 8)}` });
    const current = {};
    this.current = current;
    this.own.clear();
    let attempts = 0;
    const rheaConnection = container.connect({
      // Each attempt goes to the next broker.
      connection_details: () => {
        const broker = connection.brokers[attempts % connection.brokers.length] ?? { host: 'localhost', port: 5672 };
        attempts += 1;
        this.broker = broker;
        return {
          host: broker.host,
          port: broker.port,
          transport: connection.ssl === 'disable' ? 'tcp' : 'tls',
          options: this.socketOptions(broker),
        };
      },
      ...(connection.vhost === undefined ? {} : { hostname: `vhost:${connection.vhost}` }),
      sasl_mechanisms: this.mechanisms(),
      enable_sasl_external: connection.sasl === 'external',
      reconnect: true,
      initial_reconnect_delay: delays.initial,
      max_reconnect_delay: delays.max,
      all_errors_non_fatal: true,
    } as unknown as Rhea.ConnectionOptions);
    return new Promise<Rhea.Connection>((resolve, reject) => {
      let opened = false;
      const timer = setTimeout(() => {
        fail(
          new AmqpError(
            `${what} could not connect to the broker within ${String(timeout)} milliseconds`,
            'AMQP_CONNECTION',
          ),
        );
      }, timeout);
      const fail = (error: AmqpError): void => {
        if (opened) {
          return;
        }
        opened = true;
        clearTimeout(timer);
        this.cancel = undefined;
        this.stopReconnecting(rheaConnection);
        rheaConnection.close();
        // A broker that never answered keeps its socket open: closing the
        // connection can't end it.
        (rheaConnection as unknown as RheaInternals).socket?.destroy();
        reject(error);
      };
      this.cancel = fail;
      const about = (): string => `${what} could not connect to the broker ${this.brokerName ?? ''}`.trimEnd();
      rheaConnection.on('connection_open', () => {
        if (this.current !== current) {
          return;
        }
        this.connections += 1;
        this.up = true;
        if (!opened) {
          opened = true;
          clearTimeout(timer);
          this.cancel = undefined;
          resolve(rheaConnection);
          return;
        }
        this.config.logger.info('The connection to the AMQP broker was restored', {
          ...this.config.logFields,
          broker: this.brokerName,
        });
        for (const watcher of this.watchers) {
          watcher.restored();
        }
      });
      rheaConnection.on('connection_error', (context: Rhea.EventContext) => {
        const error = context.connection.error ?? context.error;
        if (!opened) {
          fail(toAmqpError(error, about()));
          return;
        }
        if (this.current === current) {
          this.problem('The AMQP broker closed the connection, which is opened again', error);
        }
      });
      rheaConnection.on('connection_close', () => undefined);
      // The broker ended a session, as RabbitMQ does, rather than detach the
      // link, for an address that the user has no right to. rhea tells the
      // links on it nothing, so the watchers are told. Without a listener,
      // rhea would throw the error, and the connection would be opened again.
      rheaConnection.on('session_close', (context: Rhea.EventContext) => {
        const session = context.session;
        // The broker answers the end of a session that a link no longer needed.
        if (this.current !== current || session === undefined || this.ending.has(session)) {
          return;
        }
        this.own.delete(session);
        const error: unknown = session.error;
        this.problem('The AMQP broker ended a session, and the links on it', error);
        for (const watcher of [...this.watchers]) {
          watcher.ended?.(session, error);
        }
      });
      rheaConnection.on('disconnected', (context: Rhea.EventContext) => {
        if (!opened) {
          // A start tries each broker once before it fails.
          if (attempts >= connection.brokers.length || context.reconnecting !== true) {
            fail(toAmqpError(context.error ?? 'the connection was closed', about()));
          }
          return;
        }
        if (this.current !== current) {
          return;
        }
        this.up = false;
        this.problem('The connection to the AMQP broker was lost, and is opened again', context.error);
        for (const watcher of this.watchers) {
          watcher.lost();
        }
      });
      rheaConnection.on('protocol_error', (context: Rhea.EventContext) => {
        if (this.current === current) {
          this.problem('The AMQP broker broke the protocol', context.error);
        }
      });
      rheaConnection.on('error', (error: unknown) => {
        if (!opened) {
          fail(toAmqpError(error, about()));
          return;
        }
        if (this.current === current) {
          this.problem('The AMQP connection failed', error);
        }
      });
    });
  }

  // What the socket needs: TLS's, when it is used.
  private socketOptions(broker: AmqpBroker): Record<string, unknown> {
    const { connection } = this.config;
    if (connection.ssl === 'disable') {
      return {};
    }
    return {
      // Only verify checks the broker's certificate, and that it names
      // the host. Without a CA of its own, Node's defaults are trusted.
      rejectUnauthorized: connection.ssl === 'verify',
      ...(connection.ca === undefined ? {} : { ca: connection.ca }),
      ...(connection.cert === undefined ? {} : { cert: connection.cert, key: connection.key }),
      // SNI names a host, never an address.
      ...(isIP(broker.host) === 0 ? { servername: broker.host } : {}),
    };
  }

  // The client always signs in, as RabbitMQ requires: by user and password,
  // as nobody, or by its certificate.
  private mechanisms(): unknown {
    const { connection } = this.config;
    const mechanisms = rhea.sasl.client_mechanisms() as unknown as {
      enable_plain(user: string, password: string): void;
      enable_anonymous(): void;
      enable_external(): void;
    };
    if (connection.sasl === 'plain') {
      mechanisms.enable_plain(connection.user ?? '', connection.password ?? '');
    } else if (connection.sasl === 'external') {
      mechanisms.enable_external();
    } else {
      mechanisms.enable_anonymous();
    }
    return mechanisms;
  }

  private stopReconnecting(connection: Rhea.Connection): void {
    const internals = connection as unknown as RheaInternals;
    internals.set_reconnect(false);
    clearTimeout(internals.scheduled_reconnect);
  }

  // A problem of the connection, which the client handles itself, written
  // to the system log at most once a minute for each kind.
  private problem(message: string, error: unknown): void {
    const text = error === undefined ? 'it gave no reason' : toAmqpError(error, 'AMQP').message.replace(/^AMQP: /, '');
    const key = `${message}:${text}`;
    const now = Date.now();
    const last = this.logged.get(key);
    if (last !== undefined && now - last < LOG_INTERVAL) {
      return;
    }
    this.logged.set(key, now);
    this.config.logger.warn(message, { ...this.config.logFields, broker: this.brokerName, error: text });
  }
}
