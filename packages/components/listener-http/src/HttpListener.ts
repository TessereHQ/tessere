import { STATUS_CODES } from 'node:http';
import type {
  Config,
  Execution,
  ExecutionStarter,
  IEventEmitter,
  IExecutionContext,
  IListener,
  ILogger,
  IResolver,
  ListenerContext,
  WorkflowRequest,
  WorkflowResolver,
  WorkflowResult,
} from '@tessere/core';
import { PROGRESS, WorkflowParamsError } from '@tessere/core';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DEFAULT_KEEP_ALIVE, EventStream } from './EventStream';
import type { Handler } from './Handler';
import type { HttpRequest, HttpResponse, IHttpResponder } from './Http';
import type { HttpMethod, Route } from './Route';
import type { WorkflowCall } from './WorkflowCall';

export type HttpListenerConfig = Config & {
  port: number;
  /** Undefined for `0.0.0.0`. */
  host?: string | undefined;
  /** Milliseconds to let in-flight requests finish on stop. Undefined for 10000. */
  drainTimeout?: number | undefined;
  /** Milliseconds without an event after which a stream sends a comment. Undefined for 15000. */
  keepAlive?: number | undefined;
};

/**
 * The events an HTTP listener emits. Each request ends in exactly one of
 * the five outcomes, after `request.received` for one that matches a route.
 * `session.unmapped` says that the session mapping failed for a request, and
 * comes first.
 */
export type HttpListenerEvent =
  | 'session.unmapped'
  | 'request.received'
  | 'request.completed'
  | 'request.unmatched'
  | 'request.malformed'
  | 'request.rejected'
  | 'request.failed'
  | 'request.cancelled'
  | 'stream.event.failed';

// How a request ended: the event that says so, what it adds to the fields
// every outcome has, and the response.
type Outcome = {
  event: Exclude<
    HttpListenerEvent,
    'session.unmapped' | 'request.received' | 'request.cancelled' | 'stream.event.failed'
  >;
  data: Record<string, unknown>;
  response: HttpResponse;
};

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_DRAIN_TIMEOUT = 10_000;

// The methods a route can match, to find those a path allows (LHTTP-014).
const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * The ids by which a listener-level responder replaces a response the
 * listener sends itself (LHTTP-015): each status's reason phrase, in kebab
 * case.
 */
export const BUILT_IN_RESPONSES: Readonly<Record<string, number>> = {
  'bad-request': 400,
  'not-found': 404,
  'method-not-allowed': 405,
  'payload-too-large': 413,
  'unsupported-media-type': 415,
  'internal-server-error': 500,
};

// A response that names only the status, so it reveals nothing about the
// service (RSP-002).
function statusResponse(statusCode: number): HttpResponse {
  return {
    statusCode,
    headers: {},
    body: { message: STATUS_CODES[statusCode] ?? 'Error' },
  };
}

function send(reply: FastifyReply, response: HttpResponse): FastifyReply {
  return reply.code(response.statusCode).headers(response.headers).send(response.body);
}

function toHttpRequest(request: FastifyRequest): HttpRequest {
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter((entry): entry is [string, string | string[]] => entry[1] !== undefined),
  );
  return {
    method: request.method,
    path: pathOf(request),
    params: { ...(request.params as Record<string, string> | undefined) },
    query: { ...(request.query as Record<string, string | string[]> | undefined) },
    headers,
    body: request.body ?? null,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The path of a request, without its query string, which can hold secrets.
function pathOf(request: FastifyRequest): string {
  return request.url.split('?', 1)[0] ?? request.url;
}

// When each request arrived, from Fastify's first hook, so that a duration
// includes reading the body.
const arrivals = new WeakMap<FastifyRequest, number>();

// Milliseconds since the request arrived, to a tenth.
function durationOf(request: FastifyRequest): number {
  const arrived = arrivals.get(request) ?? performance.now();
  return Math.round((performance.now() - arrived) * 10) / 10;
}

// Whether a request asks for server-sent events.
function acceptsEventStream(request: HttpRequest): boolean {
  return [request.headers.accept].flat().some((value) => value?.includes('text/event-stream') === true);
}

// The ids of what answered or failed, for an event, leaving out those that
// have none.
function idsOf(ids: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(ids).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

/**
 * Receives HTTP requests and answers them with the handlers of the route each
 * matches. The script type `HttpListener`.
 *
 * Each request, whether it matches a route or not, is handled in an execution
 * of its own (LSN-007), which the framework starts with the request, and
 * whose session the listener's session mapping gives (EXC-004). The listener
 * runs the route's handlers in order (LHTTP-012): each calls a workflow, whose
 * result it keeps as `workflow`, keeps what its `store` gives in `vars`, and
 * answers with the first of its responders whose condition holds; otherwise
 * the next handler runs. What happens to requests is reported as events
 * (LOG-021); the system log gets the listener starting and stopping, and the
 * error behind a request that fails unexpectedly.
 */
export class HttpListener implements IListener {
  private routes: readonly Route[] = [];
  private overrides = new Map<number, IHttpResponder>();
  private server: FastifyInstance | null = null;

  /**
   * @param sessionMapping The `Session` block: the session's attributes, from
   *   `request` and `config` (EXC-004). Undefined for none.
   * @param context The execution context, in which a streaming call's run
   *   gets its progress channel. Undefined for a listener that cannot stream.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: HttpListenerConfig,
    private readonly sessionMapping: IResolver | undefined,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<HttpListenerEvent>,
    private readonly context?: IExecutionContext,
  ) {}

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getType(): string {
    return 'HttpListener';
  }

  getConfig(): Config {
    return this.config;
  }

  /** Sets the routes, which take effect on the next start. */
  setRoutes(routes: readonly Route[] | undefined): void {
    this.routes = routes ?? [];
  }

  getRoutes(): readonly Route[] {
    return this.routes;
  }

  /**
   * Sets the listener-level responders: those whose id is one of
   * `BUILT_IN_RESPONSES` replace the response the listener sends itself
   * (LHTTP-015). The others answer only where a handler refers to them.
   */
  setResponders(responders: readonly IHttpResponder[] | undefined): void {
    this.overrides = new Map(
      (responders ?? []).flatMap((responder) => {
        const id = responder.getId();
        const status = id === undefined ? undefined : BUILT_IN_RESPONSES[id];
        return status === undefined ? [] : [[status, responder] as const];
      }),
    );
  }

  async start(context: ListenerContext): Promise<void> {
    const { workflowResolver, execute } = context;
    if (this.server !== null) {
      throw new Error(`The HTTP listener '${this.id}' is already started`);
    }
    // Register each route with Fastify. Each request that matches one is
    // handled in an execution of its own, and `outcome` gives its response
    // and how it ended.
    const server = Fastify({ logger: false });
    server.addHook('onRequest', (request, _reply, done) => {
      arrivals.set(request, performance.now());
      done();
    });
    for (const route of this.routes) {
      server.route({
        method: route.getMethod(),
        url: route.getPattern(),
        handler: (request, reply) => {
          const httpRequest = toHttpRequest(request);
          return this.inExecution(execute, httpRequest, route.getId(), async (execution) => {
            const { method, path } = httpRequest;
            this.events.emit('request.received', { route: route.getId(), method, path });
            // A request that asks for server-sent events may be answered with
            // a stream, once a streaming call's run starts.
            const stream =
              acceptsEventStream(httpRequest) && this.context !== undefined
                ? new EventStream(reply, this.config.keepAlive ?? DEFAULT_KEEP_ALIVE)
                : undefined;
            const outcome = await this.outcome(route, execution, workflowResolver, stream);
            if (stream?.isClosed() === true) {
              const { handler, workflow, agent } = outcome.data;
              this.events.emit('request.cancelled', {
                route: route.getId(),
                ...idsOf({ handler, workflow, agent } as Record<string, string | undefined>),
                method,
                path,
                duration: durationOf(request),
              });
              return undefined;
            }
            const streamed = stream?.isOpen() === true;
            this.events.emit(outcome.event, {
              route: route.getId(),
              ...outcome.data,
              ...(streamed ? { streamed } : {}),
              method,
              path,
              statusCode: outcome.response.statusCode,
              duration: durationOf(request),
            });
            if (stream !== undefined && streamed) {
              // The response has started: it ends with the one the handlers
              // give, as an event, without its headers.
              const { statusCode, body } = outcome.response;
              stream.end(outcome.event === 'request.completed' ? 'result' : 'error', { status: statusCode, body });
              return undefined;
            }
            return send(reply, outcome.response);
          });
        },
      });
    }

    // A request that matches no route: 405 when its path matches a route of
    // another method, with the methods it does allow (LHTTP-014), and 404
    // otherwise (LSN-004). Both are handled in an execution of their own too.
    server.setNotFoundHandler((request, reply) =>
      this.inExecution(execute, toHttpRequest(request), undefined, async (execution) => {
        // Fastify's types leave out that findRoute gives null for no route.
        const allowed: string[] = METHODS.filter(
          (method) => (server.findRoute({ method, url: request.url }) as unknown) !== null,
        );
        const allow = allowed.includes('GET') ? [...allowed, 'HEAD'] : allowed;
        const unmatched = allow.length === 0 ? {} : { allow };
        const outcome = await this.builtIn(allow.length === 0 ? 404 : 405, execution, 'request.unmatched', unmatched);
        const response =
          allow.length === 0
            ? outcome.response
            : { ...outcome.response, headers: { ...outcome.response.headers, allow: allow.join(', ') } };
        this.events.emit(outcome.event, {
          ...outcome.data,
          method: request.method,
          path: pathOf(request),
          statusCode: response.statusCode,
          duration: durationOf(request),
        });
        return send(reply, response);
      }),
    );

    // A request Fastify rejects before any route handles it, such as one with
    // a body that is not valid JSON, keeps the 4xx status Fastify gives it.
    // Anything else is unexpected.
    server.setErrorHandler((error, request, reply) =>
      this.inExecution(execute, toHttpRequest(request), undefined, async (execution) => {
        const status = (error as { statusCode?: unknown }).statusCode;
        const statusCode = typeof status === 'number' && status >= 400 && status < 500 ? status : 500;
        const fields = { method: request.method, path: pathOf(request) };
        let outcome: Outcome;
        if (statusCode === 500) {
          this.failedUnexpectedly(undefined, fields, error);
          outcome = await this.builtIn(500, execution, 'request.failed', { reason: 'internal' });
        } else {
          outcome = await this.builtIn(statusCode, execution, 'request.malformed', { error: messageOf(error) });
        }
        this.events.emit(outcome.event, {
          ...outcome.data,
          ...fields,
          statusCode: outcome.response.statusCode,
          duration: durationOf(request),
        });
        return send(reply, outcome.response);
      }),
    );

    // Listen. If the port cannot be opened, nothing is left running.
    const host = this.config.host ?? DEFAULT_HOST;
    try {
      await server.listen({ port: this.config.port, host });
    } catch (error) {
      await server.close();
      throw new Error(
        `The HTTP listener '${this.id}' cannot listen on ${host}:${this.config.port}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    this.server = server;
    const address = server.server.address();
    this.logger.info('The HTTP listener started', {
      listener: this.id,
      host,
      port: typeof address === 'object' && address !== null ? address.port : this.config.port,
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) {
      return;
    }
    this.server = null;
    const drainTimeout = this.config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    // Closing stops new requests and waits for those in flight (LSN-002).
    const timer = setTimeout(() => {
      this.logger.warn('Closing requests still in flight after the drain timeout', {
        listener: this.id,
        drainTimeout,
      });
      server.server.closeAllConnections();
    }, drainTimeout);
    try {
      await server.close();
    } finally {
      clearTimeout(timer);
    }
    this.logger.info('The HTTP listener stopped', { listener: this.id });
  }

  // Handles a request in an execution of its own (LSN-007), which the
  // framework starts with the request, and whose session it gives from the
  // session mapping (EXC-004). A mapping that fails does not fail the request:
  // the framework says what went wrong, and the listener reports it first, in
  // that execution.
  private inExecution<T>(
    execute: ExecutionStarter,
    request: HttpRequest,
    route: string | undefined,
    fn: (execution: Execution) => Promise<T>,
  ): Promise<T> {
    return execute({ values: { request }, session: this.sessionMapping }, (execution) => {
      const { sessionError } = execution;
      if (sessionError !== undefined) {
        const { method, path } = request;
        this.events.emit('session.unmapped', {
          ...(route === undefined ? {} : { route }),
          method,
          path,
          error: sessionError,
        });
      }
      return fn(execution);
    });
  }

  // How a request that matched a route ends. Anything that fails
  // unexpectedly is a fault the script did not cause: the error goes to the
  // system log, and the event says only that the request failed (LOG-021).
  private async outcome(
    route: Route,
    execution: Execution,
    workflowResolver: WorkflowResolver,
    stream: EventStream | undefined,
  ): Promise<Outcome> {
    try {
      return await this.handle(route, execution, workflowResolver, stream);
    } catch (error) {
      const request = execution.values().request as HttpRequest;
      this.failedUnexpectedly(route.getId(), { method: request.method, path: request.path }, error);
      return this.builtIn(500, execution, 'request.failed', { reason: 'internal' });
    }
  }

  // Runs the route's handlers in order, until one answers (LHTTP-012). A
  // request that no handler answers ends with a 500.
  private async handle(
    route: Route,
    execution: Execution,
    workflowResolver: WorkflowResolver,
    stream: EventStream | undefined,
  ): Promise<Outcome> {
    for (const handler of route.getHandlers()) {
      const outcome = await this.runHandler(route, handler, execution, workflowResolver, stream);
      if (outcome !== undefined) {
        return outcome;
      }
    }
    return this.builtIn(500, execution, 'request.failed', { reason: 'responder' });
  }

  // Runs one handler: calls its workflow or agent, if it has one (see
  // `runCall`), keeps what its store gives in `vars`, and answers with its
  // first responder whose condition holds; undefined when none does. A store
  // that fails ends the request with a 500, without trying the responders,
  // which only ever see what succeeded.
  private async runHandler(
    route: Route,
    handler: Handler,
    execution: Execution,
    workflowResolver: WorkflowResolver,
    stream: EventStream | undefined,
  ): Promise<Outcome | undefined> {
    const call = handler.getCall();
    const ids = { handler: handler.getId(), ...(call === undefined ? {} : { [call.kind]: call.getWorkflowId() }) };
    if (call !== undefined) {
      const failed = await this.runCall(route, call, ids, execution, workflowResolver, stream);
      if (failed !== undefined) {
        return failed;
      }
    }

    try {
      const stored = await handler.getStore(execution.values());
      if (stored !== undefined) {
        const given = Object.entries(stored).filter(([, value]) => value !== undefined);
        const vars = execution.values().vars as Readonly<Record<string, unknown>>;
        execution.set('vars', { ...vars, ...Object.fromEntries(given) });
      }
    } catch (error) {
      return this.builtIn(500, execution, 'request.failed', {
        ...idsOf(ids),
        reason: 'store',
        error: messageOf(error),
      });
    }

    // A responder whose expressions fail is the script's error, so it is an
    // outcome like the others.
    for (const responder of handler.getResponders()) {
      const answered = idsOf({ ...ids, responder: responder.getId() });
      try {
        const values = execution.values();
        if (await responder.matches(values)) {
          return { event: 'request.completed', data: answered, response: await responder.respond(values) };
        }
      } catch (error) {
        return this.builtIn(500, execution, 'request.failed', {
          ...answered,
          reason: 'responder',
          error: messageOf(error),
        });
      }
    }
    return undefined;
  }

  // Runs a handler's call: maps its parameters, calls its workflow or agent
  // and keeps the result as `workflow` or `agent`; undefined when it
  // succeeds. Parameters that cannot be mapped, or are not valid, end the
  // request with a 400, and a workflow or agent that fails with a 500
  // (LSN-009). An agent is a workflow to the framework, so the workflow
  // resolver starts both. A call that streams runs with a progress channel,
  // which sends the client what its Stream block lets through.
  private async runCall(
    route: Route,
    call: WorkflowCall,
    ids: Record<string, string | undefined>,
    execution: Execution,
    workflowResolver: WorkflowResolver,
    stream: EventStream | undefined,
  ): Promise<Outcome | undefined> {
    const workflow = call.getWorkflowId();
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      return this.builtIn(400, execution, 'request.rejected', {
        ...idsOf(ids),
        reason: 'mapping',
        problems: [messageOf(error)],
      });
    }

    const options = call.getStream();
    const context = this.context;
    const channel =
      stream === undefined || options === undefined || context === undefined
        ? undefined
        : stream.channel(
            workflow,
            options,
            () => execution.values(),
            (form, event, error) => {
              this.events.emit('stream.event.failed', { route: route.getId(), form, event, error: messageOf(error) });
            },
          );
    const run = (): Promise<WorkflowResult> => workflowResolver(workflow, params as WorkflowRequest);

    // The workflow reports its own failure, with the error (WF-041).
    let result: WorkflowResult;
    try {
      result = await (channel === undefined || context === undefined
        ? run()
        : context.withValue(PROGRESS, channel, run));
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        return await this.builtIn(400, execution, 'request.rejected', {
          ...idsOf(ids),
          reason: 'parameters',
          problems: error.problems,
        });
      }
      return await this.builtIn(500, execution, 'request.failed', { ...idsOf(ids), reason: call.kind });
    } finally {
      // What the run reported goes out before what follows it.
      await channel?.drained();
    }
    execution.set(call.kind, result);
    return undefined;
  }

  // A response the listener sends itself, with its outcome: the listener-level
  // responder that replaces it, if there is one and its condition holds, else
  // one that names only the status (LHTTP-006, LHTTP-015). A replacement that
  // fails is the script's error: the request fails with the plain 500.
  private async builtIn(
    statusCode: number,
    execution: Execution,
    event: Outcome['event'],
    data: Record<string, unknown>,
  ): Promise<Outcome> {
    const override = this.overrides.get(statusCode);
    if (override === undefined) {
      return { event, data, response: statusResponse(statusCode) };
    }
    const values = execution.values();
    const responder = override.getId();
    try {
      if (!(await override.matches(values))) {
        return { event, data, response: statusResponse(statusCode) };
      }
      return { event, data: { ...data, responder }, response: await override.respond(values, statusCode) };
    } catch (error) {
      return {
        event: 'request.failed',
        data: { ...data, reason: 'responder', responder, error: messageOf(error) },
        response: statusResponse(500),
      };
    }
  }

  // A request failed for a reason the script did not cause: the operator needs
  // the error itself (LOG-021).
  private failedUnexpectedly(route: string | undefined, fields: Record<string, unknown>, error: unknown): void {
    this.logger.error('A request failed unexpectedly', {
      listener: this.id,
      ...(route === undefined ? {} : { route }),
      ...fields,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
  }
}
