import {
  ClientClosedError,
  ClientOfflineError,
  ConnectionTimeoutError,
  DisconnectsClientError,
  ErrorReply,
  RESP_TYPES,
  SocketClosedUnexpectedlyError,
  SocketTimeoutError,
  TimeoutError,
  TimeoutReadError,
} from '@redis/client';
import type {
  BlockSpan,
  IConnector,
  IEventEmitter,
  IHistogram,
  ILogger,
  ISpan,
  ITelemetry,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import { blockSpan, capture, captures, errorCauses, NOOP_TELEMETRY } from '@tessere/core';
import type { RedisClient } from './Client';
import { createRedisClient } from './Client';
import type { Call, RedisCommand, RedisConnectorRequest } from './Commands';
import { callOf, commandOf } from './Commands';
import type { RedisErrorCode } from './Errors';
import { Problem, RedisConnectorError } from './Errors';
import type { RedisConnectorConfig, Settings } from './Settings';
import { readSettings } from './Settings';

/** What a step stores: Redis's answer, as JSON data. */
export type RedisConnectorResponse = {
  readonly value: unknown;
};

/** The events a Redis connector emits. */
export type RedisConnectorEvent = 'call.completed' | 'call.retried' | 'call.failed';

/** What a `RedisConnector` may be made without. */
export type RedisConnectorOptions = {
  readonly description?: string | undefined;
  /** A client span for each attempt of a command, and its duration. Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/** The script type the connector provides. */
export const TYPE = 'RedisConnector';

// How the client reads Redis's whole numbers: as their text, so that one
// beyond 2^53 is told rather than rounded.
const TYPE_MAPPING = { [RESP_TYPES.NUMBER]: String };

// The errors Redis gives before it runs a command, which a retry may get past:
// it is loading its data, a script is running, or it asks to be asked again.
const NOT_RUN: ReadonlySet<string> = new Set(['LOADING', 'BUSY', 'TRYAGAIN', 'MASTERDOWN']);
const PERMISSION: ReadonlySet<string> = new Set(['NOPERM', 'NOAUTH', 'WRONGPASS']);

// How long to wait before the connection is made again: 50 milliseconds,
// then twice as long each time, up to 2 seconds.
const BACKOFF = 50;
const MAX_BACKOFF = 2000;

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * A message of Redis's, or of the client's, without what it quotes, which
 * can be a key or a value: `ERR unknown command 'x'` is `ERR unknown command '…'`.
 */
export function redacted(message: string): string {
  return message.replaceAll(/'[^']*'/g, "'…'").replaceAll(/"[^"]*"/g, '"…"');
}

// The message of an error, of this realm or another, as Node's own errors
// are under a test runner.
function messageOf(error: unknown): string {
  const message = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined;
  return redacted(typeof message === 'string' ? message : String(error));
}

// The first word of an error Redis gives, such as WRONGTYPE.
function redisErrorOf(error: ErrorReply): string | undefined {
  return /^[A-Z]+/.exec(error.message)?.[0];
}

// Whether an error says the connection failed: the client's own, or one of
// the socket's, such as ECONNRESET.
function isConnectionError(error: unknown): boolean {
  return (
    error instanceof SocketClosedUnexpectedlyError ||
    error instanceof ConnectionTimeoutError ||
    error instanceof SocketTimeoutError ||
    error instanceof ClientOfflineError ||
    (typeof error === 'object' && error !== null && 'syscall' in error)
  );
}

// A command's error, and whether it is safe to send the command again.
type Failure = { readonly error: RedisConnectorError; readonly retryable: boolean };
type Outcome = { readonly value: unknown } | { readonly failure: Failure };

// What an attempt failed with, which its span captures when it ends, if it
// qualifies (OBS-014): kept only while the connector captures `calls`.
type Captured = { error?: unknown };

/**
 * Runs one Redis command for each step that uses it: the script type
 * `RedisConnector`. A step names the command, its key, or its channel, and
 * what the command takes, in its options; its values are only ever sent where
 * Redis reads a value. The step stores Redis's answer as `value`.
 */
export class RedisConnector implements IConnector<RedisConnectorRequest, RedisConnectorResponse> {
  private readonly what: string;
  private readonly settings: Settings;
  private readonly client: RedisClient;
  private readonly description: string | undefined;
  private readonly telemetry: ITelemetry;
  private readonly durations: IHistogram;
  private readonly source: SourceLocation | undefined;
  // The name and attributes of each attempt's span, built the first time
  // telemetry is on, and kept, since they are the same for every call.
  private named: BlockSpan | undefined;
  // While the connection made when the service starts is being made, a
  // failure gives up rather than try again.
  private starting = false;
  private opened = false;
  private closed = false;
  // A connection that failed, and hasn't been made again.
  private outage = false;
  private lastError: unknown;

  /**
   * @param logger The system log, for a connection that fails and is made again.
   * @throws RedisConnectorConfigError if a setting is missing, holds what it
   *   can't, or doesn't go with another.
   */
  constructor(
    private readonly id: string,
    private readonly config: RedisConnectorConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<RedisConnectorEvent>,
    options: RedisConnectorOptions = {},
  ) {
    this.what = `RedisConnector '${id}'`;
    this.settings = readSettings(id, config);
    this.description = options.description;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.source = options.source;
    this.durations = this.telemetry.histogram('db.client.operation.duration', {
      description: 'Duration of database client operations',
      duration: true,
    });
    this.client = createRedisClient(this.settings, (retries) =>
      this.starting || this.closed ? false : Math.min(BACKOFF * 2 ** retries, MAX_BACKOFF),
    );
    // Without a listener, an error of the connection would end the process.
    this.client.on('error', (error) => {
      this.lost(error);
    });
    this.client.on('ready', () => {
      this.found();
    });
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getType(): string {
    return TYPE;
  }

  getConfig(): RedisConnectorConfig {
    return this.config;
  }

  /**
   * Connects when the service starts: signs in, selects the database, and
   * sends `PING`, within `timeout`, so that a server it can't reach, or
   * credentials Redis refuses, stop the start. With `verify` false, it
   * connects without waiting, and keeps trying.
   *
   * @throws RedisConnectorError naming the connector.
   */
  async connect(): Promise<void> {
    if (this.opened || this.closed) {
      return;
    }
    if (!this.settings.verify) {
      this.open();
      return;
    }
    this.opened = true;
    this.starting = true;
    const { timeout } = this.settings;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.client.connect().then(() => this.client.sendCommand(['PING'])),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Problem('REDIS_TIMEOUT', `Redis didn't answer within ${String(timeout)} milliseconds`));
          }, timeout);
        }),
      ]);
    } catch (error) {
      this.client.destroy();
      const { code, redisError } = this.codeOf(error);
      throw new RedisConnectorError(
        `${this.what} could not connect to Redis: ${messageOf(error)}`,
        code,
        this.id,
        undefined,
        redisError,
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
      this.starting = false;
    }
  }

  /**
   * Runs the step's command, and gives Redis's answer.
   *
   * @throws RedisConnectorError with the code of what went wrong:
   *   `REDIS_INVALID_REQUEST` for a request that isn't one, and
   *   `REDIS_READ_ONLY` for a command that writes on a `readOnly` connector,
   *   before anything is sent.
   */
  async do(request: RedisConnectorRequest): Promise<RedisConnectorResponse> {
    const start = performance.now();
    let call: Call;
    try {
      call = callOf(request, this.settings);
      if (call.writes && this.settings.readOnly) {
        throw new Problem('REDIS_READ_ONLY', `${call.command} writes, which a readOnly connector refuses`);
      }
    } catch (error) {
      const command = commandOf(request);
      throw this.failed(command, start, this.refused(command, error));
    }
    this.open();
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await this.attempt(call);
      if (!('failure' in outcome)) {
        this.events.emit('call.completed', { command: call.command, duration: since(start) });
        return { value: outcome.value };
      }
      const { error, retryable } = outcome.failure;
      if (!retryable || attempt > this.settings.retryCount || this.closed) {
        throw this.failed(call.command, start, error);
      }
      this.events.emit('call.retried', {
        command: call.command,
        attempt,
        redisError: error.redisError,
        error: error.message,
      });
      if (this.settings.retryDelay > 0) {
        await sleep(this.settings.retryDelay);
      }
    }
  }

  /**
   * Waits for the replies of the commands sent, for no longer than `timeout`,
   * and ends the connection (CONN-005).
   */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (!this.client.isReady) {
      this.client.destroy();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = await Promise.race([
      this.client.close().then(
        () => false,
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(true);
        }, this.settings.timeout);
      }),
    ]);
    clearTimeout(timer);
    if (late) {
      this.client.destroy();
    }
  }

  // Connects without waiting, once.
  private open(): void {
    if (this.opened || this.closed) {
      return;
    }
    this.opened = true;
    this.client.connect().catch(() => undefined);
  }

  // A connection that failed, which the client makes again: the first error
  // of an outage is written to the system log.
  private lost(error: unknown): void {
    this.lastError = error;
    if (this.starting || this.closed || this.outage) {
      return;
    }
    this.outage = true;
    this.logger.warn(`${this.what} has no connection to Redis, and tries again: ${messageOf(error)}`, {
      connector: this.id,
    });
  }

  private found(): void {
    this.lastError = undefined;
    if (!this.outage) {
      return;
    }
    this.outage = false;
    this.logger.info(`${this.what} is connected to Redis again`, { connector: this.id });
  }

  // One attempt of a call, in a client span of its own while telemetry is
  // on, named for the connector as the script reaches it, through a
  // reference, `RedisConnector(@cache)` (OBS-011), with the attribute that
  // the conventions' name is made of, the command. It starts before the
  // command is sent, so that the wait for a connection is inside it. While
  // the operator captures `calls`, it captures the causes of the error it
  // failed with.
  private async attempt(call: Call): Promise<Outcome> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.send(call);
    }
    const attributes: TelemetryAttributes = {
      'db.system.name': 'redis',
      'db.operation.name': call.command,
      'db.namespace': String(this.settings.database),
      'server.address': this.settings.host,
      'server.port': this.settings.port,
      'tessere.component.id': this.id,
    };
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.source });
    const named = this.named;
    const start = performance.now();
    const outcome = await this.telemetry.span(
      named.name,
      { kind: 'client', attributes: { ...named.attributes, ...attributes } },
      async (span) => {
        const captured = this.capturing(span);
        const sent = await this.send(call);
        if ('failure' in sent) {
          if (captured !== undefined) {
            captured.error = sent.failure.error;
          }
          span.setAttributes({ 'db.response.status_code': sent.failure.error.redisError });
          span.fail(sent.failure.error);
        }
        return sent;
      },
    );
    const failure = 'failure' in outcome ? outcome.failure.error : undefined;
    this.durations.record(since(start), {
      ...attributes,
      'error.type': failure?.code,
      'db.response.status_code': failure?.redisError,
    });
    return outcome;
  }

  // Gives an attempt's span what it failed with, which it captures when it
  // ends, if it qualifies (OBS-014): the causes of its error, those of Redis
  // or of the client, outermost first, as `tessere.error.causes`, the
  // connector's own message being the span's status. No key, field or value
  // is captured, nor a reply. Nothing is kept, nor any function made, unless
  // the operator captures `calls` and the span is recording.
  private capturing(span: ISpan): Captured | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const captured: Captured = {};
    capture(span, 'calls', () => ({ 'tessere.error.causes': errorCauses(captured.error) }));
    return captured;
  }

  // Sends a call, within the timeout, and reads its reply.
  private async send(call: Call): Promise<Outcome> {
    let reply: unknown;
    try {
      reply = await this.client.sendCommand<unknown>(call.args, {
        timeout: this.settings.timeout,
        // The timeout holds after the command left too, and its reply, if
        // it comes, is dropped.
        rejectInFlight: true,
        typeMapping: TYPE_MAPPING,
      });
    } catch (error) {
      return { failure: this.unsent(call, error) };
    }
    try {
      return { value: call.read(reply) };
    } catch (error) {
      const { code } = this.codeOf(error);
      return {
        failure: {
          error: new RedisConnectorError(
            `${this.what} ran ${call.command}, but ${messageOf(error)}`,
            code,
            this.id,
            call.command,
            undefined,
          ),
          retryable: false,
        },
      };
    }
  }

  // The failure of a call that got no reply, or an error, and whether it can
  // be sent again: when Redis can't have run it, or it reads.
  private unsent(call: Call, error: unknown): Failure {
    const { command } = call;
    const { code, redisError } = this.codeOf(error);
    const failure = (message: string, retryable: boolean): Failure => ({
      error: new RedisConnectorError(`${this.what} ${message}`, code, this.id, command, redisError, { cause: error }),
      retryable,
    });
    const { timeout } = this.settings;
    if (error instanceof ErrorReply) {
      return failure(
        `ran ${command}, which Redis refused: ${messageOf(error)}`,
        redisError !== undefined && NOT_RUN.has(redisError),
      );
    }
    if (error instanceof TimeoutError) {
      return failure(
        code === 'REDIS_CONNECTION'
          ? `could not send ${command} within ${String(timeout)} milliseconds, with no connection to Redis${this.lastError === undefined ? '' : `: ${messageOf(this.lastError)}`}`
          : `could not send ${command} within ${String(timeout)} milliseconds, behind other commands`,
        true,
      );
    }
    if (error instanceof TimeoutReadError) {
      return failure(
        `got no reply to ${command} within ${String(timeout)} milliseconds${call.writes ? ', and Redis may have run it' : ''}`,
        !call.writes,
      );
    }
    if (error instanceof ClientClosedError || error instanceof DisconnectsClientError) {
      return failure(`is closed, so ${command} wasn't sent, or its reply didn't come`, false);
    }
    if (isConnectionError(error)) {
      return failure(`lost its connection to Redis before the reply to ${command}: ${messageOf(error)}`, !call.writes);
    }
    return failure(`could not run ${command}: ${messageOf(error)}`, false);
  }

  // The code of an error, and Redis's word for it.
  private codeOf(error: unknown): { code: RedisErrorCode; redisError?: string | undefined } {
    if (error instanceof Problem) {
      return { code: error.code };
    }
    if (error instanceof ErrorReply) {
      const redisError = redisErrorOf(error);
      const code =
        redisError === 'WRONGTYPE'
          ? 'REDIS_WRONG_TYPE'
          : redisError !== undefined && PERMISSION.has(redisError)
            ? 'REDIS_PERMISSION'
            : 'REDIS_ERROR';
      return { code, redisError };
    }
    if (error instanceof TimeoutError) {
      return { code: this.client.isReady ? 'REDIS_TIMEOUT' : 'REDIS_CONNECTION' };
    }
    if (error instanceof TimeoutReadError) {
      return { code: 'REDIS_TIMEOUT' };
    }
    if (error instanceof ClientClosedError || error instanceof DisconnectsClientError || isConnectionError(error)) {
      return { code: 'REDIS_CONNECTION' };
    }
    return { code: 'REDIS_ERROR' };
  }

  // The error of a request refused before anything is sent.
  private refused(command: RedisCommand | undefined, error: unknown): RedisConnectorError {
    const { code } = this.codeOf(error);
    return new RedisConnectorError(
      `${this.what} can't run ${command ?? 'the request'}: ${messageOf(error)}`,
      code,
      this.id,
      command,
      undefined,
    );
  }

  // Reports a command that failed, and gives the error to throw for it.
  private failed(command: RedisCommand | undefined, start: number, error: RedisConnectorError): RedisConnectorError {
    this.events.emit('call.failed', {
      command,
      code: error.code,
      redisError: error.redisError,
      error: error.message,
      duration: since(start),
    });
    return error;
  }
}
