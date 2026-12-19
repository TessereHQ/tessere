import type {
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
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import {
  debugName,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  sessionAttributes,
  WorkflowParamsError,
} from '@tessere/core';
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
   * The names of the session's values that also go on the span of each
   * call, as `tessere.session.<name>`, beside its id (LSN-011). Undefined
   * for none.
   */
  readonly traced?: readonly string[] | undefined;
  /** A server span for each call, and its duration (OBS-003, OBS-004). Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
  /**
   * Its debugger handle, `$debug`: in debug mode, each call a route takes is
   * a frame, at the route, with a point at its request, at each handler's
   * call, at its reply and at a failure of the script (DBG-011). Undefined
   * to report nothing.
   */
  readonly debug?: IDebugger | undefined;
};

/** The events a gRPC listener emits. */
export type GrpcListenerEvent =
  | 'session.unmapped'
  | 'request.received'
  | 'request.completed'
  | 'request.unmatched'
  | 'request.rejected'
  | 'request.failed'
  | 'request.cancelled';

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
};

// A responder's answer, and as the reply's debug point shows it.
type Answered = { readonly answer: ServerAnswer; readonly response: Readonly<Record<string, unknown>> };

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

// Milliseconds since `start`, in milliseconds since the epoch, to a tenth.
function since(start: number): number {
  return Math.round((Date.now() - start) * 10) / 10;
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
  private server: GrpcServer | undefined;
  private port: number | undefined;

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
   * Sets the listener-level responders. One whose id names an answer the
   * listener gives itself, one of `BUILT_IN_RESPONSES`, replaces it; handlers
   * reuse the others, where the script writes `Responder(@id)`, which the
   * runtime gives them as the same responder. The listener-level handlers are
   * not set: routes refer to them in the same way.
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
      arrivedAt: Date.now(),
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
  // continues the trace its caller sent, if any.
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
      const span = on
        ? this.telemetry.startSpan(method.fullName, {
            kind: 'server',
            parent: this.telemetry.extract(metadata),
            startTime: arrivedAt,
            attributes: {
              'rpc.system': 'grpc',
              'rpc.service': method.service,
              'rpc.method': method.name,
              'server.port': this.port,
              ...sessionAttributes(execution.session, this.options.traced),
              'tessere.route.id': route?.getId(),
            },
          })
        : NOOP_SPAN;
      return span.run(async () => {
        try {
          const fields = { ...(route === undefined ? {} : { route: route.getId() }), method: method.fullName };
          if (execution.sessionError !== undefined) {
            this.events.emit('session.unmapped', { ...fields, error: execution.sessionError });
          }
          const outcome =
            route === undefined
              ? await this.outcome(method, fields, execution, () =>
                  this.builtIn('UNIMPLEMENTED', method, execution, 'request.unmatched', fields),
                )
              : // A call that a route takes is a debug frame of its own, at
                // the route, on a thread named after its method (DBG-011).
                await this.debug.frame(
                  { name: debugName('Route', route.getId()), thread: method.fullName, source: route.getSource() },
                  async () => {
                    const answered = await this.outcome(method, fields, execution, () =>
                      this.run(context, route, method, execution, problems),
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
                );
          if (on) {
            this.answered(span, outcome);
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
        } finally {
          span.end();
        }
      });
    });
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
  ): Promise<Outcome> {
    const fields = { route: route.getId(), method: method.fullName };
    this.events.emit('request.received', fields);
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
      const outcome = await this.runHandler(context, handler, method, execution, fields);
      if (outcome !== undefined) {
        return outcome;
      }
    }
    return this.builtIn('INTERNAL', method, execution, 'request.failed', { ...fields, reason: 'responder' });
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
      return this.builtIn('INTERNAL', method, execution, 'request.failed', {
        ...ids,
        reason: 'store',
        error: messageOf(error),
      });
    }
    if (stored !== undefined) {
      // A value that is undefined is left out; null is kept.
      const given = Object.entries(stored).filter(([, value]) => value !== undefined);
      const vars = execution.values().vars as Readonly<Record<string, unknown>> | undefined;
      execution.set('vars', { ...vars, ...Object.fromEntries(given) });
    }

    for (const responder of handler.getResponders()) {
      const responderId = responder.getId();
      const named = { ...ids, ...(responderId === undefined ? {} : { responder: responderId }) };
      let answered: Answered;
      try {
        if (!(await responder.matches(execution.values()))) {
          continue;
        }
        answered = await this.answer(responder, method, execution, 'OK');
      } catch (error) {
        await this.failed(responder.getSource(), execution, error);
        if (error instanceof ValueError) {
          return this.builtIn('INTERNAL', method, execution, 'request.failed', {
            ...named,
            reason: 'response',
            problems: error.problems,
          });
        }
        return this.builtIn('INTERNAL', method, execution, 'request.failed', {
          ...named,
          reason: 'responder',
          error: messageOf(error),
        });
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
      return this.builtIn('INTERNAL', method, execution, 'request.failed', {
        ...ids,
        reason: 'mapping',
        error: messageOf(error),
      });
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
    let result: WorkflowResult;
    try {
      result = await context.workflowResolver(call.getWorkflowId(), params as WorkflowRequest);
    } catch (error) {
      // A workflow or agent that rejects its parameters hasn't started, and
      // reports nothing, so the call's outcome says what is wrong with them.
      if (error instanceof WorkflowParamsError) {
        await this.failed(call.getSource(), execution, error, { params });
        return this.builtIn('INTERNAL', method, execution, 'request.failed', {
          ...ids,
          reason: 'parameters',
          problems: error.problems,
        });
      }
      // The workflow or agent reports its own failure, with the error (WF-041).
      return this.builtIn('INTERNAL', method, execution, 'request.failed', { ...ids, reason: call.kind });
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
  // cause, INTERNAL.
  private async outcome(
    method: GrpcMethod,
    fields: Record<string, unknown>,
    execution: Execution,
    fn: () => Promise<Outcome>,
  ): Promise<Outcome> {
    try {
      return await fn();
    } catch (error) {
      this.failedUnexpectedly(fields, error);
      return this.builtIn('INTERNAL', method, execution, 'request.failed', { ...fields, reason: 'internal' });
    }
  }

  // An answer the listener gives itself, with its outcome: the listener-level
  // responder that replaces it, if there is one and its condition holds, else
  // one that names only the status (RSP-002). A replacement that fails is the
  // script's error: the call fails with the plain INTERNAL.
  private async builtIn(
    status: StatusName,
    method: GrpcMethod,
    execution: Execution,
    event: Outcome['event'],
    data: Record<string, unknown>,
  ): Promise<Outcome> {
    const override = this.overrides.get(status);
    if (override === undefined) {
      return { event, data, ...plainAnswer(status) };
    }
    const responder = override.getId();
    try {
      if (!(await override.matches(execution.values()))) {
        return { event, data, ...plainAnswer(status) };
      }
      return {
        event,
        data: { ...data, responder },
        ...(await this.answer(override, method, execution, status)),
        source: override.getSource(),
      };
    } catch (error) {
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
  // OpenTelemetry's conventions for RPC say.
  private answered(span: ISpan, outcome: Outcome): void {
    const { status } = outcome.answer;
    span.setAttributes({
      'rpc.grpc.status_code': statusCode(status),
      'tessere.handler.id': typeof outcome.data.handler === 'string' ? outcome.data.handler : undefined,
    });
    if (isServerFault(status)) {
      span.fail(status);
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
