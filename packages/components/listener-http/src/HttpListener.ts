import { STATUS_CODES } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type {
  Config,
  Execution,
  ExecutionStarter,
  IDebugger,
  IEventEmitter,
  IExecutionContext,
  IHistogram,
  IInjectable,
  IListener,
  ILogger,
  IResolver,
  ISpan,
  ITelemetry,
  IUpDownCounter,
  ListenerContext,
  SourceLocation,
  WorkflowRequest,
  WorkflowResolver,
  WorkflowResult,
} from '@tessere/core';
import {
  debugName,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  PROGRESS,
  sessionAttributes,
  WorkflowParamsError,
} from '@tessere/core';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest, InjectOptions } from 'fastify';
import { DEFAULT_KEEP_ALIVE, EventStream } from './EventStream';
import type { Handler } from './Handler';
import type {
  CheckError,
  HttpRequest,
  HttpResponse,
  IHttpResponder,
  ResponseCheckResult,
  ResponseOrigin,
} from './Http';
import type { HttpMethod, Route } from './Route';
import type { Validator, ValidatorResult } from './Validator';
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

/** What an HTTP listener may take besides its id, its config and what is injected. */
export type HttpListenerOptions = {
  description?: string | undefined;
  /**
   * The `Session` block: the session's attributes, from `request` and
   * `config` (EXC-004). Undefined for none.
   */
  session?: IResolver | undefined;
  /**
   * The names of the session's values that also go on the span of each
   * request, as `tessere.session.<name>`, beside its id (LSN-011). Undefined
   * for none.
   */
  traced?: readonly string[] | undefined;
  /**
   * The listener's `$telemetry`: a span for each request, which continues
   * its caller's trace, and the durations of requests (OBS-003, OBS-004).
   * Undefined to record nothing.
   */
  telemetry?: ITelemetry | undefined;
  /**
   * The listener's `$debug`, through which each request that a route takes
   * reports its debug points (DBG-011): its event, each call, the reply, and
   * a failure of the script's expressions. Undefined to report none.
   */
  debug?: IDebugger | undefined;
};

/**
 * How a listener built on the HTTP listener, such as the OpenAPI listener,
 * changes it. A script's `HttpListener` has none.
 */
export type HttpListenerExtension = {
  /** The listener's name in its log messages and errors, such as `OpenAPI`. `HTTP` if not given. */
  name?: string | undefined;
  /** Responses the listener gives itself besides `BUILT_IN_RESPONSES`, by the id that replaces each, such as `not-implemented` for 501. */
  builtInResponses?: Readonly<Record<string, number>> | undefined;
  /** Whether a response the listener gives itself to a request a route's check refuses holds the check's errors. */
  errorsInBody?: boolean | undefined;
  /**
   * Whether expressions read `errors`, what a route's check found wrong with
   * a request. It is in every execution, undefined unless the check refused
   * the request, since an expression can't read a name its context lacks.
   */
  errorsInScope?: boolean | undefined;
  /** Whether bodies of every media type are read, so that the routes' checks answer those they don't take. */
  anyMediaType?: boolean | undefined;
  /**
   * The message of the 400 the listener gives a body it can't read, such as
   * JSON that isn't valid, which it then always gives itself: a `bad-request`
   * responder doesn't replace it. Undefined for the status's reason phrase,
   * and a 400 that `bad-request` replaces.
   */
  malformedBodyMessage?: string | undefined;
};

/**
 * The events an HTTP listener emits. Each request ends in exactly one of
 * the outcomes, after `request.received` for one that matches a route.
 * `session.unmapped` says that the session mapping failed for a request, and
 * comes first. `response.invalid` is the outcome of a request whose response
 * a route's check refuses, which only a listener built on the HTTP listener
 * gives its routes.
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
  | 'response.invalid'
  | 'stream.event.failed';

// How a request ended: the event that says so, what it adds to the fields
// every outcome has, and the response, with where it came from when a route's
// check is to check it, and where the responder that gave it is written, for
// the reply's debug point.
type Outcome = {
  event: Exclude<
    HttpListenerEvent,
    'session.unmapped' | 'request.received' | 'request.cancelled' | 'stream.event.failed'
  >;
  data: Record<string, unknown>;
  response: HttpResponse;
  origin?: ResponseOrigin;
  source?: SourceLocation | undefined;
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
// service (RSP-002), or, for a request a route's check refuses, also what the
// check found wrong with the client's own request. A listener built on this
// one may say more of a body it can't read.
function statusResponse(statusCode: number, errors?: readonly CheckError[], message?: string): HttpResponse {
  return {
    statusCode,
    headers: {},
    body: { message: message ?? STATUS_CODES[statusCode] ?? 'Error', ...(errors === undefined ? {} : { errors }) },
  };
}

// Whether the server refused a request for a body it can't read, such as
// JSON that isn't valid or a JSON body that is empty: the errors of its
// content-type parsers, which say 400. The code is read by its shape, since
// the error may come from another realm.
function isMalformedBody(error: unknown, statusCode: number): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return statusCode === 400 && typeof code === 'string' && code.startsWith('FST_ERR_CTP_');
}

// The problems of a check's errors, one by one, for an event: where each is,
// and what is wrong, without the value.
function problemsOf(errors: readonly CheckError[]): Record<string, unknown>[] {
  return errors.flatMap((error) =>
    error.problems.map(({ code, message }) => ({
      in: error.in,
      ...(error.name === undefined ? {} : { name: error.name }),
      path: error.path,
      code,
      message,
    })),
  );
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

// The message of an error of Fastify's router, such as
// `'/a/%zz?secret=1' is not a valid url component`, with the query string
// cut from the URL it quotes, up to the quote that closes it: that URL may
// differ from the request's, such as when the request names its host.
function withoutQuery(message: string): string {
  const end = message.lastIndexOf("'");
  if (!message.startsWith("'") || end === 0) {
    return message;
  }
  const quoted = message.slice(1, end);
  return `'${quoted.split('?', 1)[0] ?? quoted}${message.slice(end)}`;
}

// When each request arrived, from Fastify's first hook, so that a duration
// includes reading the body.
const arrivals = new WeakMap<FastifyRequest, number>();

// Milliseconds since the request arrived, to a tenth.
function durationOf(request: FastifyRequest): number {
  const arrived = arrivals.get(request) ?? performance.now();
  return Math.round((performance.now() - arrived) * 10) / 10;
}

// When the request arrived, in milliseconds since the epoch, for its span.
function arrivedAt(request: FastifyRequest): number {
  return performance.timeOrigin + (arrivals.get(request) ?? performance.now());
}

// The port the request came in on, when it came on a socket.
function localPort(request: FastifyRequest): number | undefined {
  const port = (request.raw.socket as { localPort?: unknown } | undefined)?.localPort;
  return typeof port === 'number' ? port : undefined;
}

// Whether a request asks for server-sent events.
function acceptsEventStream(request: HttpRequest): boolean {
  return [request.headers.accept].flat().some((value) => value?.includes('text/event-stream') === true);
}

// The ids of what answered or failed, for an event, leaving out those that
// have none.
// What the debug points of a request expose of its execution (EXC-002): its
// values, without the service's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config'));
}

function idsOf(ids: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(ids).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

// What names a handler in its events: its id, if it has one, and the
// workflow or agent it calls, if any.
function idsOfHandler(handler: Handler): Record<string, string> {
  const call = handler.getCall();
  return idsOf({ handler: handler.getId(), ...(call === undefined ? {} : { [call.kind]: call.getWorkflowId() }) });
}

/** What the listener sends for a request it is given to handle (`inject`): its status, headers and body. */
export type HttpReply = {
  statusCode: number;
  headers: Record<string, string | string[]>;
  /** The body, parsed when it is JSON; null for none. */
  body: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The request a listener is given to handle, as Fastify's inject takes it:
// a body that is an object or a list is sent as JSON, unless the headers give
// another content type, and a text as text.
function injectedRequest(event: unknown): InjectOptions {
  if (!isRecord(event) || typeof event.method !== 'string' || typeof event.path !== 'string') {
    throw new Error('A request to handle needs a method and a path');
  }
  const headers = Object.fromEntries(
    Object.entries(isRecord(event.headers) ? event.headers : {}).map(([name, value]) => [
      name.toLowerCase(),
      Array.isArray(value) ? value.map(String) : String(value),
    ]),
  );
  const query = Object.fromEntries(
    Object.entries(isRecord(event.query) ? event.query : {}).map(([name, value]) => [
      name,
      Array.isArray(value) ? value.map(String) : String(value),
    ]),
  );
  const { body } = event;
  let payload: string | undefined;
  if (typeof body === 'string') {
    payload = body;
    headers['content-type'] ??= 'text/plain';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['content-type'] ??= 'application/json';
  }
  return {
    method: event.method.toUpperCase(),
    url: event.path,
    query,
    headers,
    ...(payload === undefined ? {} : { payload }),
  };
}

// A response's body, parsed when it is JSON. An empty body is null.
function replyBody(body: string, contentType: string | string[] | undefined): unknown {
  if (body === '') {
    return null;
  }
  const type = [contentType].flat()[0] ?? '';
  if (/[/+]json\b/i.test(type)) {
    try {
      return JSON.parse(body) as unknown;
    } catch {
      return body;
    }
  }
  return body;
}

/**
 * Receives HTTP requests and answers them with the handlers of the route each
 * matches. The script type `HttpListener`.
 *
 * Each request, whether it matches a route or not, is handled in an execution
 * of its own (LSN-007), which the runtime starts with the request, and
 * whose session the listener's session mapping gives (EXC-004). The listener
 * runs the route's handlers in order (LHTTP-012): each calls a workflow, an
 * agent or nothing, keeps the result as `workflow` or `agent`, keeps what its
 * `store` gives in `vars`, and answers with the first of its responders whose
 * condition holds. When none does, the next handler runs, with what the
 * handler stored, but not what it called; when no handler is left, the
 * request fails. What
 * happens to requests is reported as events (LOG-021); the system log gets
 * the listener starting and stopping, and the error behind a request that
 * fails unexpectedly.
 */
export class HttpListener implements IListener, IInjectable {
  private readonly description: string | undefined;
  private readonly sessionMapping: IResolver | undefined;
  private readonly traced: readonly string[];
  private routes: readonly Route[] = [];
  private overrides = new Map<number, IHttpResponder>();
  private server: FastifyInstance | null = null;
  // Whether the listener is stopping: each answer then ends its connection.
  private stopping = false;
  // The open connections, with how many requests each has in progress.
  private readonly connections = new Map<Socket, number>();
  private readonly name: string;
  private readonly builtInResponses: Readonly<Record<string, number>>;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly durations: IHistogram;
  private readonly active: IUpDownCounter;

  /**
   * @param context The execution context, in which a streaming call's run
   *   gets its progress channel. Undefined for a listener that cannot stream.
   * @param extension How a listener built on this one changes it.
   */
  constructor(
    private readonly id: string,
    private readonly config: HttpListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<HttpListenerEvent>,
    private readonly context: IExecutionContext | undefined,
    options: HttpListenerOptions = {},
    private readonly extension: HttpListenerExtension = {},
  ) {
    this.description = options.description;
    this.sessionMapping = options.session;
    this.traced = options.traced ?? [];
    this.name = extension.name ?? 'HTTP';
    this.builtInResponses = { ...BUILT_IN_RESPONSES, ...extension.builtInResponses };
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.durations = this.telemetry.histogram('http.server.request.duration', {
      description: 'Duration of HTTP server requests',
      duration: true,
    });
    this.active = this.telemetry.upDownCounter('http.server.active_requests', {
      description: 'Number of active HTTP server requests',
      unit: '{request}',
    });
  }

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
   * `BUILT_IN_RESPONSES`, or of the options' `builtInResponses`, replace the
   * response the listener sends itself (LHTTP-015). The others answer only
   * where a handler refers to them.
   */
  setResponders(responders: readonly IHttpResponder[] | undefined): void {
    this.overrides = new Map(
      (responders ?? []).flatMap((responder) => {
        const id = responder.getId();
        const status =
          id === undefined || !Object.hasOwn(this.builtInResponses, id) ? undefined : this.builtInResponses[id];
        return status === undefined ? [] : [[status, responder] as const];
      }),
    );
  }

  async start(context: ListenerContext): Promise<void> {
    if (this.server !== null) {
      throw new Error(`The ${this.name} listener '${this.id}' is already started`);
    }
    const server = this.createServer(context);
    // While the listener stops, each answer ends its connection, so that the
    // client's next request opens another, which reaches a running
    // instance, and the drain ends with the last answer (LHTTP-009).
    server.addHook('onSend', (_request, reply, payload, done) => {
      if (this.stopping) {
        void reply.header('connection', 'close');
      }
      done(null, payload);
    });
    server.server.on('connection', (socket: Socket) => {
      this.connections.set(socket, 0);
      socket.on('close', () => this.connections.delete(socket));
    });
    server.server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      this.count(request.socket, 1);
      response.on('close', () => {
        this.count(request.socket, -1);
      });
    });
    // Node.js closes a kept-alive connection once it is idle, but not one
    // that hasn't carried a request yet, such as the spare connection a
    // browser opens, which would hold the stop until the drain timeout.
    // Fastify stops listening right after this hook, so that no other
    // connection arrives meanwhile.
    server.addHook('preClose', (done) => {
      for (const [socket, requests] of this.connections) {
        if (requests === 0) {
          socket.destroy();
        }
      }
      done();
    });
    this.stopping = false;

    // Listen. If the port cannot be opened, nothing is left running.
    const host = this.config.host ?? DEFAULT_HOST;
    try {
      await server.listen({ port: this.config.port, host });
    } catch (error) {
      await server.close();
      throw new Error(
        `The ${this.name} listener '${this.id}' cannot listen on ${host}:${this.config.port}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    this.server = server;
    const address = server.server.address();
    this.logger.info(`The ${this.name} listener started`, {
      listener: this.id,
      host,
      port: typeof address === 'object' && address !== null ? address.port : this.config.port,
    });
  }

  /**
   * Handles one request without listening (`IInjectable`), such as one a
   * test describes: it goes through the same server, its routes, parsing and
   * limits, as a request on a socket, and the response is what the listener
   * would have sent, with its body parsed when it is JSON.
   *
   * @param event The request: its `method` and `path`, and its `query`,
   *   `headers` and `body`, if any. An object or a list as the body is sent
   *   as JSON, unless the headers give another content type.
   * @throws Error if the event is not a request.
   */
  async inject(context: ListenerContext, event: unknown): Promise<HttpReply> {
    const request = injectedRequest(event);
    const server = this.createServer(context);
    try {
      const response = await server.inject(request);
      const headers = Object.fromEntries(
        Object.entries(response.headers).flatMap(([name, value]) =>
          value === undefined ? [] : [[name, Array.isArray(value) ? value.map(String) : String(value)]],
        ),
      );
      return { statusCode: response.statusCode, headers, body: replyBody(response.body, headers['content-type']) };
    } finally {
      await server.close();
    }
  }

  // The server the listener answers requests with: Fastify, with a route for
  // each of its routes. Each request that matches one is handled in an
  // execution of its own, and `outcome` gives its response and how it ended.
  private createServer(context: ListenerContext): FastifyInstance {
    const { workflowResolver, execute } = context;
    const server = Fastify({
      logger: false,
      // A URL that Fastify can't route, such as one with a bad percent escape
      // like `/a/%zz`, gets the listener's own answer too, as the error
      // handler gives it. Fastify calls this before any hook, so the request
      // arrives here. Its error names the URL, without the query string,
      // which can hold secrets.
      frameworkErrors: (error, request, reply) => {
        arrivals.set(request, performance.now());
        error.message = withoutQuery(error.message);
        this.rejected(execute, error, request, reply).catch((failure: unknown) => {
          this.failedUnexpectedly(undefined, { method: request.method, path: pathOf(request) }, failure);
          if (!reply.sent) {
            send(this.closingWhileStopping(reply), statusResponse(500));
          }
        });
      },
    });
    server.addHook('onRequest', (request, _reply, done) => {
      arrivals.set(request, performance.now());
      done();
    });
    if (this.extension.anyMediaType === true) {
      // JSON is read for every media type that says it is JSON, as for
      // application/json, and a body of any other type is kept as it came,
      // for the routes' checks to answer.
      server.addContentTypeParser(
        /^[^/]+\/[^;]+\+json\s*(;|$)/i,
        { parseAs: 'string' },
        server.getDefaultJsonParser('error', 'error'),
      );
      server.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
        done(null, body);
      });
    }
    for (const route of this.routes) {
      server.route({
        method: route.getMethod(),
        url: route.getPattern(),
        handler: (request, reply) => {
          const httpRequest = toHttpRequest(request);
          const fields = route.getFields();
          return this.inExecution(execute, request, httpRequest, route, fields, async (execution, span) => {
            const { method, path } = httpRequest;
            this.events.emit('request.received', { ...fields, method, path });
            // A client that goes away before the response has ended aborts
            // the request: nothing can be sent to it any more (LHTTP-021).
            const gone = new AbortController();
            reply.raw.on('close', () => {
              if (!reply.raw.writableFinished) {
                gone.abort();
              }
            });
            // A request that asks for server-sent events may be answered with
            // a stream, once a streaming call's run starts.
            const stream =
              acceptsEventStream(httpRequest) && this.context !== undefined
                ? new EventStream(reply, this.config.keepAlive ?? DEFAULT_KEEP_ALIVE, () => this.stopping)
                : undefined;
            const answered = await this.outcome(route, execution, workflowResolver, stream, gone.signal);
            // A response sent as a stream has started, so only one that
            // hasn't is checked, and only while its client is there.
            const streamed = stream?.isOpen() === true;
            const outcome = streamed || gone.signal.aborted ? answered : await this.checked(route, answered, execution);
            // The reply is at the responder that gave it, or at the route for
            // a response of the listener's own (DBG-011).
            if (this.debug.enabled && !gone.signal.aborted) {
              await this.debug.point({
                name: 'reply',
                source: outcome.source ?? route.getSource(),
                values: { ...executionValues(execution), response: outcome.response },
              });
            }
            // The client may have gone while the response was checked, or
            // while the reply's point was paused (LHTTP-021).
            if (gone.signal.aborted) {
              const { handler, workflow, agent } = answered.data;
              // A stream had started, with a 200, when its client went away;
              // any other response is not sent.
              if (span.isRecording()) {
                span.setAttributes({ 'tessere.outcome': 'cancelled' });
              }
              this.answered(span, request, route, streamed ? 200 : undefined, answered.data);
              this.events.emit('request.cancelled', {
                ...fields,
                ...idsOf({ handler, workflow, agent } as Record<string, string | undefined>),
                method,
                path,
                duration: durationOf(request),
              });
              if (!streamed) {
                reply.hijack();
              }
              return undefined;
            }
            this.answered(span, request, route, outcome.response.statusCode, outcome.data);
            this.events.emit(outcome.event, {
              ...fields,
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
      this.inExecution(execute, request, toHttpRequest(request), undefined, {}, async (execution, span) => {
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
        this.answered(span, request, undefined, response.statusCode, outcome.data);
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
    server.setErrorHandler((error, request, reply) => this.rejected(execute, error, request, reply));
    return server;
  }

  // Answers a request that Fastify rejects before any route handles it, in an
  // execution of its own: one whose body can't be read, or whose URL it can't
  // route, such as `/a/%zz`, which keeps the 4xx status Fastify gives it, or
  // anything else, which is unexpected.
  private rejected(
    execute: ExecutionStarter,
    error: unknown,
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> {
    return this.inExecution(execute, request, toHttpRequest(request), undefined, {}, async (execution, span) => {
      const status = (error as { statusCode?: unknown }).statusCode;
      const statusCode = typeof status === 'number' && status >= 400 && status < 500 ? status : 500;
      const fields = { method: request.method, path: pathOf(request) };
      let outcome: Outcome;
      if (statusCode === 500) {
        this.failedUnexpectedly(undefined, fields, error);
        outcome = await this.builtIn(500, execution, 'request.failed', { reason: 'internal' });
      } else if (isMalformedBody(error, statusCode) && this.extension.malformedBodyMessage !== undefined) {
        // A body that can't be read gets the listener's own answer, which
        // no responder replaces.
        outcome = {
          event: 'request.malformed',
          data: { error: messageOf(error) },
          response: statusResponse(400, undefined, this.extension.malformedBodyMessage),
        };
      } else {
        outcome = await this.builtIn(statusCode, execution, 'request.malformed', { error: messageOf(error) });
      }
      this.answered(span, request, undefined, outcome.response.statusCode, outcome.data);
      this.events.emit(outcome.event, {
        ...outcome.data,
        ...fields,
        statusCode: outcome.response.statusCode,
        duration: durationOf(request),
      });
      return send(this.closingWhileStopping(reply), outcome.response);
    });
  }

  // The reply, which ends its connection while the listener stops
  // (LHTTP-009), as the `onSend` hook of `start` has every other reply do:
  // Fastify runs no hooks for a reply to a URL it can't route.
  private closingWhileStopping(reply: FastifyReply): FastifyReply {
    return this.stopping ? reply.header('connection', 'close') : reply;
  }

  // Counts a request that starts, or ends, on its connection.
  private count(socket: Socket, change: 1 | -1): void {
    const requests = this.connections.get(socket);
    if (requests !== undefined) {
      this.connections.set(socket, requests + change);
    }
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) {
      return;
    }
    this.server = null;
    this.stopping = true;
    const drainTimeout = this.config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    // Closing stops new requests and waits for those in flight (LSN-002),
    // whose answers end their connections.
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
    this.logger.info(`The ${this.name} listener stopped`, { listener: this.id });
  }

  // Handles a request in an execution of its own (LSN-007), which the
  // runtime starts with the request, and whose session it gives from the
  // session mapping (EXC-004). A mapping that fails does not fail the request:
  // the runtime says what went wrong, and the listener reports it first, in
  // that execution. `fields` names the route, for a request that matches one.
  //
  // The request has a server span (OBS-003), from when it arrived until it
  // is answered, a stream included, which continues the trace its caller
  // sent, if any. It is named for its route, `GET /orders/{id}`, or for its
  // method alone when it matches none. Everything the execution does runs in
  // it, its events included.
  private inExecution<T>(
    execute: ExecutionStarter,
    raw: FastifyRequest,
    request: HttpRequest,
    route: Route | undefined,
    fields: Readonly<Record<string, string>>,
    fn: (execution: Execution, span: ISpan) => Promise<T>,
  ): Promise<T> {
    const values = this.extension.errorsInScope === true ? { request, errors: undefined } : { request };
    return execute({ values, session: this.sessionMapping }, (execution) => {
      // While telemetry is off, nothing is built for it (OBS-006).
      if (!this.telemetry.enabled) {
        return this.inSpan(execution, request, route, fields, NOOP_SPAN, fn);
      }
      const { method, path } = request;
      const span = this.telemetry.startSpan(route === undefined ? method : `${method} ${route.getPath()}`, {
        kind: 'server',
        parent: this.telemetry.extract(request.headers),
        startTime: arrivedAt(raw),
        attributes: {
          'http.request.method': method,
          'http.route': route?.getPath(),
          'url.path': path,
          'url.scheme': 'http',
          'server.port': localPort(raw),
          ...sessionAttributes(execution.session, this.traced),
          'tessere.route.id': fields.route,
          'tessere.operation.id': fields.operation,
        },
      });
      const counted = { 'http.request.method': method, 'url.scheme': 'http' };
      this.active.add(1, counted);
      return span.run(async () => {
        try {
          return await this.inSpan(execution, request, route, fields, span, fn);
        } catch (error) {
          span.fail(error);
          throw error;
        } finally {
          span.end();
          this.active.add(-1, counted);
        }
      });
    });
  }

  // What a request's execution runs, in its span: the session's error, if
  // its session could not be mapped, and then `fn`. A request that a route
  // takes runs in a debug frame of its own, at the route, on a thread named
  // after the request (DBG-011).
  private async inSpan<T>(
    execution: Execution,
    request: HttpRequest,
    route: Route | undefined,
    fields: Readonly<Record<string, string>>,
    span: ISpan,
    fn: (execution: Execution, span: ISpan) => Promise<T>,
  ): Promise<T> {
    const { sessionError } = execution;
    if (sessionError !== undefined) {
      this.events.emit('session.unmapped', {
        ...fields,
        method: request.method,
        path: request.path,
        error: sessionError,
      });
    }
    if (route === undefined) {
      return await fn(execution, span);
    }
    const source = route.getSource();
    const frame = { name: debugName('Route', route.getId()), thread: `${request.method} ${request.path}`, source };
    return this.debug.frame(frame, () => fn(execution, span));
  }

  // Reports a failure of one of the script's expressions to the debugger, at
  // the definition that holds it, before the listener answers because of it
  // (DBG-011).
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

  // What a request's span and the duration of requests say once it is
  // answered: its status, none for a response that wasn't sent, and the
  // handler that answered, if it has an id. A 5xx fails the span; a 4xx is
  // the client's, so it doesn't (OBS-003).
  private answered(
    span: ISpan,
    request: FastifyRequest,
    route: Route | undefined,
    statusCode: number | undefined,
    data: Readonly<Record<string, unknown>>,
  ): void {
    if (!this.telemetry.enabled) {
      return;
    }
    const failed = statusCode !== undefined && statusCode >= 500;
    span.setAttributes({
      'http.response.status_code': statusCode,
      'tessere.handler.id': typeof data.handler === 'string' ? data.handler : undefined,
    });
    if (failed) {
      span.fail(String(statusCode));
    }
    this.durations.record(durationOf(request), {
      'http.request.method': request.method,
      'http.route': route?.getPath(),
      'http.response.status_code': statusCode,
      'url.scheme': 'http',
      'error.type': failed ? String(statusCode) : undefined,
      'tessere.component.id': this.id,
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
    gone: AbortSignal,
  ): Promise<Outcome> {
    try {
      return await this.handle(route, execution, workflowResolver, stream, gone);
    } catch (error) {
      const request = execution.values().request as HttpRequest;
      this.failedUnexpectedly(route.getId(), { method: request.method, path: request.path }, error);
      return this.builtIn(500, execution, 'request.failed', { reason: 'internal' });
    }
  }

  // Runs the route's handlers in order, until one answers (LHTTP-012), once
  // its check, if it has one, accepts the request. A request that no handler
  // answers ends with a 500. Once the client has gone, no further handler
  // starts (LHTTP-021): the request ends as the last one that ran left it,
  // and its outcome is neither sent nor reported.
  private async handle(
    route: Route,
    execution: Execution,
    workflowResolver: WorkflowResolver,
    stream: EventStream | undefined,
    gone: AbortSignal,
  ): Promise<Outcome> {
    const refused = await this.checkRequest(route, execution);
    if (refused !== undefined) {
      return refused;
    }
    // The route's point, which exposes the request as its handlers read it,
    // after the check (DBG-011). A request the check refuses has none: its
    // reply exposes it, as it came, with the check's errors.
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'event',
        source: route.getSource(),
        values: { request: execution.values().request },
      });
    }
    let ran: Record<string, string> = {};
    for (const handler of route.getHandlers()) {
      if (gone.aborted) {
        return { event: 'request.failed', data: ran, response: statusResponse(500) };
      }
      ran = idsOfHandler(handler);
      const outcome = await this.runHandler(route, handler, execution, workflowResolver, stream, gone);
      if (outcome !== undefined) {
        return outcome;
      }
    }
    return this.builtIn(500, execution, 'request.failed', { reason: 'responder' });
  }

  // The route's check of the request, before its handlers: undefined when it
  // goes on, with the request the check gives as `request`. A request the
  // check refuses is answered with the response for its status, with the
  // check's errors as `errors`, and one for a route that nothing implements
  // with 501.
  private async checkRequest(route: Route, execution: Execution): Promise<Outcome | undefined> {
    const check = route.getCheck();
    if (check === undefined) {
      return undefined;
    }
    const result = await check.checkRequest(execution.values().request as HttpRequest);
    switch (result.kind) {
      case 'accepted':
        execution.set('request', result.request);
        return undefined;
      case 'unimplemented':
        return this.builtIn(501, execution, 'request.unmatched', {});
      case 'rejected':
        execution.set('errors', result.errors);
        return this.builtIn(
          result.statusCode,
          execution,
          'request.rejected',
          { reason: 'validation', problems: problemsOf(result.errors) },
          result.errors,
        );
    }
  }

  // The route's check of the response the request ended with, if it has one
  // and the response came from a responder: a response it refuses isn't
  // sent, and the request is answered with a 500 instead, which isn't
  // checked again, and ends as response.invalid, an outcome of its own, so
  // that the log says why. A check that fails itself is unexpected.
  private async checked(route: Route, outcome: Outcome, execution: Execution): Promise<Outcome> {
    const check = route.getCheck();
    if (check?.checkResponse === undefined || outcome.origin === undefined) {
      return outcome;
    }
    let result: ResponseCheckResult;
    try {
      result = await check.checkResponse(outcome.response, outcome.origin);
    } catch (error) {
      const request = execution.values().request as HttpRequest;
      this.failedUnexpectedly(route.getId(), { method: request.method, path: request.path }, error);
      return this.builtIn(500, execution, 'request.failed', { reason: 'internal' });
    }
    if (result.kind === 'accepted') {
      return outcome;
    }
    const { handler, workflow, agent, responder } = outcome.data as Record<string, string | undefined>;
    const invalid = await this.builtIn(500, execution, 'response.invalid', {
      ...idsOf({ handler, workflow, agent }),
      status: outcome.response.statusCode,
      problems: problemsOf(result.errors),
    });
    // The responder it names is the one whose response doesn't match, not
    // one that replaces the 500.
    return invalid.event === 'response.invalid'
      ? { ...invalid, data: { ...invalid.data, ...idsOf({ responder }) } }
      : invalid;
  }

  // Runs one handler: checks the request with its validators, the first of
  // which that the request doesn't pass answers (see `validate`), calls its
  // workflow or agent, if it has one (see `runCall`), keeps what its store
  // gives in `vars`, and answers with its first responder whose condition
  // holds. When none does, it gives undefined, for the next handler, which
  // doesn't see what this one called, only what it stored. A store that
  // fails ends the request with a 500, without trying the responders, which
  // only ever see what succeeded.
  private async runHandler(
    route: Route,
    handler: Handler,
    execution: Execution,
    workflowResolver: WorkflowResolver,
    stream: EventStream | undefined,
    gone: AbortSignal,
  ): Promise<Outcome | undefined> {
    for (const validator of handler.getValidators()) {
      const refused = await this.validate(handler, validator, execution);
      if (refused !== undefined) {
        return refused;
      }
    }

    const call = handler.getCall();
    const ids = idsOfHandler(handler);
    if (call !== undefined) {
      const failed = await this.runCall(route, call, ids, execution, workflowResolver, stream, gone);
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
      await this.failed(handler.getSource(), execution, error);
      return this.builtIn(500, execution, 'request.failed', {
        ...ids,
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
          return {
            event: 'request.completed',
            data: answered,
            response: await responder.respond(values),
            origin: 'responder',
            source: responder.getSource?.(),
          };
        }
      } catch (error) {
        await this.failed(responder.getSource?.(), execution, error);
        return this.builtIn(500, execution, 'request.failed', {
          ...answered,
          reason: 'responder',
          error: messageOf(error),
        });
      }
    }
    // What it called is for its own store and responders: the next handler
    // reads what it stored in `vars`.
    if (call !== undefined) {
      execution.set(call.kind, undefined);
    }
    return undefined;
  }

  // Checks the request with one validator of a handler: undefined when it
  // passes, with the request as the validator leaves it as `request`, its
  // values converted. A request that doesn't pass is answered by the
  // validator's responder, with 400 unless it sets a status, which reads what
  // the validator's parts found wrong as `errors`. A condition that can't be
  // evaluated, and a responder that fails, are the script's errors: the
  // request fails with a 500.
  private async validate(handler: Handler, validator: Validator, execution: Execution): Promise<Outcome | undefined> {
    const ids = idsOf({ handler: handler.getId(), validator: validator.getId() });
    let result: ValidatorResult;
    try {
      result = await validator.check(execution.values());
    } catch (error) {
      await this.failed(validator.getSource(), execution, error);
      return this.builtIn(500, execution, 'request.failed', { ...ids, reason: 'validator', error: messageOf(error) });
    }
    if (result.passed) {
      if (result.request !== execution.values().request) {
        execution.set('request', result.request);
      }
      return undefined;
    }

    const responder = validator.getResponder();
    const answered = { ...ids, ...idsOf({ responder: responder.getId() }) };
    try {
      return {
        event: 'request.rejected',
        data: { ...answered, reason: 'validation', problems: problemsOf(result.errors ?? []) },
        response: await responder.respond({ ...execution.values(), errors: result.errors }, 400),
        origin: 'responder',
        source: responder.getSource?.(),
      };
    } catch (error) {
      await this.failed(responder.getSource?.(), execution, error, { errors: result.errors });
      return this.builtIn(500, execution, 'request.failed', {
        ...answered,
        reason: 'responder',
        error: messageOf(error),
      });
    }
  }

  // Runs a handler's call: maps its parameters, calls its workflow or agent
  // and keeps the result as `workflow` or `agent`; undefined when it
  // succeeds. Parameters that cannot be mapped, or that the workflow or agent
  // rejects, are a mistake in the script, not in the request: they end the
  // request with a 500, as a workflow or agent that fails does (LSN-009). An
  // agent is a workflow to the runtime, so the workflow resolver starts both.
  // A call that streams runs with a progress channel, which sends the client
  // what its Stream block lets through. Once the client has gone, as while
  // the call's point was paused, nothing is called (LHTTP-021).
  private async runCall(
    route: Route,
    call: WorkflowCall,
    ids: Record<string, string>,
    execution: Execution,
    workflowResolver: WorkflowResolver,
    stream: EventStream | undefined,
    gone: AbortSignal,
  ): Promise<Outcome | undefined> {
    const workflow = call.getWorkflowId();
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(execution.values());
    } catch (error) {
      await this.failed(call.getSource(), execution, error);
      return this.builtIn(500, execution, 'request.failed', {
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
    if (gone.aborted) {
      return { event: 'request.failed', data: ids, response: statusResponse(500) };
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
              this.events.emit('stream.event.failed', { ...route.getFields(), form, event, error: messageOf(error) });
            },
          );
    const run = (): Promise<WorkflowResult> => workflowResolver(workflow, params as WorkflowRequest);

    // The workflow reports its own failure, with the error (WF-041). One that
    // rejects its parameters hasn't started, and reports nothing, so the
    // request's outcome says what is wrong with them, and the call's failure
    // point the parameters, a mistake in the script (LSN-009).
    let result: WorkflowResult;
    try {
      result = await (channel === undefined || context === undefined
        ? run()
        : context.withValue(PROGRESS, channel, run));
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        await this.failed(call.getSource(), execution, error, { params });
        return await this.builtIn(500, execution, 'request.failed', {
          ...ids,
          reason: 'parameters',
          problems: error.problems,
        });
      }
      return await this.builtIn(500, execution, 'request.failed', { ...ids, reason: call.kind });
    } finally {
      // What the run reported goes out before what follows it.
      await channel?.drained();
    }
    execution.set(call.kind, result);
    return undefined;
  }

  // A response the listener sends itself, with its outcome: the listener-level
  // responder that replaces it, if there is one and its condition holds, else
  // one that names only the status (LHTTP-006, LHTTP-015), with the errors of
  // a route's check where the options say so. A replacement that fails is the
  // script's error: the request fails with the plain 500.
  private async builtIn(
    statusCode: number,
    execution: Execution,
    event: Outcome['event'],
    data: Record<string, unknown>,
    errors?: readonly CheckError[],
  ): Promise<Outcome> {
    const plain = statusResponse(statusCode, this.extension.errorsInBody === true ? errors : undefined);
    const override = this.overrides.get(statusCode);
    if (override === undefined) {
      return { event, data, response: plain };
    }
    const values = execution.values();
    const responder = override.getId();
    try {
      if (!(await override.matches(values))) {
        return { event, data, response: plain };
      }
      return {
        event,
        data: { ...data, responder },
        response: await override.respond(values, statusCode),
        origin: 'replacement',
        source: override.getSource?.(),
      };
    } catch (error) {
      await this.failed(override.getSource?.(), execution, error);
      // The request fails for this responder now: of the response it was
      // replacing, only what was running is kept, not its `problems`,
      // `status` or `allow`.
      const { handler, validator, workflow, agent } = data as Record<string, string | undefined>;
      return {
        event: 'request.failed',
        data: {
          ...idsOf({ handler, validator, workflow, agent }),
          reason: 'responder',
          responder,
          error: messageOf(error),
        },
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
