import type {
  BlockSpan,
  Config,
  IConnector,
  IEventEmitter,
  IHistogram,
  ISpan,
  ITelemetry,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  capturedBody,
  captures,
  DomainError,
  errorCauses,
  errorType,
  headerAttributes,
  NOOP_TELEMETRY,
  redactedUrl,
} from '@tessere/core';
import {
  buildHeaders,
  getHeaderValue,
  mergeHeaders,
  parseResponseHeaders,
  parseResponseText,
  getFetchHeaders,
  getFetchBody,
  shouldRetry,
  sleep,
  withBodyContentType,
} from './util';

export const TYPE = 'HttpConnector';

// Milliseconds a call may take when the config gives no timeout, as the
// manifest's default.
const DEFAULT_TIMEOUT = 30_000;

/** The events an HTTP connector emits, one for each call and each retry. */
export type HttpConnectorEvent = 'call.completed' | 'call.retried' | 'call.failed';

// A call as its events report it, with the fields of a connector built on
// this one.
type Call = Readonly<Record<string, unknown>> & { method: HttpConnectorMethod; url: string };

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// What an attempt sent and got back, which its span captures when it ends,
// if it qualifies (OBS-014): kept only while the connector captures `calls`.
type Exchange = {
  // The response's headers, once it has them, and its body, parsed, or as
  // the text it was, if it couldn't be parsed.
  headers?: HttpConnectorHeaders;
  body?: unknown;
  // What the attempt failed with, if it got no response, or one it couldn't read.
  error?: unknown;
};

// One request, and its response, read in full, within `timeout`. What it
// gets, it gives `exchange` as it gets it, so that an attempt whose body
// can't be parsed still captures its text.
async function send(url: URL, init: RequestInit, timeout: number, exchange?: Exchange): Promise<HttpConnectorResponse> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
  const headers = parseResponseHeaders(response.headers);
  if (exchange !== undefined) {
    exchange.headers = headers;
  }
  const text = await response.text();
  if (exchange !== undefined) {
    exchange.body = text;
  }
  const data = parseResponseText(text, response.headers.get('content-type'));
  if (exchange !== undefined) {
    exchange.body = data;
  }
  return { status: response.status, statusText: response.statusText, headers, data };
}

export type HttpConnectorHeaders = Record<string, string | string[] | undefined>;

export enum HttpConnectorMethod {
  GET = 'GET',
  HEAD = 'HEAD',
  TRACE = 'TRACE',
  DELETE = 'DELETE',
  OPTIONS = 'OPTIONS',
  PATCH = 'PATCH',
  PUT = 'PUT',
  POST = 'POST',
}

export type HttpConnectorRequest = {
  headers?: HttpConnectorHeaders;
  method: HttpConnectorMethod;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
};

/**
 * What a connector built on the HTTP connector, such as the OpenAPI
 * connector, adds to a call. A script's `ConnectorStep` gives none of it.
 */
export type HttpCallOptions = {
  /**
   * Keys and values added to the URL after the request's `query`, in order.
   * A key may repeat, as for a list whose items each have it.
   */
  readonly query?: readonly (readonly [string, string])[] | undefined;
  /**
   * The path the call's events report, in place of the request's: such as
   * one with the names of its parameters, whose values can be personal data.
   */
  readonly eventPath?: string | undefined;
  /** More data for each of the call's events, such as the operation it is of. */
  readonly eventFields?: Readonly<Record<string, unknown>> | undefined;
  /** More attributes for the span of each attempt, such as the operation it is of. */
  readonly spanAttributes?: TelemetryAttributes | undefined;
  /**
   * The name and attributes of the block whose span each attempt is, in place
   * of the connector's, as `blockSpan` gives them, such as a GraphQL
   * connector's query, `Query(@orders)` (OBS-011). A connector built on this
   * one gives it only while telemetry is on, since it is built for telemetry
   * (OBS-006).
   */
  readonly span?: BlockSpan | undefined;
  /**
   * Whether the call is safe to repeat, in place of what its method says,
   * such as a GraphQL query, which is sent with POST, or a GraphQL mutation,
   * which is never safe to repeat. Undefined to go by the method.
   */
  readonly idempotent?: boolean | undefined;
};

/** What an `HttpConnector` may be made without. */
export type HttpConnectorOptions = {
  /** Where the script defines the connector, its `$source`. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
  /**
   * The type of the block that each attempt's span is named for, for a
   * connector built on this one, which gives its own id and source too, so
   * that the span is its own, such as `OpenApiConnector(@stock)` (OBS-011).
   * `HttpConnector` if not given.
   */
  readonly spanType?: string | undefined;
};

export type HttpConnectorResponse = {
  status: number;
  statusText: string;
  headers: HttpConnectorHeaders;
  data: unknown;
};

export type HttpConnectorConfig = Config & {
  baseUrl: string;
  /** Milliseconds a call may take before it fails. 30000 if not given. */
  timeout?: number;
  headers?: HttpConnectorHeaders;
  /**
   * How many times a call that fails is tried again, if its method is safe to
   * repeat. 0 if not given.
   */
  retryCount?: number;
  /** Milliseconds to wait before each retry, such as 500. 0 if not given. */
  retryDelay?: number;
};

export class HttpConnectorError extends DomainError {
  public readonly id: string;

  constructor(message: string, id: string) {
    super(message);

    this.id = id;
  }
}

export class HttpConnectorConfigError extends HttpConnectorError {
  public readonly field: keyof Pick<HttpConnectorConfig, 'retryCount' | 'retryDelay'>;
  public readonly value: unknown;

  constructor(
    message: string,
    id: string,
    field: keyof Pick<HttpConnectorConfig, 'retryCount' | 'retryDelay'>,
    value: unknown,
  ) {
    super(message, id);

    this.field = field;
    this.value = value;
  }
}

export class HttpConnectorRequestError extends HttpConnectorError {
  public readonly request: HttpConnectorRequest;
  public readonly reason?: unknown;
  public readonly attempts: number;

  constructor(message: string, id: string, request: HttpConnectorRequest, reason?: unknown, attempts = 0) {
    super(message, id);
    this.request = request;
    this.reason = reason;
    this.attempts = attempts;
  }
}

/**
 * Calls HTTP APIs. The script type `HttpConnector`. Each call is reported as
 * an event, with its URL without the query string, which can hold secrets.
 */
export class HttpConnector implements IConnector<HttpConnectorRequest, HttpConnectorResponse> {
  protected readonly config: HttpConnectorConfig;
  protected readonly headers: HttpConnectorHeaders;
  protected readonly baseUrl: string;
  protected readonly retryCount: number;
  protected readonly retryDelay: number;
  private readonly durations: IHistogram;
  // The name and attributes of each attempt's span, built the first time
  // telemetry is on, and kept, since they are the same for every call.
  private named: BlockSpan | undefined;

  /**
   * @param telemetry The connector's `$telemetry`: a client span for each
   *   attempt of a call, which carries the trace on to the other system, and
   *   the duration of each (OBS-003, OBS-004). Undefined to record nothing.
   */
  constructor(
    protected readonly id: string,
    protected readonly description: string | undefined,
    config: HttpConnectorConfig,
    private readonly events: IEventEmitter<HttpConnectorEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    private readonly options: HttpConnectorOptions = {},
  ) {
    const retryCount = config.retryCount;
    const retryDelay = config.retryDelay;

    if (retryCount !== undefined && (!Number.isInteger(retryCount) || retryCount < 0)) {
      throw new HttpConnectorConfigError(
        'HttpConnector retryCount must be a non-negative integer',
        this.getId(),
        'retryCount',
        retryCount,
      );
    }

    if (retryDelay !== undefined && (!Number.isInteger(retryDelay) || retryDelay < 0)) {
      throw new HttpConnectorConfigError(
        'HttpConnector retryDelay must be a non-negative integer of milliseconds',
        this.getId(),
        'retryDelay',
        retryDelay,
      );
    }

    this.retryCount = retryCount ?? 0;
    this.retryDelay = retryDelay ?? 0;
    this.config = config;
    this.headers = buildHeaders(config.headers);

    // Remove trailing slash from baseUrl if present to ensure consistent URL construction
    this.baseUrl = config.baseUrl = this.config.baseUrl.endsWith('/') ? config.baseUrl.slice(0, -1) : config.baseUrl;
    this.durations = telemetry.histogram('http.client.request.duration', {
      description: 'Duration of HTTP client requests',
      duration: true,
    });
  }

  getType(): string {
    return TYPE;
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getConfig(): HttpConnectorConfig {
    return this.config;
  }

  /**
   * @param options What a connector built on this one adds to the call.
   */
  async do(request: HttpConnectorRequest, options: HttpCallOptions = {}): Promise<HttpConnectorResponse> {
    // Ensure path starts with a slash for consistent URL construction
    const path = request.path.startsWith('/') ? request.path : `/${request.path}`;
    // Construct the full URL
    const url = new URL(`${this.baseUrl}${path}`);

    // Append query parameters to the URL if provided
    if (request.query) {
      for (const [key, value] of Object.entries(request.query)) {
        url.searchParams.append(key, value);
      }
    }
    for (const [key, value] of options.query ?? []) {
      url.searchParams.append(key, value);
    }

    const maxAttempts = this.retryCount + 1;
    const canRetry = options.idempotent ?? shouldRetry(request.method);
    // A timeout of 0 would abort every request at once, so it means the
    // default.
    const timeout =
      this.config.timeout === undefined || this.config.timeout === 0 ? DEFAULT_TIMEOUT : this.config.timeout;

    // What the events report: the URL without its query string, which a
    // request's path can hold too.
    const reported = options.eventPath ?? path.split(/[?#]/, 1)[0] ?? path;
    const call: Call = { ...options.eventFields, method: request.method, url: `${this.baseUrl}${reported}` };
    const start = performance.now();

    // The request is the same for every attempt. One that cannot be built,
    // such as a body that does not fit its content type, or a body on a GET or
    // a HEAD, which fetch refuses, fails at once, since trying it again would
    // fail the same way.
    let init: RequestInit;
    try {
      if (
        request.body !== undefined &&
        (request.method === HttpConnectorMethod.GET || request.method === HttpConnectorMethod.HEAD)
      ) {
        throw new Error(`A ${request.method} request can't have a body`);
      }
      const headers = withBodyContentType(mergeHeaders(this.headers, request.headers), request.body);
      const body = getFetchBody(request.body, headers);
      init = { method: request.method, headers: getFetchHeaders(headers), ...(body !== undefined ? { body } : {}) };
    } catch (error: unknown) {
      throw this.failed(call, start, request, error, 0);
    }

    let lastError: unknown;
    let attempts = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt;
      try {
        const response = await this.attempt(url, init, timeout, attempt, call, options, request.body);
        this.events.emit('call.completed', { ...call, statusCode: response.status, duration: since(start) });
        return response;
      } catch (error: unknown) {
        lastError = error;
        const hasAttemptsRemaining = attempt < maxAttempts;

        if (!canRetry || !hasAttemptsRemaining) {
          break;
        }

        this.events.emit('call.retried', { ...call, attempt, error: messageOf(error) });

        if (this.retryDelay > 0) {
          await sleep(this.retryDelay);
        }
      }
    }

    throw this.failed(call, start, request, lastError, attempts);
  }

  // One attempt of a call, in a client span of its own, as the HTTP
  // conventions have it, named for the connector as the script reaches it,
  // through a reference, `HttpConnector(@shop)`, or for the block that a
  // connector built on this one gives, such as `OpenApiConnector(@stock)`
  // (OBS-011), with the attributes that the conventions' name is made of, the
  // method and the path's template. The span's trace goes on to the other
  // system in the attempt's headers. A status of 400 and above fails the span,
  // as does an attempt that gets no response. While the operator captures
  // `calls`, the span captures what the attempt sent and got back.
  private async attempt(
    url: URL,
    init: RequestInit,
    timeout: number,
    attempt: number,
    call: Call,
    options: HttpCallOptions,
    body: unknown,
  ): Promise<HttpConnectorResponse> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return send(url, init, timeout);
    }
    const method = String(init.method);
    const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
    const counted = { 'http.request.method': method, 'server.address': url.hostname, 'server.port': port };
    const block = options.span ?? this.block();
    const begun = performance.now();
    try {
      const response = await this.telemetry.span(
        block.name,
        {
          kind: 'client',
          attributes: {
            ...block.attributes,
            ...counted,
            // Without the query, and without a user and a password, which
            // the base URL may hold (OBS-012).
            'url.full': redactedUrl(call.url),
            'url.template': options.eventPath,
            'http.request.resend_count': attempt > 1 ? attempt - 1 : undefined,
            ...options.spanAttributes,
          },
        },
        async (span) => {
          const carrier: Record<string, string> = {};
          this.telemetry.inject(carrier);
          const headers = new Headers(init.headers);
          for (const [name, value] of Object.entries(carrier)) {
            headers.set(name, value);
          }
          const exchange = this.capturing(span, url, headers, body);
          let response: HttpConnectorResponse;
          try {
            response = await send(url, { ...init, headers }, timeout, exchange);
          } catch (error) {
            if (exchange !== undefined) {
              exchange.error = error;
            }
            throw error;
          }
          span.setAttributes({ 'http.response.status_code': response.status });
          if (response.status >= 400) {
            span.fail(String(response.status));
          }
          return response;
        },
      );
      this.durations.record(since(begun), {
        ...counted,
        'http.response.status_code': response.status,
        'error.type': response.status >= 400 ? String(response.status) : undefined,
        'tessere.component.id': this.id,
      });
      return response;
    } catch (error) {
      this.durations.record(since(begun), {
        ...counted,
        'error.type': errorType(error),
        'tessere.component.id': this.id,
      });
      throw error;
    }
  }

  // Gives an attempt's span what it sent and got back, which it captures when
  // it ends, if it qualifies (OBS-014): the URL with its query, redacted
  // (OBS-012); the causes of an error it failed with; the headers the
  // operator names, never one that holds credentials; and the bodies, as the
  // connector holds them, the response's read in full already, never read
  // again. Nothing is kept, nor any function made, unless the operator
  // captures `calls` and the span is recording: then it gives what the
  // attempt fills in as it goes.
  private capturing(span: ISpan, url: URL, headers: Headers, body: unknown): Exchange | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const exchange: Exchange = {};
    capture(span, 'calls', () => ({
      'url.full': redactedUrl(url),
      'tessere.error.causes': errorCauses(exchange.error),
      ...headerAttributes(this.telemetry, 'http.request.header.', headers),
      'http.request.body.content': capturedBody(body, headers.get('content-type') ?? undefined),
      ...headerAttributes(this.telemetry, 'http.response.header.', exchange.headers),
      'http.response.body.content': capturedBody(
        exchange.body,
        exchange.headers === undefined ? undefined : getHeaderValue(exchange.headers, 'content-type'),
      ),
    }));
    return exchange;
  }

  // The name and attributes of the connector's own span, or of the connector
  // built on it, by its type: the same for every call, so built once.
  private block(): BlockSpan {
    this.named ??= blockSpan(this.options.spanType ?? this.getType(), this.id, {
      reference: true,
      source: this.options.source,
    });
    return this.named;
  }

  // Reports a call that failed for good, and gives the error to throw for it.
  private failed(
    call: Call,
    start: number,
    request: HttpConnectorRequest,
    error: unknown,
    attempts: number,
  ): HttpConnectorRequestError {
    this.events.emit('call.failed', { ...call, error: messageOf(error), duration: since(start) });
    return new HttpConnectorRequestError('Failed to execute HTTP request', this.getId(), request, error, attempts);
  }
}
