import { AsyncLocalStorage } from 'node:async_hooks';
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
  ClientSecurity,
  ClientTlsSettings,
  Contract,
  Endpoint,
  FaultValue,
  IHttpAuth,
  SoapAttempt,
  SoapResponse,
} from '@tessere/soap';
import { BasicAuth, readWsdl, SoapClient, SoapError } from '@tessere/soap';

/** A `SoapConnector`'s `Config`. */
export type SoapConnectorConfig = Config &
  ClientTlsSettings & {
    /** The text of the WSDL and of the schemas it imports, one or a list, as `%file(...)%` reads them. */
    wsdl: string | readonly string[];
    /** The WSDL's service, by name: needed when it has more than one. */
    service?: string;
    /** The service's port to call, by name: needed when it has more than one of SOAP over HTTP. */
    endpoint?: string;
    /** The URL to call, in place of the endpoint's `soap:address`. */
    address?: string;
    /** SOAP header blocks for every call, by local name. */
    headers?: Readonly<Record<string, unknown>>;
    /** HTTP headers for every call, by name. */
    httpHeaders?: Readonly<Record<string, unknown>>;
    /** WS-Security for every call. */
    security?: {
      readonly usernameToken?: {
        readonly username: string;
        readonly password: string;
        readonly passwordType?: 'text' | 'digest';
      };
      readonly timestamp?: { readonly ttl?: number };
    };
    /** HTTP authentication. */
    auth?: { readonly type?: 'basic'; readonly username: string; readonly password: string };
    /** Whether each call carries WS-Addressing's headers: false if not given. */
    addressing?: boolean;
    /** Milliseconds each call may take: 30000 if not given. */
    timeout?: number;
    /** Retries of a call that got no answer: 2 if not given. */
    retryCount?: number;
    /** Milliseconds before the first retry, doubled for each after it: 200 if not given. */
    retryDelay?: number;
    /** The operations safe to repeat, by name. */
    idempotent?: readonly string[];
    /** The largest response it reads, in bytes: 16 MiB if not given. */
    maxBodySize?: number;
    /** How deep a response may nest elements: 64 if not given. */
    maxDepth?: number;
  };

/** What a `ConnectorStep` gives the connector in its `options`. */
export type SoapConnectorRequest = {
  /** The name of an operation of the connector's endpoint, such as `GetCustomer`. */
  readonly operation: string;
  /**
   * The request message, as a value. If not given, the empty message: the
   * input's element empty, as `{}` writes it, which its schema must allow.
   */
  readonly body?: unknown;
  /** SOAP header blocks for this call, by local name, which replace the connector's of the same names. */
  readonly headers?: unknown;
  /** HTTP headers for this call, by name, which replace the connector's of the same names. */
  readonly httpHeaders?: unknown;
  /** Milliseconds this call may take, in place of the connector's `timeout`. */
  readonly timeout?: number;
};

/**
 * What a step stores: the server's answer, whatever it is, so that the
 * workflow decides what a fault or an HTTP status means (CONN-009).
 */
export type SoapConnectorResponse = {
  /** The HTTP status, such as 200, or 500 with a fault. */
  readonly status: number;
  /** The response's HTTP headers, by lower-case name. */
  readonly httpHeaders: Readonly<Record<string, string | readonly string[]>>;
  /** The response's SOAP header blocks, by local name, or null for an answer without an envelope. */
  readonly headers: Readonly<Record<string, unknown>> | null;
  /** The response message, as a value, or null with a fault, for a one-way operation, or without an envelope. */
  readonly body: unknown;
  /** The fault the server answered with, or null. */
  readonly fault: FaultValue | null;
};

/** The events a SOAP connector emits. */
export type SoapConnectorEvent = 'call.completed' | 'call.retried' | 'call.failed';

/** What a `SoapConnector` may be made without. */
export type SoapConnectorOptions = {
  readonly description?: string | undefined;
  /** A client span for each attempt of a call, and its duration (OBS-003, OBS-004). Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

const TYPE = 'SoapConnector';
const DEFAULT_TTL = 300_000;
// The HTTP headers the connector writes itself, which neither its settings nor a step may give.
const OWN_HEADERS: ReadonlySet<string> = new Set(['content-type', 'content-length', 'soapaction', 'host']);
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A call a step's options ask for, checked.
type Prepared = {
  readonly operation: string;
  readonly body: unknown;
  readonly headers: Record<string, unknown> | undefined;
  readonly httpHeaders: Record<string, string>;
  readonly timeout: number | undefined;
};

// What an attempt got back, which its span captures when it ends, if it
// qualifies (OBS-014): kept only while the connector captures `calls`.
type Exchange = {
  // The server's answer, whatever it is.
  response?: SoapResponse;
  // What an attempt that got no answer, or one it couldn't read, failed with.
  error?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/**
 * HTTP headers as given, checked: an object of texts, by names HTTP takes,
 * none of those the connector writes, each value on one line.
 *
 * @throws Error naming the header that is wrong, never its value.
 */
function checkHttpHeaders(value: unknown, where: string): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new Error(`${where} must be an object of HTTP headers, by name`);
  }
  const headers: Record<string, string> = {};
  for (const [name, header] of Object.entries(value)) {
    const lower = name.toLowerCase();
    if (!TOKEN.test(name)) {
      throw new Error(`${where}.${name} isn't a name of an HTTP header`);
    }
    if (OWN_HEADERS.has(lower)) {
      throw new Error(`${where}.${name} is the connector's own`);
    }
    if (typeof header !== 'string' && typeof header !== 'number' && typeof header !== 'boolean') {
      throw new Error(`${where}.${name} must be a text`);
    }
    const text = String(header);
    if (/[\r\n\0]/.test(text)) {
      throw new Error(`${where}.${name} must be one line`);
    }
    headers[lower] = text;
  }
  return headers;
}

/**
 * Calls the operations of one endpoint of a SOAP service, as its WSDL
 * declares them: the script type `SoapConnector`. Each step names an
 * operation and gives its message, in its options, and stores the server's
 * answer, whatever it is: the response, a fault, or an answer of HTTP
 * without an envelope, so that the workflow decides what it means
 * (CONN-009). A call that gets no answer fails the step, with
 * `SOAP_UNAVAILABLE`, `SOAP_TIMEOUT` or `SOAP_CANCELLED`, as does one that
 * can't be made, with `SOAP_INVALID_REQUEST`, or whose answer can't be
 * read, with `SOAP_INVALID_RESPONSE`.
 */
export class SoapConnector implements IConnector<SoapConnectorRequest, SoapConnectorResponse> {
  private readonly what: string;
  private readonly contract: Contract;
  private readonly endpoint: Endpoint;
  private readonly client: SoapClient;
  private readonly timeout: number | undefined;
  private readonly description: string | undefined;
  private readonly telemetry: ITelemetry;
  private readonly durations: IHistogram;
  private readonly server: { readonly address: string; readonly port: number };
  private readonly source: SourceLocation | undefined;
  // The HTTP headers of the settings, checked, which each call sends.
  private readonly httpHeaders: Readonly<Record<string, string>>;
  // The call each attempt is of, while the connector captures `calls`, so
  // that an attempt's span captures what the step gave (OBS-014).
  private readonly calls = new AsyncLocalStorage<Prepared>();
  // The name and attributes of each attempt's span, built the first time
  // telemetry is on, and kept, since they are the same for every call.
  private named: BlockSpan | undefined;

  /**
   * @param logger The system log, for its warnings.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go
   *   with another; SoapError `SOAP_INVALID_WSDL` if the WSDL or a schema
   *   can't be read, or doesn't declare its service and endpoint.
   */
  constructor(
    private readonly id: string,
    private readonly config: SoapConnectorConfig,
    logger: ILogger,
    private readonly events: IEventEmitter<SoapConnectorEvent>,
    options: SoapConnectorOptions = {},
  ) {
    const what = `SoapConnector '${id}'`;
    this.what = what;
    const wsdl: unknown = config.wsdl;
    const texts = typeof wsdl === 'string' ? [wsdl] : Array.isArray(wsdl) ? (wsdl as unknown[]) : [];
    if (texts.length === 0 || !texts.every(isText)) {
      throw new Error(`${what} has no wsdl: give the text of its WSDL, or a list of it and its schemas`);
    }
    for (const name of ['service', 'endpoint', 'address'] as const) {
      const value: unknown = config[name];
      if (value !== undefined && !isText(value)) {
        throw new Error(`${what}: ${name} must be a text`);
      }
    }
    for (const [name, value, least] of [
      ['timeout', config.timeout, 1],
      ['retryCount', config.retryCount, 0],
      ['retryDelay', config.retryDelay, 0],
      ['maxBodySize', config.maxBodySize, 1],
      ['maxDepth', config.maxDepth, 1],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < least)) {
        throw new Error(`${what}: ${name} must be a whole number, ${String(least)} or more`);
      }
    }
    if (config.addressing !== undefined && typeof config.addressing !== 'boolean') {
      throw new Error(`${what}: addressing must be true or false`);
    }
    try {
      this.contract = readWsdl(texts, { service: config.service });
    } catch (error) {
      if (error instanceof SoapError) {
        throw new SoapError(`${what}: ${error.message}`, error.code, { cause: error, problems: error.problems });
      }
      throw error;
    }
    this.endpoint = this.endpointOf(config.endpoint);
    const idempotent: unknown = config.idempotent ?? [];
    if (!Array.isArray(idempotent) || !idempotent.every(isText)) {
      throw new Error(`${what}: idempotent must be a list of the names of operations`);
    }
    for (const name of idempotent) {
      if (!this.endpoint.operations.some((operation) => operation.name === name)) {
        throw new Error(`${what}: idempotent names ${name}, which isn't an operation of ${this.endpoint.name}`);
      }
    }
    if (config.headers !== undefined && !isRecord(config.headers)) {
      throw new Error(`${what}: headers must be an object of SOAP header blocks, by local name`);
    }
    const httpHeaders = this.checked(() => checkHttpHeaders(config.httpHeaders, 'httpHeaders'));
    this.httpHeaders = httpHeaders;
    const security = this.checked(() => securityOf(config.security));
    const auth = this.checked(() => authOf(config.auth));
    for (const warning of this.contract.warnings) {
      logger.warn(`The connector's WSDL: ${warning}`, { connector: id });
    }
    this.timeout = config.timeout;
    this.description = options.description;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.source = options.source;
    this.client = new SoapClient({
      what,
      contract: this.contract,
      endpoint: this.endpoint,
      address: config.address,
      tls: { tlsCa: config.tlsCa, tlsCert: config.tlsCert, tlsKey: config.tlsKey, serverName: config.serverName },
      timeout: config.timeout,
      retryCount: config.retryCount,
      retryDelay: config.retryDelay,
      idempotent,
      maxBodySize: config.maxBodySize,
      maxDepth: config.maxDepth,
      headers: config.headers,
      httpHeaders,
      security,
      addressing: config.addressing,
      auth,
      onRetry: ({ operation, attempt, error }) => {
        this.events.emit('call.retried', { operation, attempt, error: error.message });
      },
      around: (attempt, run) => this.attempt(attempt, run),
    });
    if (!this.client.secure && (auth !== undefined || security.usernameToken?.passwordType === 'text')) {
      logger.warn("The connector sends a password unencrypted, since its address isn't https:", { connector: id });
    }
    const url = new URL(this.client.address);
    this.server = {
      address: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || (this.client.secure ? 443 : 80)),
    };
    this.durations = this.telemetry.histogram('rpc.client.call.duration', {
      description: 'How long a SOAP call takes',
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

  getConfig(): SoapConnectorConfig {
    return this.config;
  }

  /**
   * Calls the step's operation with its message, and gives the server's
   * answer, whatever it is.
   *
   * @throws SoapError with the code of what went wrong:
   *   `SOAP_INVALID_REQUEST` for a call it can't make, before anything is
   *   sent; `SOAP_UNAVAILABLE`, `SOAP_TIMEOUT` or `SOAP_CANCELLED` for a call
   *   that got no answer; `SOAP_INVALID_RESPONSE` for an answer it can't
   *   read; `SOAP_UNKNOWN` for anything else.
   */
  async do(request: SoapConnectorRequest): Promise<SoapConnectorResponse> {
    const start = performance.now();
    const name = typeof request.operation === 'string' ? request.operation : '';
    let response: SoapResponse;
    try {
      const prepared = this.prepare(request);
      // Only while it captures `calls` is the call kept for its attempts.
      response = await (captures(this.telemetry, 'calls')
        ? this.calls.run(prepared, () => this.client.call(prepared))
        : this.client.call(prepared));
    } catch (error) {
      throw this.failed(name, start, error);
    }
    this.events.emit('call.completed', {
      operation: name,
      status: response.status,
      ...(response.fault === null ? {} : { fault: response.fault.code }),
      duration: since(start),
      ...(response.attempts > 1 ? { attempts: response.attempts } : {}),
      ...(response.ignored.length > 0 ? { ignored: response.ignored } : {}),
    });
    const { status, httpHeaders, headers, body, fault } = response;
    return { status, httpHeaders, headers, body, fault };
  }

  /** Closes its connections (CONN-005), and ends the calls still going with `SOAP_CANCELLED`. */
  async close(): Promise<void> {
    this.client.close();
    await Promise.resolve();
  }

  // The endpoint the settings name, or the service's only one.
  private endpointOf(name: string | undefined): Endpoint {
    const { endpoints } = this.contract.service;
    const names = endpoints.map((endpoint) => endpoint.name).join(', ');
    if (name === undefined) {
      const [only, other] = endpoints;
      if (only === undefined || other !== undefined) {
        throw new Error(`${this.what}: the service has several endpoints, so endpoint must name one: ${names}`);
      }
      return only;
    }
    const endpoint = endpoints.find((candidate) => candidate.name === name);
    if (endpoint === undefined) {
      throw new Error(`${this.what}: the service has no endpoint ${name} of SOAP over HTTP; it has ${names}`);
    }
    return endpoint;
  }

  // Runs a check of the settings, naming the connector in its error.
  private checked<T>(check: () => T): T {
    try {
      return check();
    } catch (error) {
      throw new Error(`${this.what}: ${messageOf(error)}`, { cause: error });
    }
  }

  // The client's call a step's options ask for, checked.
  private prepare(request: SoapConnectorRequest): Prepared {
    const invalid = (message: string): SoapError =>
      new SoapError(`${this.what} can't make the call: ${message}`, 'SOAP_INVALID_REQUEST');
    if (!isText(request.operation)) {
      throw invalid('the request has no operation');
    }
    const timeout = request.timeout ?? this.timeout;
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1)) {
      throw invalid('timeout must be a whole number, 1 or more');
    }
    if (request.headers !== undefined && !isRecord(request.headers)) {
      throw invalid('headers must be an object of SOAP header blocks, by local name');
    }
    let httpHeaders: Record<string, string>;
    try {
      httpHeaders = checkHttpHeaders(request.httpHeaders, 'httpHeaders');
    } catch (error) {
      throw invalid(messageOf(error));
    }
    return { operation: request.operation, body: request.body, headers: request.headers, httpHeaders, timeout };
  }

  // One attempt of a call, in a client span of its own, named for the
  // connector as the script reaches it, through a reference,
  // `SoapConnector(@crm)` (OBS-011), with the attributes that the
  // conventions' name is made of, the service and the operation. It carries
  // its trace on in the call's HTTP headers. While the operator captures
  // `calls`, the span captures what the attempt sent and got back.
  private async attempt(
    attempt: SoapAttempt,
    run: (httpHeaders?: Record<string, string>) => Promise<SoapResponse>,
  ): Promise<SoapResponse> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return run();
    }
    const attributes = {
      'rpc.system': 'soap',
      'rpc.service': this.contract.service.name.local,
      'rpc.method': attempt.operation.name,
      'server.address': this.server.address,
      'server.port': this.server.port,
    };
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.source });
    const named = this.named;
    const start = performance.now();
    // The span fails for a fault, or an HTTP status of an error, as
    // OpenTelemetry's conventions for a client's spans say, and for a call
    // that got no answer: the error leaves the span as a value, so that the
    // span takes the type given, not the error's.
    const outcome = await this.telemetry.span(
      named.name,
      {
        kind: 'client',
        attributes: {
          ...named.attributes,
          ...attributes,
          'tessere.soap.version': this.endpoint.version,
          'tessere.attempt': attempt.attempt > 1 ? attempt.attempt : undefined,
        },
      },
      async (span): Promise<{ response: SoapResponse; type?: string } | { error: unknown; type: string }> => {
        const carrier: Record<string, string> = {};
        this.telemetry.inject(carrier);
        const exchange = this.capturing(span, carrier);
        try {
          const response = await run(carrier);
          if (exchange !== undefined) {
            exchange.response = response;
          }
          const type = response.fault?.code ?? (response.status >= 400 ? String(response.status) : undefined);
          span.setAttributes({
            'http.response.status_code': response.status,
            'tessere.soap.fault': response.fault?.code,
          });
          if (type !== undefined) {
            span.fail(type);
          }
          return { response, ...(type === undefined ? {} : { type }) };
        } catch (error) {
          if (exchange !== undefined) {
            exchange.error = error;
          }
          const type = error instanceof SoapError ? error.code : 'SOAP_UNKNOWN';
          span.fail(type);
          return { error, type };
        }
      },
    );
    this.durations.record(since(start), {
      ...attributes,
      'http.response.status_code': 'response' in outcome ? outcome.response.status : undefined,
      'error.type': outcome.type,
      'tessere.component.id': this.id,
    });
    if ('error' in outcome) {
      throw outcome.error;
    }
    return outcome.response;
  }

  // Gives an attempt's span what it sent and got back, which it captures when
  // it ends, if it qualifies (OBS-014): the HTTP headers the operator names,
  // of the request, the settings', the step's and the trace's, and of the
  // response, never a header of OBS-012; the envelope's content as the
  // connector holds it, the step's SOAP header blocks and message, and the
  // answer's, its header blocks and its message or its fault, as the step
  // stores them, never the envelope's text, which the client writes and
  // reads, with WS-Security's token in it; and the causes of the error an
  // attempt that got no answer failed with. Nothing is kept, nor any
  // function made, unless the operator captures `calls` and the span is
  // recording.
  private capturing(span: ISpan, carrier: Readonly<Record<string, string>>): Exchange | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const call = this.calls.getStore();
    const exchange: Exchange = {};
    capture(span, 'calls', () => {
      const { response, error } = exchange;
      const headers = { ...this.config.headers, ...call?.headers };
      return {
        'tessere.error.causes': errorCauses(error),
        ...headerAttributes(this.telemetry, 'http.request.header.', {
          ...this.httpHeaders,
          ...call?.httpHeaders,
          ...carrier,
        }),
        'tessere.soap.request.headers': Object.keys(headers).length === 0 ? undefined : headers,
        'tessere.rpc.request.body': capturedBody(call?.body),
        ...headerAttributes(this.telemetry, 'http.response.header.', response?.httpHeaders),
        'tessere.soap.response.headers':
          response?.headers === null || response?.headers === undefined || Object.keys(response.headers).length === 0
            ? undefined
            : response.headers,
        'tessere.rpc.response.body': capturedBody(response?.fault ?? response?.body ?? undefined),
      };
    });
    return exchange;
  }

  // Reports a call that failed, and gives the error to throw for it.
  private failed(operation: string, start: number, error: unknown): SoapError {
    const failure =
      error instanceof SoapError
        ? error
        : new SoapError(`${this.what}: the call of ${operation} failed: ${messageOf(error)}`, 'SOAP_UNKNOWN', {
            cause: error,
          });
    this.events.emit('call.failed', { operation, code: failure.code, error: failure.message, duration: since(start) });
    return failure;
  }
}

// The WS-Security of the settings, checked.
function securityOf(security: SoapConnectorConfig['security']): ClientSecurity {
  if (security === undefined) {
    return {};
  }
  if (!isRecord(security)) {
    throw new Error('security must be an object, of usernameToken and timestamp');
  }
  const { usernameToken, timestamp } = security;
  const checked: { usernameToken?: ClientSecurity['usernameToken']; timestamp?: ClientSecurity['timestamp'] } = {};
  if (usernameToken !== undefined) {
    if (!isRecord(usernameToken) || !isText(usernameToken.username) || typeof usernameToken.password !== 'string') {
      throw new Error('security.usernameToken needs a username and a password');
    }
    const passwordType: unknown = usernameToken.passwordType ?? 'text';
    if (passwordType !== 'text' && passwordType !== 'digest') {
      throw new Error('security.usernameToken.passwordType must be text or digest');
    }
    checked.usernameToken = { username: usernameToken.username, password: usernameToken.password, passwordType };
  }
  if (timestamp !== undefined) {
    if (!isRecord(timestamp)) {
      throw new Error('security.timestamp must be an object, with its ttl');
    }
    const ttl: unknown = timestamp.ttl ?? DEFAULT_TTL;
    if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1) {
      throw new Error('security.timestamp.ttl must be a whole number, 1 or more');
    }
    checked.timestamp = { ttl };
  }
  return checked;
}

// The HTTP authentication of the settings, checked.
function authOf(auth: SoapConnectorConfig['auth']): IHttpAuth | undefined {
  if (auth === undefined) {
    return undefined;
  }
  if (!isRecord(auth)) {
    throw new Error('auth must be an object, with its type, username and password');
  }
  const type: unknown = auth.type ?? 'basic';
  if (type !== 'basic') {
    throw new Error(`auth.type ${String(type)} isn't supported: it can be basic`);
  }
  if (!isText(auth.username) || typeof auth.password !== 'string') {
    throw new Error('auth needs a username and a password');
  }
  if (auth.username.includes(':')) {
    throw new Error("auth.username can't hold a colon, which Basic authentication can't carry");
  }
  return new BasicAuth(auth.username, auth.password);
}
