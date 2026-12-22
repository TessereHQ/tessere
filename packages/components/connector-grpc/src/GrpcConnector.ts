import type {
  BlockSpan,
  Config,
  IConnector,
  IEventEmitter,
  IHistogram,
  ILogger,
  ISpan,
  ITelemetry,
  SourceLocation,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  capturedBody,
  captures,
  errorCauses,
  headerAttributes,
  NOOP_TELEMETRY,
} from '@tessere/core';
import type {
  ClientReply,
  ClientTlsSettings,
  GrpcMethod,
  GrpcService,
  MetadataEntries,
  MetadataValues,
  StatusName,
} from '@tessere/grpc';
import {
  GrpcClient,
  GrpcError,
  ValueError,
  loadProtos,
  mergeMetadata,
  metadataValues,
  statusCode,
  writeMetadata,
} from '@tessere/grpc';

/** A `GrpcConnector`'s `Config`. */
export type GrpcConnectorConfig = Config &
  ClientTlsSettings & {
    /** The server, as `host:port`, or any target gRPC takes, such as `dns:///orders.internal:443`. */
    address: string;
    /** The text of the `.proto` files, one or a list, as `%file(...)%` reads them. */
    proto: string | readonly string[];
    /** The service it calls, with its package, such as `stock.v1.Inventory`. */
    service: string;
    /** Metadata for every call, by name. */
    metadata?: Readonly<Record<string, unknown>>;
    /** Milliseconds each call may take: 30000 if not given. */
    timeout?: number;
    /** Retries of a call that ended `UNAVAILABLE`, for methods safe to repeat: 2 if not given. */
    retryCount?: number;
    /** Milliseconds before the first retry, doubled for each after it: 200 if not given. */
    retryDelay?: number;
    /** The largest response message it takes, in bytes: 4 MiB if not given. */
    maxMessageSize?: number;
    /** Whether it connects when the service starts: false if not given. */
    verify?: boolean;
  };

/** What a `ConnectorStep` gives the connector in its `options`. */
export type GrpcConnectorRequest = {
  /** The name of a unary method of the connector's service, such as `Reserve`. */
  readonly method: string;
  /** The request message, as a value. The empty message if not given. */
  readonly body?: unknown;
  /** Metadata for this call, which replaces the connector's of the same names. */
  readonly metadata?: unknown;
  /** Milliseconds this call may take, in place of the connector's `timeout`. */
  readonly timeout?: number;
};

/**
 * What a step stores: the server's answer, whatever its status, so that the
 * workflow decides what the status means (CONN-009).
 */
export type GrpcConnectorResponse = {
  /** The status the call ended with: `OK`, or the server's other answer, such as `NOT_FOUND`. */
  readonly code: StatusName;
  /** The status's message, as the server gave it with a status other than `OK`: empty with `OK`. */
  readonly message: string;
  /**
   * The response message, as a value, with `OK`: an object, by the JSON names
   * of its fields, or the JSON form of a well-known type, such as a text for
   * `google.protobuf.Timestamp`. `null` with any other status.
   */
  readonly body: unknown;
  /** The response's headers and trailers, together. */
  readonly metadata: MetadataValues;
};

/** The events a gRPC connector emits. */
export type GrpcConnectorEvent = 'call.completed' | 'call.failed';

/** What a `GrpcConnector` may be made without. */
export type GrpcConnectorOptions = {
  readonly description?: string | undefined;
  /** A client span for each attempt of a call, and its duration (OBS-003, OBS-004). Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

const TYPE = 'GrpcConnector';
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_RETRY_COUNT = 2;
const DEFAULT_RETRY_DELAY = 200;
// How long the last retry waits, in milliseconds, for a connection that
// couldn't be made. The client tries again by itself, at growing intervals, and
// a call in between fails at once, even if the server is back. By default, the
// last retry comes 600 ms after the first failure, when the next try is at most
// 490 ms away: the rest is for connecting.
const LAST_RETRY_WAIT = 600;
// The metadata that carries the trace on: the connector's own, whatever a step gives.
const TRACE_METADATA: ReadonlySet<string> = new Set(['traceparent', 'tracestate']);
// The statuses of a call that got no answer, as an HTTP call that can't be
// completed gets none: the server couldn't be reached, or the connection
// dropped; the call took longer than its timeout; or it was cancelled, as
// the connector closed. A server that answers with one of them itself is
// taken the same way, since the connector can't tell the two apart. Every
// other status is the server's answer, which the step stores (CONN-009).
const NO_ANSWER: ReadonlySet<StatusName> = new Set(['UNAVAILABLE', 'DEADLINE_EXCEEDED', 'CANCELLED']);

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A call a request asks for, checked and encoded, with the request message
// as the step gave it, which its spans capture (OBS-014).
type Call = {
  readonly method: GrpcMethod;
  readonly body: unknown;
  readonly bytes: Uint8Array;
  readonly metadata: MetadataEntries;
  readonly timeout: number;
};

// What an attempt got back, which its span captures when it ends, if it
// qualifies (OBS-014): kept only while the connector captures `calls`.
type Exchange = {
  // The answer of an attempt that ended `OK`.
  reply?: ClientReply;
  // What an attempt that didn't end `OK` failed with.
  error?: unknown;
};

/**
 * Calls the unary methods of one service of a gRPC server: the script type
 * `GrpcConnector`. Each step names a method and gives its request message, in
 * its options, and stores the server's answer, whatever its status: the
 * status, its message, the response message and the metadata, so that the
 * workflow decides what a status such as `NOT_FOUND` means (CONN-009). A call
 * that gets no answer fails the step, with the status's code, such as
 * `GRPC_UNAVAILABLE`.
 */
export class GrpcConnector implements IConnector<GrpcConnectorRequest, GrpcConnectorResponse> {
  private readonly what: string;
  private readonly service: GrpcService;
  private readonly client: GrpcClient;
  private readonly metadata: MetadataEntries;
  private readonly timeout: number;
  private readonly retryCount: number;
  private readonly retryDelay: number;
  private readonly description: string | undefined;
  private readonly telemetry: ITelemetry;
  private readonly durations: IHistogram;
  private readonly serverAddress: { readonly address: string | undefined; readonly port: number | undefined };
  private readonly source: SourceLocation | undefined;
  // The name and attributes of each attempt's span, built the first time
  // telemetry is on, and kept, since they are the same for every call.
  private named: BlockSpan | undefined;

  /**
   * @param logger The system log, for its warnings.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go
   *   with another; GrpcError `GRPC_INVALID_PROTO` if the `.proto` files can't
   *   be read, or don't declare its service.
   */
  constructor(
    private readonly id: string,
    private readonly config: GrpcConnectorConfig,
    logger: ILogger,
    private readonly events: IEventEmitter<GrpcConnectorEvent>,
    options: GrpcConnectorOptions = {},
  ) {
    this.what = `GrpcConnector '${id}'`;
    if (typeof config.address !== 'string' || config.address === '') {
      throw new Error(`${this.what} has no address`);
    }
    // grpc-js would read `http` as a resolver it doesn't have, and each call
    // would fail without saying why.
    if (/^https?:\/\//i.test(config.address)) {
      throw new Error(`${this.what}: address must be host:port, not the URL '${config.address}'`);
    }
    if (typeof config.service !== 'string' || config.service === '') {
      throw new Error(`${this.what} has no service`);
    }
    for (const [name, value, least] of [
      ['timeout', config.timeout, 1],
      ['retryCount', config.retryCount, 0],
      ['retryDelay', config.retryDelay, 0],
      ['maxMessageSize', config.maxMessageSize, 1],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < least)) {
        throw new Error(`${this.what}: ${name} must be a whole number, ${String(least)} or more`);
      }
    }
    this.service = loadProtos(config.proto, this.what).service(config.service, this.what);
    try {
      this.metadata = writeMetadata(config.metadata, 'metadata');
    } catch (error) {
      throw new Error(`${this.what}: ${messageOf(error)}`, { cause: error });
    }
    if (config.tls === false && this.metadata.length > 0) {
      logger.warn('The connector sends its metadata unencrypted, since tls is false', { connector: id });
    }
    this.timeout = config.timeout ?? DEFAULT_TIMEOUT;
    this.retryCount = config.retryCount ?? DEFAULT_RETRY_COUNT;
    this.retryDelay = config.retryDelay ?? DEFAULT_RETRY_DELAY;
    this.description = options.description;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.source = options.source;
    this.client = new GrpcClient({
      address: config.address,
      what: this.what,
      tls: {
        tls: config.tls,
        tlsCa: config.tlsCa,
        tlsCert: config.tlsCert,
        tlsKey: config.tlsKey,
        serverName: config.serverName,
      },
      maxMessageSize: config.maxMessageSize,
    });
    this.serverAddress = hostAndPort(config.address);
    this.durations = this.telemetry.histogram('rpc.client.call.duration', {
      description: 'How long a gRPC call takes',
      duration: true,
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

  getConfig(): GrpcConnectorConfig {
    return this.config;
  }

  /**
   * Connects when the service starts, with `verify`, so that a server it
   * can't reach stops the start. Without it, the first call connects.
   *
   * @throws GrpcError `GRPC_UNAVAILABLE` naming the connector.
   */
  async connect(): Promise<void> {
    if (this.config.verify === true) {
      await this.client.waitForReady(this.timeout);
    }
  }

  /**
   * Calls the step's method with its request message, and gives the server's
   * answer, whatever its status.
   *
   * @throws GrpcError with the code of what went wrong: `GRPC_INVALID_REQUEST`
   *   for a request it can't make, before anything is sent;
   *   `GRPC_UNAVAILABLE`, `GRPC_DEADLINE_EXCEEDED` or `GRPC_CANCELLED` for a
   *   call that got no answer; `GRPC_INVALID_RESPONSE` for a response message
   *   it can't read.
   */
  async do(request: GrpcConnectorRequest): Promise<GrpcConnectorResponse> {
    const start = performance.now();
    const name = typeof request.method === 'string' ? request.method : '';
    let call: Call;
    try {
      call = this.prepare(request);
    } catch (error) {
      throw this.failed(name, start, error);
    }
    const { method } = call;
    for (let attempt = 1; ; attempt += 1) {
      let reply: ClientReply;
      try {
        reply = await this.attempt(call, attempt);
      } catch (error) {
        const status = error instanceof GrpcError ? error.status : undefined;
        if (status === 'UNAVAILABLE' && method.idempotent && attempt <= this.retryCount) {
          await new Promise((resolve) => setTimeout(resolve, this.retryDelay * 2 ** (attempt - 1)));
          if (attempt === this.retryCount) {
            // Without one by then, the call fails at once, and says why.
            await this.client.waitForReady(LAST_RETRY_WAIT).catch(() => undefined);
          }
          continue;
        }
        // The client throws for every status but OK, as gRPC's clients do:
        // a status the server answered with is still its answer.
        if (error instanceof GrpcError && status !== undefined && !NO_ANSWER.has(status)) {
          return this.completed(name, start, attempt, {
            code: status,
            message: error.details ?? '',
            body: null,
            metadata: error.metadata ?? {},
          });
        }
        throw this.failed(name, start, error);
      }
      let body: unknown;
      try {
        body = method.responseType.decode(reply.bytes);
      } catch (error) {
        throw this.failed(
          name,
          start,
          new GrpcError(
            `${this.what}: the response of ${method.fullName} isn't a ${method.responseType.name}: ${messageOf(error)}`,
            'GRPC_INVALID_RESPONSE',
            'OK',
            { cause: error },
          ),
        );
      }
      return this.completed(name, start, attempt, { code: 'OK', message: '', body, metadata: reply.metadata });
    }
  }

  /** Closes the channel (CONN-005), which cancels the calls still going. */
  async close(): Promise<void> {
    this.client.close();
    await Promise.resolve();
  }

  // The call a request asks for, checked and encoded.
  private prepare(request: GrpcConnectorRequest): Call {
    const invalid = (message: string): GrpcError =>
      new GrpcError(`${this.what} can't make the call: ${message}`, 'GRPC_INVALID_REQUEST');
    if (typeof request.method !== 'string' || request.method === '') {
      throw invalid('the request has no method');
    }
    const method = this.service.methods.get(request.method);
    if (method === undefined) {
      throw invalid(
        `${this.service.name} has no method '${request.method}'. It has ${[...this.service.methods.keys()].join(', ')}`,
      );
    }
    if (method.kind !== 'unary') {
      throw invalid(`${method.fullName} is a ${method.kind} method, which the connector can't call yet`);
    }
    const timeout = request.timeout ?? this.timeout;
    if (!Number.isInteger(timeout) || timeout < 1) {
      throw invalid('timeout must be a whole number, 1 or more');
    }
    try {
      const metadata = mergeMetadata(this.metadata, writeMetadata(request.metadata, 'metadata'));
      return { method, body: request.body, bytes: method.requestType.encode(request.body, 'body'), metadata, timeout };
    } catch (error) {
      if (error instanceof ValueError) {
        throw invalid(error.message);
      }
      throw error;
    }
  }

  // One attempt of a call, in a client span of its own, named for the
  // connector as the script reaches it, through a reference,
  // `GrpcConnector(@stock)` (OBS-011), with the attributes that the
  // conventions' name is made of, the service and the method. It carries its
  // trace on in the call's metadata. While the operator captures `calls`, the
  // span captures what the attempt sent and got back.
  private async attempt(call: Call, attempt: number): Promise<ClientReply> {
    const { method } = call;
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.client.call(method, call.bytes, call.metadata, call.timeout);
    }
    const attributes = {
      'rpc.system': 'grpc',
      'rpc.service': method.service,
      'rpc.method': method.name,
      'server.address': this.serverAddress.address,
      'server.port': this.serverAddress.port,
    };
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.source });
    const named = this.named;
    const start = performance.now();
    // The span fails with the status's name, as OpenTelemetry's conventions
    // for RPC say: the error leaves the span as a value, so that the span
    // doesn't take its code instead.
    const outcome = await this.telemetry.span(
      named.name,
      {
        kind: 'client',
        attributes: { ...named.attributes, ...attributes, 'tessere.attempt': attempt > 1 ? attempt : undefined },
      },
      async (span): Promise<{ reply: ClientReply } | { error: unknown; status: StatusName }> => {
        const carrier: Record<string, string> = {};
        this.telemetry.inject(carrier);
        const metadata =
          Object.keys(carrier).length === 0
            ? call.metadata
            : [...call.metadata.filter(([name]) => !TRACE_METADATA.has(name)), ...Object.entries(carrier)];
        const exchange = this.capturing(span, call, metadata);
        try {
          const reply = await this.client.call(method, call.bytes, metadata, call.timeout);
          span.setAttributes({ 'rpc.grpc.status_code': 0 });
          if (exchange !== undefined) {
            exchange.reply = reply;
          }
          return { reply };
        } catch (error) {
          if (exchange !== undefined) {
            exchange.error = error;
          }
          const status = error instanceof GrpcError && error.status !== undefined ? error.status : 'UNKNOWN';
          span.setAttributes({ 'rpc.grpc.status_code': statusCode(status) });
          span.fail(status);
          return { error, status };
        }
      },
    );
    const status = 'reply' in outcome ? 'OK' : outcome.status;
    this.durations.record(since(start), {
      ...attributes,
      'rpc.grpc.status_code': statusCode(status),
      'error.type': status === 'OK' ? undefined : status,
      'tessere.component.id': this.id,
    });
    if ('error' in outcome) {
      throw outcome.error;
    }
    return outcome.reply;
  }

  // Gives an attempt's span what it sent and got back, which it captures when
  // it ends, if it qualifies (OBS-014): the metadata the operator names, of
  // the request and of the response, its headers and trailers together,
  // never a header of OBS-012, with binary values in Base64, as a script
  // reads them; the request message as the step gave it; the response
  // message, decoded from the bytes the attempt holds, or, if they can't be
  // decoded, their size; the status's message, for a status other than `OK`;
  // and the causes of the error a call that got no answer failed with.
  // Nothing is kept, nor any function made, unless the operator captures
  // `calls` and the span is recording.
  private capturing(span: ISpan, call: Call, metadata: MetadataEntries): Exchange | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const exchange: Exchange = {};
    capture(span, 'calls', () => {
      const { reply, error } = exchange;
      const answered = error instanceof GrpcError ? error : undefined;
      return {
        'tessere.error.causes': errorCauses(error),
        ...headerAttributes(this.telemetry, 'rpc.grpc.request.metadata.', metadataValues(metadata)),
        'tessere.rpc.request.body': capturedBody(call.body),
        ...headerAttributes(this.telemetry, 'rpc.grpc.response.metadata.', reply?.metadata ?? answered?.metadata),
        'tessere.rpc.status_message': answered?.details === '' ? undefined : answered?.details,
        'tessere.rpc.response.body': reply === undefined ? undefined : this.decoded(call.method, reply.bytes),
      };
    });
    return exchange;
  }

  // A response message as a span captures it: decoded, as the step gets it,
  // or, if it can't be, as its size, which the step's error then reports.
  private decoded(method: GrpcMethod, bytes: Uint8Array): unknown {
    try {
      return method.responseType.decode(bytes);
    } catch {
      return capturedBody(bytes);
    }
  }

  // Reports a call the server answered, and gives the answer.
  private completed(
    method: string,
    start: number,
    attempt: number,
    response: GrpcConnectorResponse,
  ): GrpcConnectorResponse {
    this.events.emit('call.completed', {
      method,
      code: response.code,
      duration: since(start),
      ...(attempt > 1 ? { attempts: attempt } : {}),
    });
    return response;
  }

  // Reports a call that failed, and gives the error to throw for it.
  private failed(method: string, start: number, error: unknown): GrpcError {
    const failure =
      error instanceof GrpcError
        ? error
        : new GrpcError(`${this.what}: the call of ${method} failed: ${messageOf(error)}`, 'GRPC_UNKNOWN', 'UNKNOWN', {
            cause: error,
          });
    this.events.emit('call.failed', {
      method,
      code: failure.code,
      ...(failure.status === undefined ? {} : { status: failure.status }),
      error: failure.message,
      duration: since(start),
    });
    return failure;
  }
}

// The host and port of an address, for the span, where it names them.
function hostAndPort(address: string): { address: string | undefined; port: number | undefined } {
  const target = address.replace(/^dns:(?:\/\/[^/]*\/)?/, '');
  const match = /^(\[[^\]]+\]|[^:/]+)(?::(\d+))?$/.exec(target);
  if (match === null) {
    return { address: undefined, port: undefined };
  }
  return { address: match[1]?.replace(/^\[|\]$/g, ''), port: match[2] === undefined ? undefined : Number(match[2]) };
}
