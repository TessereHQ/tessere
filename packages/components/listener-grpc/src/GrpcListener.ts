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
  refuse,
  sessionAttributes,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { calledMask, callees } from '@tessere/schema';
import type { Callees } from '@tessere/schema';
import type {
  GrpcMethod,
  MetadataValues,
  ProtoSchema,
  ServerAnswer,
  ServerCall,
  ServerTlsSettings,
  StatusName,
} from '@tessere/grpc';
import {
  GrpcServer,
  ValueError,
  checkServerTls,
  isServerFault,
  loadProtos,
  metadataValues,
  statusCode,
  writeMetadata,
} from '@tessere/grpc';
import type { GrpcHandler } from './GrpcHandler';
import type { GrpcResponder } from './GrpcResponder';
import type { GrpcRoute } from './GrpcRoute';
import type { WorkflowCall } from './WorkflowCall';

/** A `GrpcListener`'s `Config`. */
export type GrpcListenerConfig = Config &
  ServerTlsSettings & {
    /** The port to listen on; 0 for one the system chooses. */
    port: number;
    /** The address to listen on: `0.0.0.0` if not given. */
    host?: string;
    /** The text of the `.proto` files, one or a list, as `%file(...)%` reads them. */
    proto: string | readonly string[];
    /** Milliseconds the calls in progress get to finish when it stops: 10000 if not given. */
    drainTimeout?: number;
    /** The largest request message it takes, in bytes: 4 MiB if not given. */
    maxMessageSize?: number;
    /** Whether it serves gRPC's health service: true if not given. */
    health?: boolean;
    /** Whether it serves server reflection: false if not given. */
    reflection?: boolean;
  };

/** What a `GrpcListener` may be made without. */
export type GrpcListenerOptions = {
  readonly description?: string | undefined;
  /** The session mapping (EXC-004), from `request` and `metadata`. Undefined for none. */
  readonly session?: IResolver | undefined;
  /**
   * What also goes on the span of each call (LSN-011, OBS-013): a list of
   * the names of the session's values, each as `tessere.session.<name>`,
   * beside its id; or a map of values, by name, each as
   * `tessere.traced.<name>`, resolved once the call is answered, from the
   * call as it came in, `request` and `metadata`, and `session`. Undefined
   * for none.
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

/** The events a gRPC listener emits. */
export type GrpcListenerEvent =
  | 'session.unmapped'
  | 'request.received'
  | 'request.completed'
  | 'request.unmatched'
  | 'request.rejected'
  | 'request.failed'
  | 'request.cancelled'
  | 'traced.failed';

/** What `inject` gives: the answer the call got. */
export type GrpcReply = {
  /** The status's name, such as `OK` or `NOT_FOUND`. */
  readonly code: StatusName;
  /** The status message, for a status that isn't `OK`. */
  readonly message?: string;
  /** The response message, as a value, for `OK`. */
  readonly body?: unknown;
  readonly metadata: MetadataValues;
};

/**
 * The ids by which a listener-level responder replaces an answer the
 * listener gives itself: its status, in kebab case.
 */
export const BUILT_IN_RESPONSES: Readonly<Record<string, StatusName>> = {
  'invalid-argument': 'INVALID_ARGUMENT',
  unimplemented: 'UNIMPLEMENTED',
  internal: 'INTERNAL',
};

// The messages of the answers the listener gives itself, which name only the
// status, so that they reveal nothing of the service (RSP-002).
const MESSAGES: Readonly<Partial<Record<StatusName, string>>> = {
  INVALID_ARGUMENT: 'Invalid argument',
  UNIMPLEMENTED: 'Method not implemented',
  INTERNAL: 'Internal error',
};

const TYPE = 'GrpcListener';

// Where a call's metadata is, for its expressions, whose headers of OBS-012
// no traced value records.
const HEADERS = ['metadata'];
const headerMasked = headerMask(HEADERS);
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_DRAIN_TIMEOUT = 10_000;

type Outcome = {
  readonly event: Exclude<GrpcListenerEvent, 'session.unmapped' | 'request.received' | 'request.cancelled'>;
  readonly data: Readonly<Record<string, unknown>>;
  readonly answer: ServerAnswer;
  /** The answer as the reply's debug point shows it, as `inject` gives it, with the body as a value. */
  readonly response: Readonly<Record<string, unknown>>;
  /** The responder that answered, at which the reply's debug point is. Undefined for the listener's own answer. */
  readonly source?: SourceLocation | undefined;
  /**
   * What a block of the script failed with, for an answer the listener gives
   * because of it, which fails the spans of the blocks it passes through
   * (OBS-011). Undefined for none.
   */
  readonly error?: unknown;
};

// A responder's answer, and as the reply's debug point shows it.
type Answered = { readonly answer: ServerAnswer; readonly response: Readonly<Record<string, unknown>> };

// What a call was answered with, which its span captures when it ends, if it
// captures `requests` and qualifies (OBS-014): the answer as the reply's
// debug point shows it, unless none was sent, as to a client that went away.
type Exchange = { sent?: Readonly<Record<string, unknown>> | undefined };

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: GrpcListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

// Whether a call that a route took was refused by gRPC's standards: answered
// with a status other than OK that is the client's to handle, such as
// INVALID_ARGUMENT or NOT_FOUND, rather than the server's fault (OBS-014).
function isRefusal(status: StatusName): boolean {
  return status !== 'OK' && !isServerFault(status);
}

// What the debug points of a call expose of its execution (EXC-002): its
// values, without the service's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config'));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// An answer the listener gives itself, which names only its status (RSP-002),
// and as the reply's debug point shows it.
function plainAnswer(status: StatusName): Answered {
  const message = MESSAGES[status];
  return { answer: { status, message }, response: { code: status, ...(message === undefined ? {} : { message }) } };
}

// Milliseconds since `start`, a time on the performance clock, to a tenth.
function since(start: number): number {
  return Math.round((performance.timeOrigin + performance.now() - start) * 10) / 10;
}

// The fields of an event's data that name what answered a call, those it has.
function namesOf(data: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    ['route', 'handler', 'workflow', 'agent'].flatMap((name) => (data[name] === undefined ? [] : [[name, data[name]]])),
  );
}

/**
 * Serves the unary methods of the services its `.proto` files declare, and
 * runs a workflow or agent for each call: the script type `GrpcListener`.
 * Each call is handled in an execution of its own (LSN-007), with its
 * request message as `request` and its metadata as `metadata`, by its
 * route's handlers, which run in order until the responder of one answers,
 * as an HTTP listener's route's do.
 */
export class GrpcListener implements IListener, IInjectable {
  private readonly what: string;
  private readonly schema: ProtoSchema;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly durations: IHistogram;
  private routes: readonly GrpcRoute[] = [];
  // The route of each method it serves, by the method's full name.
  private readonly byMethod = new Map<string, GrpcRoute>();
  private overrides = new Map<StatusName, GrpcResponder>();
  // The listener-level handlers and responders: a block of a route that is
  // one of them is reached through an alias, such as `Handler(@lookup)`,
  // which its span is named for (OBS-011).
  private handlers: ReadonlySet<GrpcHandler> = new Set();
  private responders: ReadonlySet<GrpcResponder> = new Set();
  private server: GrpcServer | undefined;
  private port: number | undefined;
  // The names and attributes of the spans of the listener and of its blocks,
  // those of a block reached through an alias apart, built the first time
  // telemetry records one, and kept: they are the same for every call
  // (OBS-011).
  private named: BlockSpan | undefined;
  private readonly blocks = new WeakMap<object, BlockSpan>();
  private readonly aliases = new WeakMap<object, BlockSpan>();
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly traced: readonly string[];
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its routes (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;

  /**
   * @param logger The system log, for starting and stopping, and faults the script did not cause.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go
   *   with another; GrpcError `GRPC_INVALID_PROTO` if the `.proto` files can't be read.
   */
  constructor(
    private readonly id: string,
    private readonly config: GrpcListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<GrpcListenerEvent>,
    private readonly options: GrpcListenerOptions = {},
  ) {
    this.what = `GrpcListener '${id}'`;
    if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
      throw new Error(`${this.what}: port must be a whole number from 1 to 65535, or 0 for any free port`);
    }
    for (const [name, value, least] of [
      ['drainTimeout', config.drainTimeout, 0],
      ['maxMessageSize', config.maxMessageSize, 1],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < least)) {
        throw new Error(`${this.what}: ${name} must be a whole number, ${String(least)} or more`);
      }
    }
    checkServerTls(config, this.what);
    this.schema = loadProtos(config.proto, this.what);
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.durations = this.telemetry.histogram('rpc.server.call.duration', {
      description: 'How long answering a gRPC call takes',
      duration: true,
    });
    this.traced = isList(options.traced) ? options.traced : [];
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.tracedMaps = new TracedMaps(this.telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      // What reads a header of OBS-012, and, in a map that reads what a
      // call gave back, what the Result of its workflow or agent marks
      // sensitive.
      mask: (resolver, block) =>
        headerMasked(resolver) ?? (block.called === undefined ? undefined : calledMask(resolver, block.called)),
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

  getConfig(): GrpcListenerConfig {
    return this.config;
  }

  getRoutes(): readonly GrpcRoute[] {
    return this.routes;
  }

  /**
   * Sets the routes, each of one method of the `.proto` files.
   *
   * @throws Error if two routes have the same id or method, or a route's
   *   method isn't a unary method of the files.
   */
  setRoutes(routes: readonly GrpcRoute[] | undefined): void {
    const byMethod = new Map<string, GrpcRoute>();
    const ids = new Set<string>();
    for (const route of routes ?? []) {
      if (ids.has(route.getId())) {
        throw new Error(`${this.what} has two routes with the id '${route.getId()}'`);
      }
      ids.add(route.getId());
      const method = this.schema.method(route.method, `${this.what}, route '${route.getId()}'`);
      if (method.kind !== 'unary') {
        throw new Error(
          `${this.what}, route '${route.getId()}': ${method.fullName} is a ${method.kind} method, which the listener can't serve yet`,
        );
      }
      const other = byMethod.get(method.fullName);
      if (other !== undefined) {
        throw new Error(
          `${this.what}: the routes '${other.getId()}' and '${route.getId()}' both serve ${method.fullName}`,
        );
      }
      byMethod.set(method.fullName, route);
    }
    this.routes = [...(routes ?? [])];
    this.byMethod.clear();
    for (const [name, route] of byMethod) {
      this.byMethod.set(name, route);
    }
  }

  /**
   * Sets the listener-level handlers, which run only where a route refers to
   * one, `Handler(@id)`, which the runtime gives it as the same handler, so
   * that the listener can tell the alias, which names its span (OBS-011).
   */
  setHandlers(handlers: readonly GrpcHandler[] | undefined): void {
    this.handlers = new Set(handlers);
  }

  /**
   * Sets the listener-level responders. One whose id names an answer the
   * listener gives itself, one of `BUILT_IN_RESPONSES`, replaces it; handlers
   * reuse any of them, where the script writes `Responder(@id)`, which the
   * runtime gives them as the same responder.
   *
   * @throws Error for a responder without an id, or two with the same id.
   */
  setResponders(responders: readonly GrpcResponder[] | undefined): void {
    const overrides = new Map<StatusName, GrpcResponder>();
    const ids = new Set<string>();
    for (const responder of responders ?? []) {
      const id = responder.getId();
      if (id === undefined) {
        throw new Error(
          `${this.what}: a responder of the listener needs an id, which names the answer it replaces, or by which handlers reuse it`,
        );
      }
      if (ids.has(id)) {
        throw new Error(`${this.what} has two responders with the id '${id}'`);
      }
      ids.add(id);
      const status = Object.hasOwn(BUILT_IN_RESPONSES, id) ? BUILT_IN_RESPONSES[id] : undefined;
      if (status !== undefined) {
        overrides.set(status, responder);
      }
    }
    this.overrides = overrides;
    this.responders = new Set(responders);
  }

  /**
   * Serves the services its routes serve, with the health service and
   * reflection if asked, and resolves once it accepts calls (LSN-001).
   *
   * @throws Error if it is already started, or can't listen, naming the address.
   */
  async start(context: ListenerContext): Promise<void> {
    if (this.server !== undefined) {
      throw new Error(`${this.what} is already started`);
    }
    const server = new GrpcServer({ what: this.what, tls: this.config, maxMessageSize: this.config.maxMessageSize });
    const services = this.services();
    for (const service of services) {
      server.serve(
        [...(this.schema.services.get(service)?.methods.values() ?? [])],
        () => (call) => this.handle(context, call),
      );
    }
    const health = this.config.health === false ? undefined : server.serveHealth(services);
    if (this.config.reflection === true) {
      server.serveReflection(this.schema, services);
    }
    const host = this.config.host ?? DEFAULT_HOST;
    let port: number;
    try {
      port = await server.listen(host, this.config.port);
    } catch (error) {
      await server.shutdown(0);
      throw error;
    }
    this.server = server;
    this.port = port;
    health?.set(true);
    this.logger.info('The gRPC listener started', {
      listener: this.id,
      host,
      port,
      services,
      ...(this.config.tlsCert === undefined ? {} : { tls: true }),
    });
  }

  /**
   * Takes no more calls, says so to the health service, and lets the calls in
   * progress finish, for up to the drain timeout (LSN-002), after which it
   * cancels them.
   */
  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    this.port = undefined;
    const drainTimeout = this.config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    if (!(await server.shutdown(drainTimeout))) {
      this.logger.warn('Calls still in progress were cancelled after the drain timeout', {
        listener: this.id,
        drainTimeout,
      });
    }
    this.logger.info('The gRPC listener stopped', { listener: this.id });
  }

  /**
   * Handles one call without listening (`IInjectable`), such as one a test
   * describes, as a call it receives: in an execution of its own, through its
   * route's handlers.
   *
   * @param event The call: its `method`, as `<package>.<Service>/<Method>`;
   *   its `body`, the request message as a value; and its `metadata`.
   * @throws Error if the event isn't a call of a method of a service it
   *   serves, or its body doesn't fit the method's request type.
   */
  async inject(context: ListenerContext, event: unknown): Promise<GrpcReply> {
    if (typeof event !== 'object' || event === null || typeof (event as { method?: unknown }).method !== 'string') {
      throw new Error(`${this.what} takes a call with its method, such as { method: "shop.v1.Orders/PlaceOrder" }`);
    }
    const { method: name, body, metadata } = event as { method: string; body?: unknown; metadata?: unknown };
    const method = this.schema.method(name, this.what);
    if (!this.services().includes(method.service)) {
      throw new Error(`${this.what} doesn't serve ${method.service}: none of its routes serves one of its methods`);
    }
    let bytes: Uint8Array;
    let values: MetadataValues;
    try {
      bytes = method.kind === 'unary' ? method.requestType.encode(body, 'body') : new Uint8Array();
      values = metadataValues(writeMetadata(metadata, 'metadata'));
    } catch (error) {
      throw new Error(`${this.what} can't send the call: ${messageOf(error)}`, { cause: error });
    }
    const answer = await this.handle(context, {
      method,
      bytes,
      metadata: values,
      signal: new AbortController().signal,
      arrivedAt: performance.timeOrigin + performance.now(),
    });
    return {
      code: answer.status,
      ...(answer.message === undefined || answer.status === 'OK' ? {} : { message: answer.message }),
      ...(answer.status === 'OK' ? { body: method.responseType.decode(answer.body ?? new Uint8Array()) } : {}),
      metadata: metadataValues(answer.metadata ?? []),
    };
  }

  // The services it serves: those of which a route serves a method.
  private services(): string[] {
    return [...new Set([...this.byMethod.keys()].map((name) => name.slice(0, name.lastIndexOf('/'))))];
  }

  // Handles one call in an execution of its own (LSN-007), with its request
  // message as `request` and its metadata as `metadata`, and the session the
  // runtime gives from the session mapping (EXC-004). The call has a server
  // span (OBS-003), from when it arrived until it is answered, which
  // continues the trace its caller sent, if any. It is named for the
  // listener, as the script writes it, `GrpcListener(api)` (OBS-011), and its
  // attributes give the service and the method, which OpenTelemetry's name
  // for it, `shop.v1.Orders/PlaceOrder`, is made of. Everything the execution
  // does runs in it, the listener's own events included. Once the call is
  // answered, it gets the values of the listener's traced map (OBS-013), and
  // what it captures of `requests` (OBS-014).
  private async handle(context: ListenerContext, call: ServerCall): Promise<ServerAnswer> {
    const { method, metadata, signal, arrivedAt } = call;
    const route = this.byMethod.get(method.fullName);
    let request: unknown = {};
    let problems: readonly string[] | undefined;
    if (method.kind === 'unary') {
      try {
        request = method.requestType.decode(call.bytes);
      } catch (error) {
        problems = error instanceof ValueError ? error.problems : [messageOf(error)];
      }
    }
    return context.execute({ values: { request, metadata }, session: this.options.session }, (execution) => {
      // While telemetry is off, nothing is built for it (OBS-006).
      const on = this.telemetry.enabled;
      let span: ISpan = NOOP_SPAN;
      const named = on ? (this.named ??= blockSpan(TYPE, this.id, { source: this.options.source })) : undefined;
      if (named !== undefined) {
        span = this.telemetry.startSpan(named.name, {
          kind: 'server',
          parent: this.telemetry.extract(metadata),
          startTime: arrivedAt,
          attributes: {
            ...named.attributes,
            'rpc.system': 'grpc',
            'rpc.service': method.service,
            'rpc.method': method.name,
            'server.port': this.port,
            ...sessionAttributes(execution.session, this.traced),
            'tessere.route.id': route?.getId(),
          },
        });
      }
      const exchange = this.capturing(span, call, request, problems);
      return span.run(async () => {
        try {
          const fields = { ...(route === undefined ? {} : { route: route.getId() }), method: method.fullName };
          if (execution.sessionError !== undefined) {
            this.events.emit('session.unmapped', { ...fields, error: execution.sessionError });
          }
          const outcome =
            route === undefined
              ? await this.outcome(span, method, fields, execution, () =>
                  this.builtIn('UNIMPLEMENTED', method, execution, 'request.unmatched', fields, false),
                )
              : // A call that a route takes is a debug frame of its own, at
                // the route, on a thread named after its method (DBG-011).
                await this.inRoute(route, execution, () =>
                  this.debug.frame(
                    { name: debugName('Route', route.getId()), thread: method.fullName, source: route.getSource() },
                    async () => {
                      const answered = await this.outcome(span, method, fields, execution, () =>
                        this.run(context, route, method, execution, problems, span),
                      );
                      // The reply is at the responder that gave it, or at the
                      // route for an answer of the listener's own. One whose
                      // call has been cancelled, as when its deadline passed
                      // while it was paused, isn't sent.
                      if (this.debug.enabled) {
                        await this.debug.point({
                          name: 'reply',
                          source: answered.source ?? route.getSource(),
                          values: { ...executionValues(execution), response: answered.response },
                          ...(signal.aborted ? { note: 'not sent: the call was cancelled' } : {}),
                        });
                      }
                      return answered;
                    },
                  ),
                );
          if (on) {
            this.answered(span, outcome, route !== undefined);
          }
          if (exchange !== undefined && !signal.aborted) {
            exchange.sent = outcome.response;
          }
          if (signal.aborted) {
            // The client went away, or its deadline passed: nothing is sent.
            this.events.emit('request.cancelled', {
              ...fields,
              ...namesOf(outcome.data),
              duration: since(arrivedAt),
            });
          } else {
            this.events.emit(outcome.event, {
              ...outcome.data,
              code: outcome.answer.status,
              duration: since(arrivedAt),
            });
          }
          if (on) {
            this.durations.record(since(arrivedAt), {
              'rpc.system': 'grpc',
              'rpc.service': method.service,
              'rpc.method': method.name,
              'rpc.grpc.status_code': statusCode(outcome.answer.status),
              'error.type': isServerFault(outcome.answer.status) ? outcome.answer.status : undefined,
              'tessere.component.id': this.id,
            });
          }
          return outcome.answer;
        } catch (error) {
          // An error that escapes, such as one of a debug point, fails the
          // call's span as it fails the route's.
          span.fail(error);
          throw error;
        } finally {
          // The listener's map reads the call as it came in, as its Session
          // does, whatever route took it.
          if (named !== undefined && this.tracedMap !== undefined) {
            const { config, session } = execution.values();
            await this.tracedMaps.record(
              span,
              { key: this, type: TYPE, id: this.id, name: named.name, traced: this.tracedMap },
              { config, session, request, metadata },
            );
          }
          span.end();
        }
      });
    });
  }

  // Keeps what the call's span captures of `requests` (OBS-014), which it
  // builds when it ends, if it qualifies: the metadata the operator names,
  // never a header of OBS-012, and the request message, as the listener read
  // it, or the size of one it couldn't read; and, once it is answered, the
  // answer's metadata, its status's message and its response message, as
  // they were sent. Nothing is kept, nor any closure made, unless the span
  // captures `requests`.
  private capturing(
    span: ISpan,
    call: ServerCall,
    request: unknown,
    problems: readonly string[] | undefined,
  ): Exchange | undefined {
    if (!captures(this.telemetry, 'requests') || !span.isRecording()) {
      return undefined;
    }
    const exchange: Exchange = {};
    capture(span, 'requests', () => {
      const { sent } = exchange;
      const { message, body, metadata } = sent ?? {};
      return {
        ...headerAttributes(this.telemetry, 'rpc.grpc.request.metadata.', call.metadata),
        'tessere.rpc.request.body': problems === undefined ? capturedBody(request) : capturedBody(call.bytes),
        ...headerAttributes(
          this.telemetry,
          'rpc.grpc.response.metadata.',
          metadata as Readonly<Record<string, unknown>> | undefined,
        ),
        'tessere.rpc.status_message': typeof message === 'string' && message !== '' ? message : undefined,
        'tessere.rpc.response.body': capturedBody(body),
      };
    });
    return exchange;
  }

  // Runs a call that a route takes in the route's span, `Route(id)`, the
  // child of the call's (OBS-011), until the call is answered. It mirrors the
  // call's outcome: a status that is the server's fault fails it, with the
  // status's name, as it fails the call's span, and one that is the client's
  // refuses it (OBS-014). Once the call is answered, it gets the values of
  // the route's traced map (OBS-013).
  private async inRoute(route: GrpcRoute, execution: Execution, fn: () => Promise<Outcome>): Promise<Outcome> {
    const span = this.startBlock(route, 'Route', route.getId(), route.getSource(), false);
    try {
      const outcome = await span.run(fn);
      if (isServerFault(outcome.answer.status)) {
        span.fail(outcome.answer.status);
      } else if (isRefusal(outcome.answer.status)) {
        refuse(span);
      }
      return outcome;
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      await this.traceRoute(route, span, execution);
      span.end();
    }
  }

  // Gives a route's span the values of its traced map (OBS-013), once the
  // call is answered, in the scope of its responders without what `vars`
  // holds: `request`, `metadata`, `session`, and what the handler that
  // answered called. `vars` is there, undefined, since its expressions are
  // compiled in the scope of the route's blocks, which `tessere validate`
  // keeps them from reading.
  private async traceRoute(route: GrpcRoute, span: ISpan, execution: Execution): Promise<void> {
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
  // block, `Handler` or `Responder(found)`, or, for one of the listener's own
  // that a route reaches through an alias, `Handler(@lookup)`, whose `code.*`
  // are where it is defined. Its name and attributes are built the first
  // time, and kept. While telemetry is off, it builds nothing, and gives
  // NOOP_SPAN (OBS-006).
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
  // captured too: masked as a traced value is, REDACTED for what reads a
  // header of OBS-012 and, for a handler's responder, ‹sensitive› for what
  // the Result of what the handler called marks sensitive, and for a
  // listener-level responder, what any route's handlers call. Nothing is
  // kept while conditions aren't captured.
  private captureReads(
    span: ISpan,
    responder: GrpcResponder,
    context: Readonly<Record<string, unknown>>,
    handler?: GrpcHandler,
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
      (resolver) => headerMasked(resolver) ?? calledMask(resolver, calledNow()),
    );
  }

  // Gives the result of a responder's condition on its span, as
  // `tessere.condition`, if it has one (OBS-011).
  private conditionOf(span: ISpan, responder: GrpcResponder, holds: boolean): void {
    if (span.isRecording() && responder.hasCondition()) {
      span.setAttributes({ 'tessere.condition': holds });
    }
  }

  // How a call of a route's method ends: its request message read, and the
  // route's handlers run in order, until one answers. A call that no handler
  // answers ends INTERNAL.
  private async run(
    context: ListenerContext,
    route: GrpcRoute,
    method: GrpcMethod,
    execution: Execution,
    problems: readonly string[] | undefined,
    span: ISpan,
  ): Promise<Outcome> {
    const fields = { route: route.getId(), method: method.fullName };
    // The listener's own event is emitted in the call's span, whose record
    // carries it, not in the route's, which is for what the script's blocks
    // do (OBS-011).
    span.run(() => {
      this.events.emit('request.received', fields);
    });
    if (problems !== undefined) {
      return this.builtIn('INVALID_ARGUMENT', method, execution, 'request.rejected', {
        ...fields,
        reason: 'decoding',
        problems,
      });
    }
    // The route's point, once the request message is read, before its
    // handlers (DBG-011). A call whose message can't be read has none: its
    // reply exposes it.
    if (this.debug.enabled) {
      const { request, metadata } = execution.values();
      await this.debug.point({ name: 'event', source: route.getSource(), values: { request, metadata } });
    }
    for (const handler of route.getHandlers()) {
      const outcome = await this.tryHandler(context, handler, method, execution, fields);
      if (outcome !== undefined) {
        return outcome;
      }
    }
    return this.builtIn('INTERNAL', method, execution, 'request.failed', { ...fields, reason: 'responder' });
  }

  // Runs one handler in its span, the child of the route's (OBS-011):
  // `Handler`, `Handler(id)`, or `Handler(@lookup)` for one of the listener's
  // own, reached through an alias. An error of a block inside it, which the
  // listener answers, fails it as it passes through.
  private async tryHandler(
    context: ListenerContext,
    handler: GrpcHandler,
    method: GrpcMethod,
    execution: Execution,
    fields: Readonly<Record<string, unknown>>,
  ): Promise<Outcome | undefined> {
    const span = this.startBlock(handler, 'Handler', handler.getId(), handler.getSource(), this.handlers.has(handler));
    try {
      const outcome = await span.run(() => this.runHandler(context, handler, method, execution, fields));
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
  // stored. A store that fails ends the call INTERNAL, without trying the
  // responders, which only ever see what succeeded.
  private async runHandler(
    context: ListenerContext,
    handler: GrpcHandler,
    method: GrpcMethod,
    execution: Execution,
    fields: Readonly<Record<string, unknown>>,
  ): Promise<Outcome | undefined> {
    const call = handler.getCall();
    const handlerId = handler.getId();
    const ids = {
      ...fields,
      ...(handlerId === undefined ? {} : { handler: handlerId }),
      ...(call === undefined ? {} : { [call.kind]: call.getWorkflowId() }),
    };
    if (call !== undefined) {
      const failed = await this.runCall(context, call, method, execution, ids);
      if (failed !== undefined) {
        return failed;
      }
    }

    let stored: Readonly<Record<string, unknown>> | undefined;
    try {
      stored = await handler.getStore(execution.values());
    } catch (error) {
      await this.failed(handler.getSource(), execution, error);
      const failed = await this.builtIn('INTERNAL', method, execution, 'request.failed', {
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
      let answered: Answered;
      try {
        const values = execution.values();
        this.captureReads(span, responder, values, handler);
        const holds = await span.run(() => responder.matches(values));
        this.conditionOf(span, responder, holds);
        if (!holds) {
          span.end();
          continue;
        }
        answered = await span.run(() => this.answer(responder, method, execution, 'OK'));
        if (isRefusal(answered.answer.status)) {
          refuse(span);
        }
        span.end();
      } catch (error) {
        span.fail(error);
        span.end();
        await this.failed(responder.getSource(), execution, error);
        const failed = await this.builtIn(
          'INTERNAL',
          method,
          execution,
          'request.failed',
          error instanceof ValueError
            ? { ...named, reason: 'response', problems: error.problems }
            : { ...named, reason: 'responder', error: messageOf(error) },
        );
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
  // the call: they end it INTERNAL, as a run that fails does (LSN-009).
  private async runCall(
    context: ListenerContext,
    call: WorkflowCall,
    method: GrpcMethod,
    execution: Execution,
    ids: Readonly<Record<string, unknown>>,
  ): Promise<Outcome | undefined> {
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      await this.failed(call.getSource(), execution, error);
      const failed = await this.builtIn('INTERNAL', method, execution, 'request.failed', {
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
      result = await context.workflowResolver(call.getWorkflowId(), params as WorkflowRequest);
    } catch (error) {
      // A workflow or agent that rejects its parameters hasn't started, and
      // reports nothing, so the call's outcome says what is wrong with them.
      if (error instanceof WorkflowParamsError) {
        await this.failed(call.getSource(), execution, error, { params });
        const rejected = await this.builtIn('INTERNAL', method, execution, 'request.failed', {
          ...ids,
          reason: 'parameters',
          problems: error.problems,
        });
        return { ...rejected, error };
      }
      // The workflow or agent reports its own failure, with the error (WF-041).
      const failed = await this.builtIn('INTERNAL', method, execution, 'request.failed', { ...ids, reason: call.kind });
      return { ...failed, error };
    }
    execution.set(call.kind, result);
    return undefined;
  }

  // A responder's answer, its body checked against the method's response
  // type and encoded, and its metadata checked; and the answer as the
  // reply's debug point shows it.
  private async answer(
    responder: GrpcResponder,
    method: GrpcMethod,
    execution: Execution,
    status: StatusName,
  ): Promise<Answered> {
    const response = await responder.respond(execution.values(), status);
    const metadata = writeMetadata(response.metadata, 'metadata');
    const ok = response.status === 'OK';
    return {
      answer: {
        status: response.status,
        message: response.message,
        ...(ok ? { body: method.responseType.encode(response.body, 'body') } : {}),
        metadata,
      },
      response: {
        code: response.status,
        ...(ok || response.message === undefined ? {} : { message: response.message }),
        ...(ok ? { body: response.body ?? {} } : {}),
        metadata: metadataValues(metadata),
      },
    };
  }

  // How a call ends: `fn`'s outcome, or, for a fault the script did not
  // cause, INTERNAL, which is logged in the call's span, `span`.
  private async outcome(
    span: ISpan,
    method: GrpcMethod,
    fields: Record<string, unknown>,
    execution: Execution,
    fn: () => Promise<Outcome>,
  ): Promise<Outcome> {
    try {
      return await fn();
    } catch (error) {
      span.run(() => {
        this.failedUnexpectedly(fields, error);
      });
      return this.builtIn('INTERNAL', method, execution, 'request.failed', { ...fields, reason: 'internal' });
    }
  }

  // An answer the listener gives itself, with its outcome: the listener-level
  // responder that replaces it, if there is one and its condition holds, else
  // one that names only the status (RSP-002). A replacement that fails is the
  // script's error: the call fails with the plain INTERNAL.
  //
  // The replacement acts here, so its span is the child of the span current
  // here (OBS-011): the handler's, for a failure in it, the route's, for a
  // call that none of its handlers answers, or whose message can't be read,
  // or the call's, for a call that no route takes. It is named as the
  // responder, without `@`, with the result of its condition. An answer the
  // listener gives itself, with no block, has none. For a call that a route
  // took, `routed`, a replacement that answers with a status that is the
  // client's has its span refused, as the route's is (OBS-014).
  private async builtIn(
    status: StatusName,
    method: GrpcMethod,
    execution: Execution,
    event: Outcome['event'],
    data: Record<string, unknown>,
    routed = true,
  ): Promise<Outcome> {
    const override = this.overrides.get(status);
    if (override === undefined) {
      return { event, data, ...plainAnswer(status) };
    }
    const responder = override.getId();
    const span = this.startBlock(override, 'Responder', responder, override.getSource(), false);
    try {
      const values = execution.values();
      this.captureReads(span, override, values);
      const holds = await span.run(() => override.matches(values));
      this.conditionOf(span, override, holds);
      if (!holds) {
        span.end();
        return { event, data, ...plainAnswer(status) };
      }
      const answered = await span.run(() => this.answer(override, method, execution, status));
      if (routed && isRefusal(answered.answer.status)) {
        refuse(span);
      }
      span.end();
      return { event, data: { ...data, responder }, ...answered, source: override.getSource() };
    } catch (error) {
      span.fail(error);
      span.end();
      await this.failed(override.getSource(), execution, error);
      // The failure is the replacement's now: the problems or the error of
      // the one it replaced no longer say why.
      const { problems: _problems, error: _error, ...rest } = data;
      return {
        event: 'request.failed',
        data: {
          ...rest,
          reason: error instanceof ValueError ? 'response' : 'responder',
          responder,
          ...(error instanceof ValueError ? { problems: error.problems } : { error: messageOf(error) }),
        },
        ...plainAnswer('INTERNAL'),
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

  // What a call's span says once it is answered: its status, and the handler
  // that answered, if it has an id, failing it for a fault of the server, as
  // OpenTelemetry's conventions for RPC say. A status that is the client's,
  // to a call that a route took, refuses it, which the span captures as a
  // failure (OBS-014). A call that no route takes, which anyone can send, is
  // never refused.
  private answered(span: ISpan, outcome: Outcome, routed: boolean): void {
    const { status } = outcome.answer;
    span.setAttributes({
      'rpc.grpc.status_code': statusCode(status),
      'tessere.handler.id': typeof outcome.data.handler === 'string' ? outcome.data.handler : undefined,
    });
    if (isServerFault(status)) {
      span.fail(status);
    } else if (routed && isRefusal(status)) {
      refuse(span);
    }
  }

  // A call failed for a reason the script did not cause: the operator needs
  // the error itself (LOG-021).
  private failedUnexpectedly(fields: Record<string, unknown>, error: unknown): void {
    this.logger.error('A gRPC call failed unexpectedly', {
      listener: this.id,
      ...fields,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
  }
}
