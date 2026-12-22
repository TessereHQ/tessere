import type {
  BlockSpan,
  Config,
  Execution,
  IDebugger,
  IEventEmitter,
  IHistogram,
  IInjectable,
  IListener,
  ILogger,
  IResolver,
  ISpan,
  ITelemetry,
  ListenerContext,
  SourceLocation,
  TracedBlock,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  captureConditionReads,
  capturedBody,
  captures,
  debugName,
  headerAttributes,
  headerMask,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  REDACTED,
  refuse,
  SENSITIVE_MASK,
  sessionAttributes,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { calledMask, callees } from '@tessere/schema';
import type { Callees } from '@tessere/schema';
import type {
  ClientSecurity,
  Contract,
  Endpoint,
  FaultReply,
  FaultValue,
  ServerOutcome,
  ServerTlsSettings,
  SoapCall,
  SoapRejection,
  SoapReply,
  SoapServerOptions,
  WrittenReply,
} from '@tessere/soap';
import { checkServerTls, faultStatus, normalizeCode, readWsdl, SoapClient, SoapError, SoapServer } from '@tessere/soap';
import type { SoapHandler } from './SoapHandler';
import type { SoapResponder } from './SoapResponder';
import { ReplyError } from './SoapResponder';
import type { SoapRoute } from './SoapRoute';
import type { WorkflowCall } from './WorkflowCall';

/** A `SoapListener`'s `Config`. */
export type SoapListenerConfig = Config &
  ServerTlsSettings & {
    /** The port to listen on; 0 for one the system chooses. */
    port: number;
    /** The address to listen on: `0.0.0.0` if not given. */
    host?: string;
    /** The text of the WSDL, and of the WSDLs and schemas it imports, as `%file(...)%` reads them. */
    wsdl: string | readonly string[];
    /** The WSDL's service to serve, by name: required where it has more than one. */
    service?: string;
    /** The path to serve every endpoint at, in place of the paths of their addresses. */
    path?: string;
    /** Milliseconds the calls in progress get to finish when it stops: 10000 if not given. */
    drainTimeout?: number;
    /** The largest body it reads, in bytes: 4 MiB if not given. */
    maxBodySize?: number;
    /** How deep a message may nest elements: 64 if not given. */
    maxDepth?: number;
    /** Whether it answers `GET <path>?wsdl` with its WSDL: false if not given. */
    publishWsdl?: boolean;
    /** The URL the published WSDL gives as the service's address, for a listener behind a proxy. */
    publicUrl?: string;
    /** Milliseconds a WS-Security timestamp may be off from its clock: 300000 if not given. */
    clockSkew?: number;
  };

/** What a `SoapListener` may be made without. */
export type SoapListenerOptions = {
  readonly description?: string | undefined;
  /**
   * The session mapping (EXC-004), from `request`, `headers`, `httpHeaders`,
   * `soap`, `security`, `addressing` and `client`. Undefined for none.
   */
  readonly session?: IResolver | undefined;
  /**
   * What also goes on the span of each call (LSN-011, OBS-013): a list of
   * the names of the session's values, each as `tessere.session.<name>`,
   * beside its id; or a map of values, by name, each as
   * `tessere.traced.<name>`, resolved once the call is answered, from the
   * call as it came in, as the session mapping reads it, and `session`.
   * Undefined for none.
   */
  readonly traced?: readonly string[] | Readonly<Record<string, IResolver>> | undefined;
  /** A server span for each call, and its duration (OBS-003, OBS-004). Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
  /**
   * Its debugger handle, `$debug`: in debug mode, each call a route takes is
   * a frame, at the route, with a point at its request, at each handler's
   * call, at its reply and at a failure of the script (DBG-011). Undefined
   * to report nothing.
   */
  readonly debug?: IDebugger | undefined;
  /**
   * Where the listener is written, `$source`, which the span of each call
   * gives as `code.file.path` and `code.line.number` (OBS-011). Undefined
   * for one written in code.
   */
  readonly source?: SourceLocation | undefined;
};

/** The events a SOAP listener emits. */
export type SoapListenerEvent =
  | 'session.unmapped'
  | 'request.received'
  | 'request.completed'
  | 'request.unmatched'
  | 'request.rejected'
  | 'request.failed'
  | 'request.cancelled'
  | 'operation.unimplemented'
  | 'wsdl.served'
  | 'traced.failed';

/** What `inject` gives: the answer the call got, as a connector's step stores it. */
export type SoapListenerReply = {
  readonly status: number;
  /** The response message, as a value; null with a fault, or for a one-way operation. */
  readonly body: unknown;
  readonly fault: FaultValue | null;
  /** The answer's SOAP header blocks, by local name. */
  readonly headers: Readonly<Record<string, unknown>> | null;
  readonly httpHeaders: Readonly<Record<string, string | readonly string[]>>;
};

/** The faults the listener gives itself, by the id of a listener-level responder that replaces one. */
export type BuiltInFault = 'sender' | 'receiver' | 'not-implemented' | 'must-understand' | 'version-mismatch';

/**
 * The ids by which a listener-level responder replaces a fault the listener
 * gives itself, and the code of each.
 */
export const BUILT_IN_RESPONSES: Readonly<Record<BuiltInFault, string>> = {
  sender: 'Sender',
  receiver: 'Receiver',
  'not-implemented': 'Receiver',
  'must-understand': 'MustUnderstand',
  'version-mismatch': 'VersionMismatch',
};

// The listener's own faults for a call it took, which name only what went
// wrong, so that they reveal nothing of the service (RSP-002).
const OWN_FAULTS: Readonly<Record<'receiver' | 'not-implemented', FaultReply>> = {
  receiver: { code: 'Receiver', reason: 'The request could not be answered' },
  'not-implemented': { code: 'Receiver', reason: 'Not implemented' },
};

const TYPE = 'SoapListener';
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_DRAIN_TIMEOUT = 10_000;
// What a call's event point exposes.
const CALL_VALUES = ['request', 'headers', 'httpHeaders', 'soap', 'security', 'addressing', 'client'] as const;
// What an event names of what answered a call, of those it has.
const ANSWERED_BY = ['route', 'endpoint', 'operation', 'version', 'handler', 'workflow', 'agent'] as const;

// Where a call's HTTP headers are, for its expressions, whose headers of
// OBS-012 no traced value records.
const HEADERS = ['httpHeaders'];
// The username token's password, which no traced value records either.
const PASSWORD = 'security.usernameToken.password';
// The faults that are the client's: a call a route took that is answered
// with one of them is refused (OBS-014). A Receiver fault is the server's,
// and one of a code of the service's own is neither.
const CLIENT_FAULTS: ReadonlySet<string> = new Set(['Sender', 'MustUnderstand', 'VersionMismatch']);

// Marks the span of the responder that answered a call that a route took
// refused, when it answered with a fault of the client's, as the route's span
// is (OBS-014): it fails nothing, but what it captures, such as what its
// condition read, is recorded under `failed`.
function refuseClientFault(span: ISpan, fault: string | undefined): void {
  if (fault !== undefined && CLIENT_FAULTS.has(fault)) {
    refuse(span);
  }
}

// What a call or a refused one ends with.
type Outcome = {
  readonly event: 'request.completed' | 'request.unmatched' | 'request.rejected' | 'request.failed';
  readonly data: Readonly<Record<string, unknown>>;
  /** The reply, or undefined to answer with the server's own fault of a refused call. */
  readonly reply: SoapReply | undefined;
  /** How the server writes the reply, or its own fault. */
  readonly written: WrittenReply;
  /** The server's own fault, as the reply's debug point shows it, where there is no reply. */
  readonly own?: FaultReply | undefined;
  /** The responder that answered, at which the reply's debug point is. Undefined for the listener's own answer. */
  readonly source?: SourceLocation | undefined;
  /**
   * What a block of the script failed with, for an answer the listener gives
   * because of it, which fails the spans of the blocks it passes through
   * (OBS-011). Undefined for none.
   */
  readonly error?: unknown;
};

// What one call, or one refused call, is handled with: its span, the
// listener's, in which the listener's own events are emitted, is among them.
type Run = {
  readonly context: ListenerContext;
  readonly server: SoapServer;
  readonly target: SoapCall | SoapRejection;
  readonly execution: Execution;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly span: ISpan;
  /** What the call's span captures of `requests`, while it does. */
  readonly exchange: Exchange | undefined;
};

// What a call was answered with, which its span captures when it ends, if
// it captures `requests` and qualifies (OBS-014): undefined until it is
// sent, and for one that isn't, such as one whose client went away.
type Exchange = { sent?: Outcome | undefined };

// What a call is, as it came in: its values, which the session mapping and
// the listener's traced map read.
type CallValues = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Milliseconds since `start`, a time on the performance clock, to a tenth.
function since(start: number): number {
  return Math.round((performance.timeOrigin + performance.now() - start) * 10) / 10;
}

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: SoapListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

// The mask of the traced maps (OBS-012): `REDACTED` for an expression that
// reads an HTTP header of OBS-012, all of them, or the username token's
// password, what holds it, or what is below it, such as its `trim` in
// `password.trim()`, which no span holds, and for one whose engine
// can't tell all it reads, or that doesn't say, which may read either.
const readsHeader = headerMask(HEADERS);
function tracedMask(resolver: IResolver): string | undefined {
  const { reads } = resolver;
  const readsPassword =
    reads === undefined ||
    resolver.readsComplete === false ||
    reads.some((read) => read === PASSWORD || read.startsWith(`${PASSWORD}.`) || PASSWORD.startsWith(`${read}.`));
  return readsHeader(resolver) ?? (readsPassword ? REDACTED : undefined);
}

// Header blocks as a span captures them: none for none.
function blocksOf(headers: Readonly<Record<string, unknown>> | null | undefined): unknown {
  return headers === null || headers === undefined || Object.keys(headers).length === 0 ? undefined : headers;
}

function pick(data: Readonly<Record<string, unknown>>, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.flatMap((name) => (data[name] === undefined ? [] : [[name, data[name]]])));
}

// The values a debug point exposes, with the username token's password and
// the Authorization header masked, as though a schema marked them sensitive
// (DBG-014).
function masked(values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const shown: Record<string, unknown> = { ...values };
  const security = values.security;
  if (isRecord(security) && isRecord(security.usernameToken)) {
    shown.security = { ...security, usernameToken: { ...security.usernameToken, password: SENSITIVE_MASK } };
  }
  const httpHeaders = values.httpHeaders;
  if (isRecord(httpHeaders) && httpHeaders.authorization !== undefined) {
    shown.httpHeaders = { ...httpHeaders, authorization: SENSITIVE_MASK };
  }
  return shown;
}

// What the debug points of a call expose of its execution (EXC-002): its
// values, without the service's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return masked(Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config')));
}

// An answer as the reply's debug point shows it, as `inject` gives it.
function responseOf(outcome: Outcome): Record<string, unknown> {
  const { reply } = outcome;
  const fault = reply === undefined ? outcome.own : reply.fault;
  return {
    status: outcome.written.status,
    ...(fault === undefined ? { body: reply?.body ?? null } : { fault }),
    headers: reply?.headers ?? {},
    httpHeaders: reply?.httpHeaders ?? {},
  };
}

/**
 * Serves the operations of a SOAP service, as its WSDL declares them, and
 * runs a workflow or agent for each call: the script type `SoapListener`.
 * Each call is handled in an execution of its own (LSN-007), with its
 * request message as `request`, by its route's handlers, which run in order
 * until the responder of one answers, as an HTTP listener's route's do.
 */
export class SoapListener implements IListener, IInjectable {
  private readonly what: string;
  private readonly contract: Contract;
  private readonly endpoints: readonly Endpoint[];
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly durations: IHistogram;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly tracedList: readonly string[];
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its routes (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;
  private routes: readonly SoapRoute[] = [];
  // The route of each operation it serves, by `<endpoint>/<operation>`.
  private readonly byOperation = new Map<string, SoapRoute>();
  private overrides = new Map<BuiltInFault, SoapResponder>();
  // The listener-level handlers and responders: a block of a route that is
  // one of them is reached through an alias, such as `Handler(@check-user)`,
  // which its span is named for (OBS-011).
  private handlers: ReadonlySet<SoapHandler> = new Set();
  private responders: ReadonlySet<SoapResponder> = new Set();
  // The calls, and refused calls, whose end the listener reported itself.
  private readonly reported = new WeakSet<SoapCall | SoapRejection>();
  private server: SoapServer | undefined;
  // The names and attributes of the spans of the listener and of its blocks,
  // those of a block reached through an alias apart, built the first time
  // telemetry records one, and kept: they are the same for every call
  // (OBS-011).
  private named: BlockSpan | undefined;
  private readonly blocks = new WeakMap<object, BlockSpan>();
  private readonly aliases = new WeakMap<object, BlockSpan>();

  /**
   * @param logger The system log, for starting and stopping, the WSDL's
   *   warnings, and faults the script did not cause.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go
   *   with another, or two endpoints of one version are at one path with
   *   different port types; SoapError `SOAP_INVALID_WSDL` if the WSDL can't
   *   be read, or declares nothing it can serve.
   */
  constructor(
    private readonly id: string,
    private readonly config: SoapListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<SoapListenerEvent>,
    private readonly options: SoapListenerOptions = {},
  ) {
    this.what = `SoapListener '${id}'`;
    if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
      throw new Error(`${this.what}: port must be a whole number from 1 to 65535, or 0 for any free port`);
    }
    for (const [name, value, least] of [
      ['drainTimeout', config.drainTimeout, 0],
      ['maxBodySize', config.maxBodySize, 1],
      ['maxDepth', config.maxDepth, 1],
      ['clockSkew', config.clockSkew, 0],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < least)) {
        throw new Error(`${this.what}: ${name} must be a whole number, ${String(least)} or more`);
      }
    }
    if (config.path !== undefined && (typeof config.path !== 'string' || !config.path.startsWith('/'))) {
      throw new Error(`${this.what}: path must start with /, such as /orders`);
    }
    if (config.publicUrl !== undefined && !/^https?:\/\/[^/]/.test(config.publicUrl)) {
      throw new Error(`${this.what}: publicUrl must be an http: or https: URL, such as https://api.example.com`);
    }
    checkServerTls(config, this.what);
    const texts = typeof config.wsdl === 'string' ? [config.wsdl] : config.wsdl;
    if (!Array.isArray(texts) || texts.length === 0 || !texts.every((text) => typeof text === 'string')) {
      throw new Error(`${this.what}: wsdl must be the WSDL's text, or a list of it and the files it imports`);
    }
    try {
      this.contract = readWsdl(texts, { service: config.service });
    } catch (error) {
      if (error instanceof SoapError) {
        throw new SoapError(`${this.what}: ${error.message}`, error.code, { cause: error });
      }
      throw error;
    }
    // readWsdl refuses a service without an endpoint of SOAP over HTTP.
    this.endpoints = this.contract.service.endpoints;
    for (const warning of this.contract.warnings) {
      this.logger.warn(`The listener's WSDL: ${warning}`, { listener: id });
    }
    // The server checks its endpoints' paths when it is made, so that a
    // conflict stops the service from starting (LSN-001).
    new SoapServer({ ...this.serverOptions(), handler: { call: () => Promise.reject(new Error('Not started')) } });
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.durations = this.telemetry.histogram('rpc.server.call.duration', {
      description: 'How long answering a SOAP call takes',
      duration: true,
    });
    this.tracedList = isList(options.traced) ? options.traced : [];
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.tracedMaps = new TracedMaps(this.telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      // What reads a header of OBS-012, and, in a map that reads what a
      // call gave back, what the Result of its workflow or agent marks
      // sensitive.
      mask: (resolver, block) =>
        tracedMask(resolver) ?? (block.called === undefined ? undefined : calledMask(resolver, block.called)),
    });
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  getType(): string {
    return TYPE;
  }

  getConfig(): SoapListenerConfig {
    return this.config;
  }

  getRoutes(): readonly SoapRoute[] {
    return this.routes;
  }

  /**
   * Sets the routes, each of one operation of the endpoints it serves: of
   * every endpoint that has an operation of the name, or, as
   * `<endpoint>/<operation>`, of that endpoint's.
   *
   * @throws Error if two routes have the same id or operation, a route's
   *   operation isn't one of the endpoints', or names operations of different
   *   port types.
   */
  setRoutes(routes: readonly SoapRoute[] | undefined): void {
    const byOperation = new Map<string, SoapRoute>();
    const ids = new Set<string>();
    for (const route of routes ?? []) {
      if (ids.has(route.getId())) {
        throw new Error(`${this.what} has two routes with the id '${route.getId()}'`);
      }
      ids.add(route.getId());
      for (const endpoint of this.endpointsOf(route)) {
        const key = `${endpoint.name}/${route.operation.slice(route.operation.indexOf('/') + 1)}`;
        const other = byOperation.get(key);
        if (other !== undefined) {
          throw new Error(`${this.what}: the routes '${other.getId()}' and '${route.getId()}' both serve ${key}`);
        }
        byOperation.set(key, route);
      }
    }
    this.routes = [...(routes ?? [])];
    this.byOperation.clear();
    for (const [key, route] of byOperation) {
      this.byOperation.set(key, route);
    }
  }

  // The endpoints whose operation a route serves.
  private endpointsOf(route: SoapRoute): Endpoint[] {
    const where = `${this.what}, route '${route.getId()}'`;
    const slash = route.operation.indexOf('/');
    const name = route.operation.slice(slash + 1);
    if (slash >= 0) {
      const endpointName = route.operation.slice(0, slash);
      const endpoint = this.endpoints.find((candidate) => candidate.name === endpointName);
      if (endpoint === undefined) {
        throw new Error(
          `${where}: ${endpointName} isn't an endpoint it serves: ${this.endpoints.map((known) => known.name).join(', ')}`,
        );
      }
      if (!endpoint.operations.some((operation) => operation.name === name)) {
        throw new Error(`${where}: ${name} isn't an operation of ${endpoint.name}: ${namesOf([endpoint])}`);
      }
      return [endpoint];
    }
    const found = this.endpoints.filter((endpoint) => endpoint.operations.some((operation) => operation.name === name));
    if (found.length === 0) {
      throw new Error(`${where}: ${name} isn't an operation of its endpoints: ${namesOf(this.endpoints)}`);
    }
    const portTypes = new Set(found.map((endpoint) => `{${endpoint.portType.ns}}${endpoint.portType.local}`));
    if (portTypes.size > 1) {
      throw new Error(
        `${where}: the endpoints ${found.map((endpoint) => endpoint.name).join(', ')} have operations ${name} of different port types: name one as <endpoint>/${name}`,
      );
    }
    return found;
  }

  /**
   * Sets the listener-level handlers, which run only where a route refers to
   * one, `Handler(@id)`, which the runtime gives it as the same handler, so
   * that the listener can tell the alias, which names its span (OBS-011).
   */
  setHandlers(handlers: readonly SoapHandler[] | undefined): void {
    this.handlers = new Set(handlers);
  }

  /**
   * Sets the listener-level responders. One whose id names a fault the
   * listener gives itself, one of `BUILT_IN_RESPONSES`, replaces it; handlers
   * reuse any of them, where the script writes `Responder(@id)`, which the
   * runtime gives them as the same responder.
   *
   * @throws Error for a responder without an id, or two with the same id.
   */
  setResponders(responders: readonly SoapResponder[] | undefined): void {
    const overrides = new Map<BuiltInFault, SoapResponder>();
    const ids = new Set<string>();
    for (const responder of responders ?? []) {
      const id = responder.getId();
      if (id === undefined) {
        throw new Error(
          `${this.what}: a responder of the listener needs an id, which names the fault it replaces, or by which handlers reuse it`,
        );
      }
      if (ids.has(id)) {
        throw new Error(`${this.what} has two responders with the id '${id}'`);
      }
      ids.add(id);
      if (isBuiltIn(id)) {
        overrides.set(id, responder);
      }
    }
    this.overrides = overrides;
    this.responders = new Set(responders);
  }

  /**
   * Serves its endpoints, and resolves once it accepts calls (LSN-001),
   * naming each operation no route serves.
   *
   * @throws Error if it is already started, or can't listen, naming the address.
   */
  async start(context: ListenerContext): Promise<void> {
    if (this.server !== undefined) {
      throw new Error(`${this.what} is already started`);
    }
    const server = this.serverFor(context);
    await server.start();
    this.server = server;
    for (const endpoint of this.endpoints) {
      for (const operation of endpoint.operations) {
        if (!this.byOperation.has(`${endpoint.name}/${operation.name}`)) {
          this.events.emit('operation.unimplemented', { endpoint: endpoint.name, operation: operation.name });
        }
      }
    }
    this.logger.info('The SOAP listener started', {
      listener: this.id,
      host: this.config.host ?? DEFAULT_HOST,
      port: server.port,
      service: this.contract.service.name.local,
      endpoints: this.endpoints.map((endpoint) => `${endpoint.name} (SOAP ${endpoint.version})`),
      ...(this.config.tlsCert === undefined ? {} : { tls: true }),
    });
  }

  /**
   * Takes no more calls, and lets the calls in progress finish, for up to the
   * drain timeout (LSN-002), after which it closes their connections.
   */
  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    await server.stop();
    this.logger.info('The SOAP listener stopped', { listener: this.id });
  }

  /**
   * Handles one call without listening (`IInjectable`), such as one a test
   * describes, as a call it receives: its envelope is written from the event
   * as a client writes one, and the answer read back as a connector reads it.
   *
   * @param event The call: its `operation`; its `version`, `1.1` or `1.2`,
   *   that of the first endpoint if not given; its `body`, the request
   *   message as a value; its `headers` and `httpHeaders`; its `security`,
   *   with a `usernameToken` and a `timestamp`, as a connector's; and
   *   `addressing`, true for WS-Addressing's headers.
   * @throws Error if the event isn't a call of an operation of an endpoint it
   *   serves, or its body or headers don't fit the operation.
   */
  async inject(context: ListenerContext, event: unknown): Promise<SoapListenerReply> {
    if (!isRecord(event) || typeof event.operation !== 'string') {
      throw new Error(`${this.what} takes a call with its operation, such as { operation: "PlaceOrder" }`);
    }
    const { operation, version, body } = event;
    const endpoint =
      version === undefined ? this.endpoints[0] : this.endpoints.find((candidate) => candidate.version === version);
    if (endpoint === undefined) {
      throw new Error(`${this.what} serves no endpoint of SOAP ${String(version)}`);
    }
    if (!endpoint.operations.some((candidate) => candidate.name === operation)) {
      throw new Error(`${this.what}: ${operation} isn't an operation of ${endpoint.name}: ${namesOf([endpoint])}`);
    }
    const headers = optionalRecord(event.headers, 'headers', this.what);
    const httpHeaders = textsOf(optionalRecord(event.httpHeaders, 'httpHeaders', this.what), this.what);
    const server = this.serverFor(context);
    const path = this.config.path ?? endpoint.path;
    const client = new SoapClient({
      what: this.what,
      contract: this.contract,
      endpoint,
      address: `http://localhost${path}`,
      retryCount: 0,
      security: securityOf(event.security, this.what),
      addressing: event.addressing === true,
      transport: (request) =>
        server.handle({ method: 'POST', url: path, headers: request.headers, body: request.body, tls: null }),
    });
    try {
      const response = await client.call({ operation, body, headers, httpHeaders });
      return {
        status: response.status,
        body: response.body,
        fault: response.fault,
        headers: response.headers,
        httpHeaders: response.httpHeaders,
      };
    } catch (error) {
      if (error instanceof SoapError && error.code === 'SOAP_INVALID_REQUEST') {
        throw new Error(`${this.what} can't send the call: ${error.problems.join('; ')}`, { cause: error });
      }
      throw error;
    } finally {
      client.close();
    }
  }

  private serverOptions(): Omit<SoapServerOptions, 'handler'> {
    const { config } = this;
    return {
      what: this.what,
      contract: this.contract,
      path: config.path,
      host: config.host ?? DEFAULT_HOST,
      port: config.port,
      tls: config,
      maxBodySize: config.maxBodySize,
      maxDepth: config.maxDepth,
      publishWsdl: config.publishWsdl,
      publicUrl: config.publicUrl,
      drainTimeout: config.drainTimeout,
      clockSkew: config.clockSkew,
      observer: (outcome) => {
        this.observe(outcome);
      },
      onCutOff: (connections) => {
        this.logger.warn('Calls still in progress were cut off after the drain timeout', {
          listener: this.id,
          drainTimeout: config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT,
          connections,
        });
      },
    };
  }

  // A server whose calls are handled in executions that `context` starts.
  private serverFor(context: ListenerContext): SoapServer {
    const server: SoapServer = new SoapServer({
      ...this.serverOptions(),
      handler: {
        call: (call) => this.handleCall(context, server, call),
        replace: (rejection) => this.handleRejection(context, server, rejection),
      },
    });
    return server;
  }

  // Handles one call in an execution of its own (LSN-007), with its message
  // and what was read of it, and the session the runtime gives from the
  // session mapping (EXC-004). The call has a server span (OBS-003), from
  // when it arrived until it is answered, which continues the trace its
  // caller sent, if any.
  private handleCall(context: ListenerContext, server: SoapServer, call: SoapCall): Promise<SoapReply> {
    const { endpoint, operation } = call;
    const route = this.byOperation.get(`${endpoint.name}/${operation.name}`);
    const values = {
      request: call.request,
      headers: call.headers,
      httpHeaders: call.httpHeaders,
      soap: { version: call.version, action: call.action, endpoint: endpoint.name, operation: operation.name },
      security: call.security,
      addressing: call.addressing,
      client: call.client,
    };
    return context.execute({ values, session: this.options.session }, (execution) =>
      this.inSpan(execution, route, call, values, operation.name, async (span, exchange) => {
        const fields = {
          ...(route === undefined ? {} : { route: route.getId() }),
          endpoint: endpoint.name,
          operation: operation.name,
          version: call.version,
        };
        this.sessionUnmapped(execution, fields);
        const run: Run = { context, server, target: call, execution, fields, span, exchange };
        const outcome =
          route === undefined
            ? await this.outcome(run, () => this.builtIn(run, 'not-implemented', 'request.unmatched', fields))
            : await this.inRoute(run, route, call.signal, () => this.run(run, route));
        this.finish(span, run, outcome, call.arrivedAt, call.signal.aborted);
        this.reported.add(call);
        return outcome.reply ?? { fault: OWN_FAULTS.receiver };
      }),
    );
  }

  // Handles a call the server refuses once it is read as a SOAP request, in
  // an execution of its own, as a call it takes: its route's frame holds it
  // when its operation is known, and the listener-level responder of its
  // fault answers in place of the server's own.
  private handleRejection(
    context: ListenerContext,
    server: SoapServer,
    rejection: SoapRejection,
  ): Promise<SoapReply | undefined> {
    const { endpoint, operation } = rejection;
    const route =
      endpoint === undefined || operation === undefined
        ? undefined
        : this.byOperation.get(`${endpoint.name}/${operation.name}`);
    const values = {
      request: null,
      headers: {},
      httpHeaders: rejection.httpHeaders,
      soap: {
        version: rejection.version,
        action: rejection.action,
        endpoint: endpoint?.name ?? null,
        operation: operation?.name ?? null,
      },
      security: { usernameToken: null, timestamp: null },
      addressing: null,
      client: rejection.client,
      problems: rejection.problems,
    };
    return context.execute({ values, session: this.options.session }, (execution) =>
      this.inSpan(execution, route, rejection, values, operation?.name, async (span, exchange) => {
        const fields = {
          ...(route === undefined ? {} : { route: route.getId() }),
          ...(operation === undefined ? {} : { operation: operation.name }),
        };
        this.sessionUnmapped(execution, fields);
        const run: Run = { context, server, target: rejection, execution, fields, span, exchange };
        const decide = (): Promise<Outcome> => this.outcome(run, () => this.refused(run, rejection));
        const outcome =
          route === undefined ? await decide() : await this.inRoute(run, route, new AbortController().signal, decide);
        this.finish(span, run, outcome, rejection.arrivedAt, false);
        this.reported.add(rejection);
        return outcome.reply;
      }),
    );
  }

  // The server span of a call, or of a refused one (OBS-003): `fn` runs in
  // it, and it ends with it. It is named for the listener, as the script
  // writes it, `SoapListener(shop)` (OBS-011), and its attributes give the
  // service and the operation, if it is known, which OpenTelemetry's name for
  // it, `OrderService/PlaceOrder`, is made of. Everything the execution does
  // runs in it, the listener's own events included. Once the call is
  // answered, it gets the values of the listener's traced map (OBS-013),
  // which read the call as it came in, `values`, and what it captures of
  // `requests` (OBS-014).
  private inSpan<T>(
    execution: Execution,
    route: SoapRoute | undefined,
    target: SoapCall | SoapRejection,
    values: CallValues,
    operation: string | undefined,
    fn: (span: ISpan, exchange: Exchange | undefined) => Promise<T>,
  ): Promise<T> {
    // While telemetry is off, nothing is built for it (OBS-006).
    let span: ISpan = NOOP_SPAN;
    let named: BlockSpan | undefined;
    if (this.telemetry.enabled) {
      named = this.named ??= blockSpan(TYPE, this.id, { source: this.options.source });
      span = this.telemetry.startSpan(named.name, {
        kind: 'server',
        parent: this.telemetry.extract(target.httpHeaders),
        startTime: target.arrivedAt,
        attributes: {
          ...named.attributes,
          'rpc.system': 'soap',
          'rpc.service': this.contract.service.name.local,
          'rpc.method': operation,
          'server.port': this.server?.port,
          'tessere.soap.version': target.version,
          ...sessionAttributes(execution.session, this.tracedList),
          'tessere.route.id': route?.getId(),
        },
      });
    }
    const exchange = this.capturing(span, target);
    return span.run(async () => {
      try {
        return await fn(span, exchange);
      } catch (error) {
        // An error that escapes, such as one of a debug point, fails the
        // call's span as it fails the route's.
        span.fail(error);
        throw error;
      } finally {
        // The listener's map reads the call as it came in, as its Session
        // does, whatever route took it.
        if (this.tracedMap !== undefined && named !== undefined) {
          const { config, session } = execution.values();
          await this.tracedMaps.record(
            span,
            { key: this, type: TYPE, id: this.id, name: named.name, traced: this.tracedMap },
            { config, session, ...values },
          );
        }
        span.end();
      }
    });
  }

  // Keeps what the call's span captures of `requests` (OBS-014), which it
  // builds when it ends, if it qualifies: the HTTP headers the operator
  // names, never those of OBS-012, and the envelope's content as the server
  // read it, its SOAP header blocks, but WS-Security's and WS-Addressing's,
  // and its message, none for a call refused before its message was read;
  // and, once it is answered, the HTTP headers its answer gave, and its
  // header blocks and its message or its fault, as the script gave them, or
  // the listener's own fault. Never the envelope's text, which the server
  // doesn't keep, and which holds WS-Security's token. Nothing is kept, nor
  // any closure made, unless the span captures `requests`.
  private capturing(span: ISpan, target: SoapCall | SoapRejection): Exchange | undefined {
    if (!captures(this.telemetry, 'requests') || !span.isRecording()) {
      return undefined;
    }
    const exchange: Exchange = {};
    capture(span, 'requests', () => {
      const call = 'signal' in target ? target : undefined;
      const { sent } = exchange;
      const reply = sent?.reply;
      return {
        ...headerAttributes(this.telemetry, 'http.request.header.', target.httpHeaders),
        'tessere.soap.request.headers': blocksOf(call?.headers),
        'tessere.rpc.request.body': capturedBody(call?.request),
        ...headerAttributes(this.telemetry, 'http.response.header.', reply?.httpHeaders),
        'tessere.soap.response.headers': blocksOf(reply?.headers),
        'tessere.rpc.response.body':
          sent === undefined
            ? undefined
            : capturedBody(reply === undefined ? (sent.own ?? OWN_FAULTS.receiver) : (reply.fault ?? reply.body)),
      };
    });
    return exchange;
  }

  // Runs a call that a route takes, or a refused one, in the route's span,
  // `Route(id)`, the child of the call's (OBS-011), until it is answered. It
  // mirrors the call's outcome: a `Receiver` fault fails it, as it fails the
  // call's span, and a fault of the client's refuses it (OBS-014). It gets
  // the values of the route's traced map once the call is answered
  // (OBS-013).
  private async inRoute(run: Run, route: SoapRoute, signal: AbortSignal, fn: () => Promise<Outcome>): Promise<Outcome> {
    const span = this.startBlock(route, 'Route', route.getId(), route.getSource(), false);
    try {
      const outcome = await span.run(() => this.inFrame(run, route, signal, fn));
      if (outcome.written.fault === 'Receiver') {
        span.fail('Receiver');
      } else if (outcome.written.fault !== undefined && CLIENT_FAULTS.has(outcome.written.fault)) {
        refuse(span);
      }
      return outcome;
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      await this.traceRoute(route, span, run.execution);
      span.end();
    }
  }

  // Gives a route's span the values of its traced map (OBS-013), once the
  // call is answered, in the scope of its responders without what `vars`
  // holds: the call, `session`, what was called, and, for a refused call,
  // `problems`. `vars` is there, undefined, since its expressions are
  // compiled in the scope of the route's blocks, which `tessere validate`
  // keeps them from reading.
  private async traceRoute(route: SoapRoute, span: ISpan, execution: Execution): Promise<void> {
    const map = route.getTraced();
    if (map === undefined || !span.isRecording()) {
      return;
    }
    const named = this.blocks.get(route) ?? blockSpan('Route', route.getId());
    await this.tracedMaps.record(
      span,
      {
        key: route,
        type: 'Route',
        id: route.getId(),
        name: named.name,
        traced: map,
        called: callees(route.getHandlers().map((handler) => handler.getCall())),
      },
      { ...execution.values(), vars: undefined },
    );
  }

  // Starts the span of a block of the script that the listener tries, the
  // child of the span current now (OBS-011): named as the script writes the
  // block, `Handler` or `Responder(placed)`, or, for one of the listener's
  // own that a route reaches through an alias, `Handler(@check-user)`, whose
  // `code.*` are where it is defined. Its name and attributes are built the
  // first time, and kept. While telemetry is off, it builds nothing, and
  // gives NOOP_SPAN (OBS-006).
  private startBlock(
    block: object,
    type: string,
    id: string | undefined,
    source: SourceLocation | undefined,
    reference: boolean,
  ): ISpan {
    if (!this.telemetry.enabled) {
      return NOOP_SPAN;
    }
    const names = reference ? this.aliases : this.blocks;
    let named = names.get(block);
    if (named === undefined) {
      named = blockSpan(type, id, { reference, source });
      names.set(block, named);
    }
    return this.telemetry.startSpan(named.name, { attributes: named.attributes });
  }

  // Gives a responder's span what its condition read, which it captures
  // when it ends, if the operator captures conditions and it qualifies
  // (OBS-014), before the condition is evaluated, so that one that fails is
  // captured too: masked as a traced value is, REDACTED for what reads an
  // HTTP header of OBS-012 or the username token's password and, for a
  // handler's responder, ‹sensitive› for what the Result of what the handler
  // called marks sensitive, and for a listener-level responder, what any
  // route's handlers call. Nothing is kept while conditions aren't captured.
  private captureReads(
    span: ISpan,
    responder: SoapResponder,
    context: Readonly<Record<string, unknown>>,
    handler?: SoapHandler,
  ): void {
    const condition = responder.getCondition();
    if (condition === undefined || !captures(this.telemetry, 'conditions')) {
      return;
    }
    // What a listener-level responder reads may come from any route, so it
    // is masked by what every route's handlers call. Worked out only when
    // the span records what it captured.
    let called: Callees | undefined;
    const calledNow = (): Callees =>
      (called ??= callees(
        handler === undefined
          ? this.routes.flatMap((route) => route.getHandlers().map((each) => each.getCall()))
          : [handler.getCall()],
      ));
    captureConditionReads(
      this.telemetry,
      span,
      condition,
      context,
      (resolver) => tracedMask(resolver) ?? calledMask(resolver, calledNow()),
    );
  }

  // Gives the result of a responder's condition on its span, as
  // `tessere.condition`, if it has one (OBS-011).
  private conditionOf(span: ISpan, responder: SoapResponder, holds: boolean): void {
    if (span.isRecording() && responder.hasCondition()) {
      span.setAttributes({ 'tessere.condition': holds });
    }
  }

  // A call that a route takes is a debug frame of its own, at the route, on a
  // thread named after its operation (DBG-011), which ends with its reply.
  private inFrame(run: Run, route: SoapRoute, signal: AbortSignal, fn: () => Promise<Outcome>): Promise<Outcome> {
    const operation = typeof run.fields.operation === 'string' ? run.fields.operation : '';
    return this.debug.frame(
      {
        name: debugName('Route', route.getId()),
        thread: `${this.contract.service.name.local}/${operation}`,
        source: route.getSource(),
      },
      async () => {
        const answered = await this.outcome(run, fn);
        // The reply is at the responder that gave it, or at the route for an
        // answer of the listener's own. One whose client went away, as while
        // it was paused, isn't sent.
        if (this.debug.enabled) {
          await this.debug.point({
            name: 'reply',
            source: answered.source ?? route.getSource(),
            values: { ...executionValues(run.execution), response: responseOf(answered) },
            ...(signal.aborted ? { note: 'not sent: the call was cancelled' } : {}),
          });
        }
        return answered;
      },
    );
  }

  private sessionUnmapped(execution: Execution, fields: Readonly<Record<string, unknown>>): void {
    if (execution.sessionError !== undefined) {
      this.events.emit('session.unmapped', {
        ...pick(fields, ['route', 'operation']),
        error: execution.sessionError,
      });
    }
  }

  // Ends a call, or a refused one: its span says how it was answered, its
  // event is emitted, and its duration recorded. A call that a route took,
  // answered with a fault of the client's, is refused (OBS-014); one that no
  // route takes, which anyone can send, never is, so that it is captured
  // only under `always`, unless it failed.
  private finish(span: ISpan, run: Run, outcome: Outcome, arrivedAt: number, cancelled: boolean): void {
    const { status, fault } = outcome.written;
    const on = this.telemetry.enabled;
    if (run.exchange !== undefined && !cancelled) {
      run.exchange.sent = outcome;
    }
    if (on) {
      span.setAttributes({
        'http.response.status_code': status,
        'tessere.soap.fault': fault,
        'tessere.handler.id': typeof outcome.data.handler === 'string' ? outcome.data.handler : undefined,
      });
      // A Receiver fault is the server's; a Sender fault the client's to handle.
      if (fault === 'Receiver') {
        span.fail(fault);
      } else if (fault !== undefined && CLIENT_FAULTS.has(fault) && run.fields.route !== undefined) {
        refuse(span);
      }
    }
    if (cancelled) {
      // The client went away: nothing is sent.
      this.events.emit('request.cancelled', { ...pick(outcome.data, ANSWERED_BY), duration: since(arrivedAt) });
    } else {
      this.events.emit(outcome.event, {
        ...outcome.data,
        status,
        ...(fault === undefined ? {} : { fault }),
        duration: since(arrivedAt),
      });
    }
    if (on) {
      this.durations.record(since(arrivedAt), {
        'rpc.system': 'soap',
        'rpc.service': this.contract.service.name.local,
        'rpc.method': typeof run.fields.operation === 'string' ? run.fields.operation : undefined,
        'http.response.status_code': status,
        'error.type': fault === 'Receiver' ? fault : undefined,
        'tessere.component.id': this.id,
      });
    }
  }

  // How a call of a route's operation ends: the route's handlers run in
  // order, until one answers. A call that no handler answers ends with the
  // Receiver fault.
  private async run(run: Run, route: SoapRoute): Promise<Outcome> {
    // The listener's own event is emitted in the call's span, whose record
    // carries it, not in the route's, which is for what the script's blocks
    // do (OBS-011).
    run.span.run(() => {
      this.events.emit('request.received', run.fields);
    });
    // The route's point, once its message is read, before its handlers (DBG-011).
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'event',
        source: route.getSource(),
        values: masked(pick(run.execution.values(), CALL_VALUES)),
      });
    }
    for (const handler of route.getHandlers()) {
      const outcome = await this.tryHandler(run, handler);
      if (outcome !== undefined) {
        return outcome;
      }
    }
    return this.builtIn(run, 'receiver', 'request.failed', { ...run.fields, reason: 'responder' });
  }

  // Runs one handler in its span, the child of the route's (OBS-011):
  // `Handler`, `Handler(id)`, or `Handler(@check-user)` for one of the
  // listener's own, reached through an alias. An error of a block inside it,
  // which the listener answers, fails it as it passes through.
  private async tryHandler(run: Run, handler: SoapHandler): Promise<Outcome | undefined> {
    const span = this.startBlock(handler, 'Handler', handler.getId(), handler.getSource(), this.handlers.has(handler));
    try {
      const outcome = await span.run(() => this.runHandler(run, handler));
      if (outcome?.error !== undefined) {
        span.fail(outcome.error);
      }
      return outcome;
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      span.end();
    }
  }

  // Runs one handler: its call, if it has one, then its store, whose values
  // are added to `vars`, and its responders, the first of which whose
  // condition holds answers. When none does, it gives undefined, for the
  // next handler, which doesn't see what this one called, only what it
  // stored. A store that fails ends the call with the Receiver fault,
  // without trying the responders, which only ever see what succeeded.
  private async runHandler(run: Run, handler: SoapHandler): Promise<Outcome | undefined> {
    const { execution } = run;
    const call = handler.getCall();
    const handlerId = handler.getId();
    const ids = {
      ...run.fields,
      ...(handlerId === undefined ? {} : { handler: handlerId }),
      ...(call === undefined ? {} : { [call.kind]: call.getWorkflowId() }),
    };
    if (call !== undefined) {
      const failed = await this.runCall(run, call, ids);
      if (failed !== undefined) {
        return failed;
      }
    }

    let stored: Readonly<Record<string, unknown>> | undefined;
    try {
      stored = await handler.getStore(execution.values());
    } catch (error) {
      await this.failed(handler.getSource(), execution, error);
      const failed = await this.builtIn(run, 'receiver', 'request.failed', {
        ...ids,
        reason: 'store',
        error: messageOf(error),
      });
      return { ...failed, error };
    }
    if (stored !== undefined) {
      // A value that is undefined is left out; null is kept.
      const given = Object.entries(stored).filter(([, value]) => value !== undefined);
      const vars = execution.values().vars as Readonly<Record<string, unknown>> | undefined;
      execution.set('vars', { ...vars, ...Object.fromEntries(given) });
    }

    // Each responder tried has a span (OBS-011), with the result of its
    // condition; the one that answers is the last. A responder whose
    // expressions fail, or whose answer doesn't fit, is the script's error,
    // which fails its span.
    for (const responder of handler.getResponders()) {
      const responderId = responder.getId();
      const named = { ...ids, ...(responderId === undefined ? {} : { responder: responderId }) };
      const span = this.startBlock(
        responder,
        'Responder',
        responderId,
        responder.getSource(),
        this.responders.has(responder),
      );
      let answered: Pick<Outcome, 'reply' | 'written'>;
      try {
        const values = execution.values();
        this.captureReads(span, responder, values, handler);
        const holds = await span.run(() => responder.matches(values));
        this.conditionOf(span, responder, holds);
        if (!holds) {
          span.end();
          continue;
        }
        answered = await span.run(() => this.answer(run, responder));
        refuseClientFault(span, answered.written.fault);
        span.end();
      } catch (error) {
        span.fail(error);
        span.end();
        await this.failed(responder.getSource(), execution, error);
        const failed =
          error instanceof ReplyError
            ? await this.builtIn(
                run,
                'receiver',
                'request.failed',
                { ...named, reason: 'response', problems: error.problems },
                error.problems,
              )
            : await this.builtIn(run, 'receiver', 'request.failed', {
                ...named,
                reason: 'responder',
                error: messageOf(error),
              });
        return { ...failed, error };
      }
      return { event: 'request.completed', data: named, ...answered, source: responder.getSource() };
    }
    // What it called is for its own store and responders: the next handler
    // reads what it stored in `vars`.
    if (call !== undefined) {
      execution.set(call.kind, undefined);
    }
    return undefined;
  }

  // Runs a handler's call: maps its parameters, starts its workflow or agent
  // through the workflow resolver, and keeps the result as `workflow` or
  // `agent`; undefined when it succeeds. Parameters that can't be mapped, or
  // that the workflow or agent rejects, are a mistake in the script, not in
  // the call: they end it with the Receiver fault, as a run that fails does
  // (LSN-009).
  private async runCall(
    run: Run,
    call: WorkflowCall,
    ids: Readonly<Record<string, unknown>>,
  ): Promise<Outcome | undefined> {
    const { execution } = run;
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      await this.failed(call.getSource(), execution, error);
      const failed = await this.builtIn(run, 'receiver', 'request.failed', {
        ...ids,
        reason: 'mapping',
        error: messageOf(error),
      });
      return { ...failed, error };
    }
    // The call's point, once its parameters are mapped (DBG-011). The run of
    // what it calls has a frame of its own.
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'call',
        source: call.getSource(),
        values: { ...executionValues(execution), params },
      });
    }
    // The call has no span of its own: the run's, which the workflow or the
    // agent starts as the child of the handler's, `Workflow(@order)`, is the
    // call's (OBS-011), and what it fails with fails the handler's too.
    let result: WorkflowResult;
    try {
      result = await run.context.workflowResolver(call.getWorkflowId(), params as WorkflowRequest);
    } catch (error) {
      // A workflow or agent that rejects its parameters hasn't started, and
      // reports nothing, so the call's outcome says what is wrong with them.
      if (error instanceof WorkflowParamsError) {
        await this.failed(call.getSource(), execution, error, { params });
        const rejected = await this.builtIn(run, 'receiver', 'request.failed', {
          ...ids,
          reason: 'parameters',
          problems: error.problems,
        });
        return { ...rejected, error };
      }
      // The workflow or agent reports its own failure, with the error (WF-041).
      const failed = await this.builtIn(run, 'receiver', 'request.failed', { ...ids, reason: call.kind });
      return { ...failed, error };
    }
    execution.set(call.kind, result);
    return undefined;
  }

  // A responder's answer, checked as the server writes it.
  private async answer(
    run: Run,
    responder: SoapResponder,
    replaces?: FaultReply,
  ): Promise<Pick<Outcome, 'reply' | 'written'>> {
    const reply = await responder.respond(run.execution.values(), replaces);
    const written = run.server.write(reply, run.target);
    if (written.problems.length > 0) {
      throw new ReplyError(`The answer doesn't fit the operation: ${written.problems.join('; ')}`, written.problems);
    }
    return { reply, written };
  }

  // How a call ends: `fn`'s outcome, or, for a fault the script did not
  // cause, the Receiver fault, which is logged in the call's span.
  private async outcome(run: Run, fn: () => Promise<Outcome>): Promise<Outcome> {
    try {
      return await fn();
    } catch (error) {
      run.span.run(() => {
        this.failedUnexpectedly(run.fields, error);
      });
      return this.builtIn(run, 'receiver', 'request.failed', { ...run.fields, reason: 'internal' });
    }
  }

  // A fault the listener gives itself for a call it took, with its outcome:
  // the listener-level responder that replaces it, reading `problems`, if
  // there is one and its condition holds, else one that names only what went
  // wrong (RSP-002).
  private builtIn(
    run: Run,
    name: 'receiver' | 'not-implemented',
    event: Outcome['event'],
    data: Readonly<Record<string, unknown>>,
    problems: readonly unknown[] = [],
  ): Promise<Outcome> {
    const reply: SoapReply = { fault: OWN_FAULTS[name] };
    const own: Outcome = { event, data, reply, written: run.server.write(reply, run.target) };
    return this.replaced(run, name, own, OWN_FAULTS[name], problems);
  }

  // A call the server refused, with its outcome: the listener-level
  // responder of its fault, if there is one and its condition holds, else
  // the server's own fault.
  private refused(run: Run, rejection: SoapRejection): Promise<Outcome> {
    const name: BuiltInFault =
      rejection.code === 'MustUnderstand'
        ? 'must-understand'
        : rejection.code === 'VersionMismatch'
          ? 'version-mismatch'
          : 'sender';
    const fault: FaultReply = { code: rejection.code, subcodes: rejection.subcodes, reason: rejection.message };
    const own: Outcome = {
      event: 'request.rejected',
      data: { ...run.fields, reason: rejection.reason, problems: rejection.problems },
      reply: undefined,
      written: {
        status: faultStatus(rejection.version, rejection.code),
        fault: normalizeCode(rejection.code),
        problems: [],
      },
      own: fault,
    };
    return this.replaced(run, name, own, fault, rejection.problems);
  }

  // The answer of the listener-level responder that replaces one of the
  // listener's own, with `problems` in its scope, or `own` when there is
  // none, or its condition doesn't hold. A replacement that fails, or whose
  // answer doesn't fit, is the script's error: the call is answered with
  // the plain Receiver fault.
  //
  // The replacement acts here, so its span is the child of the span current
  // here (OBS-011): the handler's, for a failure in it, the route's, for a
  // call that none of its handlers answers, or a refused call of its
  // operation, or the call's, for a call that no route takes. It is named as
  // the responder, without `@`, with the result of its condition. A fault
  // the listener gives itself, with no block, has none. For a call that a
  // route took, a replacement that answers with a fault of the client's has
  // its span refused, as the route's is (OBS-014).
  private async replaced(
    run: Run,
    name: BuiltInFault,
    own: Outcome,
    fault: FaultReply,
    problems: readonly unknown[],
  ): Promise<Outcome> {
    const override = this.overrides.get(name);
    if (override === undefined) {
      return own;
    }
    const responder = override.getId();
    run.execution.set('problems', problems);
    const span = this.startBlock(override, 'Responder', responder, override.getSource(), false);
    try {
      const values = run.execution.values();
      this.captureReads(span, override, values);
      const holds = await span.run(() => override.matches(values));
      this.conditionOf(span, override, holds);
      if (!holds) {
        span.end();
        return own;
      }
      const answered = await span.run(() => this.answer(run, override, fault));
      if (run.fields.route !== undefined) {
        refuseClientFault(span, answered.written.fault);
      }
      span.end();
      return { event: own.event, data: { ...own.data, responder }, ...answered, source: override.getSource() };
    } catch (error) {
      span.fail(error);
      span.end();
      await this.failed(override.getSource(), run.execution, error);
      const reply: SoapReply = { fault: OWN_FAULTS.receiver };
      return {
        event: 'request.failed',
        data: {
          ...run.fields,
          ...pick(own.data, ANSWERED_BY),
          reason: error instanceof ReplyError ? 'response' : 'responder',
          responder,
          ...(error instanceof ReplyError ? { problems: error.problems } : { error: messageOf(error) }),
        },
        reply,
        written: run.server.write(reply, run.target),
      };
    }
  }

  // Reports a failure of one of the script's expressions to the debugger, at
  // the definition that holds it, before the listener answers because of it
  // (DBG-011). A failure of the workflow or agent is its own to report.
  private async failed(
    source: SourceLocation | undefined,
    execution: Execution,
    error: unknown,
    values: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    if (this.debug.enabled) {
      await this.debug.point({ name: 'failure', source, values: { ...executionValues(execution), ...values }, error });
    }
  }

  // The events of what the server ended without the listener: requests it
  // refused before they were read as SOAP, those at a path it doesn't serve,
  // its WSDL published, and calls whose handling failed.
  private observe(outcome: ServerOutcome): void {
    switch (outcome.kind) {
      case 'unmatched':
        this.events.emit('request.unmatched', {
          path: outcome.path,
          status: outcome.status,
          duration: outcome.duration,
        });
        return;
      case 'wsdl':
        this.events.emit('wsdl.served', {
          document: outcome.document,
          status: outcome.status,
          duration: outcome.duration,
        });
        return;
      case 'rejected':
        if (outcome.rejection === undefined) {
          this.events.emit('request.rejected', {
            reason: outcome.reason,
            problems: outcome.problems,
            status: outcome.status,
            duration: outcome.duration,
          });
        }
        return;
      case 'failed': {
        const target = outcome.call ?? outcome.rejection;
        if (target !== undefined && this.reported.has(target)) {
          return;
        }
        const operation = (outcome.call ?? outcome.rejection)?.operation?.name;
        const fields = operation === undefined ? {} : { operation };
        this.failedUnexpectedly(fields, outcome.error);
        this.events.emit('request.failed', {
          ...fields,
          reason: 'internal',
          status: outcome.status,
          duration: outcome.duration,
        });
        return;
      }
      case 'cancelled':
        if (!this.reported.has(outcome.call)) {
          this.events.emit('request.cancelled', { operation: outcome.call.operation.name, duration: outcome.duration });
        }
        return;
      case 'completed':
        return;
    }
  }

  // A call failed for a reason the script did not cause: the operator needs
  // the error itself (LOG-021).
  private failedUnexpectedly(fields: Readonly<Record<string, unknown>>, error: unknown): void {
    this.logger.error('A SOAP call failed unexpectedly', {
      listener: this.id,
      ...fields,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
  }
}

// The operations of endpoints, by name, for an error.
function namesOf(endpoints: readonly Endpoint[]): string {
  return [...new Set(endpoints.flatMap((endpoint) => endpoint.operations.map((operation) => operation.name)))].join(
    ', ',
  );
}

function isBuiltIn(id: string): id is BuiltInFault {
  return Object.hasOwn(BUILT_IN_RESPONSES, id);
}

// A test call's HTTP headers, which must be texts.
function textsOf(headers: Record<string, unknown> | undefined, what: string): Record<string, string> | undefined {
  if (headers === undefined) {
    return undefined;
  }
  const texts: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string') {
      throw new Error(`${what}: the call's httpHeaders must be texts, by name`);
    }
    texts[name] = value;
  }
  return texts;
}

function optionalRecord(value: unknown, name: string, what: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`${what}: the call's ${name} must be an object`);
  }
  return value;
}

// A test call's WS-Security, as a connector's `security`.
function securityOf(value: unknown, what: string): ClientSecurity | undefined {
  const security = optionalRecord(value, 'security', what);
  if (security === undefined) {
    return undefined;
  }
  const token = optionalRecord(security.usernameToken, 'security.usernameToken', what);
  const timestamp = optionalRecord(security.timestamp, 'security.timestamp', what);
  let usernameToken: ClientSecurity['usernameToken'];
  if (token !== undefined) {
    const { username, password, passwordType } = token;
    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      (passwordType !== undefined && passwordType !== 'text' && passwordType !== 'digest')
    ) {
      throw new Error(
        `${what}: the call's security.usernameToken has a username and a password, texts, and a passwordType, text or digest`,
      );
    }
    usernameToken = { username, password, passwordType };
  }
  const ttl = timestamp?.ttl ?? 300_000;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1) {
    throw new Error(`${what}: the call's security.timestamp.ttl must be a whole number, 1 or more`);
  }
  return {
    ...(usernameToken === undefined ? {} : { usernameToken }),
    ...(timestamp === undefined ? {} : { timestamp: { ttl } }),
  };
}
