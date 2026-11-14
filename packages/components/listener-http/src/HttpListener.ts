import { randomUUID } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import type {
  Config,
  ExpressionContext,
  IEventEmitter,
  IListener,
  ILogContextStore,
  ILogger,
  WorkflowRequest,
  WorkflowResolver,
  WorkflowResult,
} from '@tessere/core';
import { WorkflowParamsError } from '@tessere/core';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { HttpRequest, HttpResponse } from './Http';
import type { Route } from './Route';

export type HttpListenerConfig = Config & {
  port: number;
  /** Undefined for `0.0.0.0`. */
  host?: string | undefined;
  /** Milliseconds to let in-flight requests finish on stop. Undefined for 10000. */
  drainTimeout?: number | undefined;
};

/**
 * The events an HTTP listener emits. Each request ends in exactly one of
 * the five outcomes, after `request.received` for one that matches a route.
 */
export type HttpListenerEvent =
  | 'request.received'
  | 'request.completed'
  | 'request.unmatched'
  | 'request.malformed'
  | 'request.rejected'
  | 'request.failed';

// How a request that matched a route ended, and what its event adds to the
// fields every outcome has.
type Outcome = {
  event: Exclude<HttpListenerEvent, 'request.received' | 'request.unmatched' | 'request.malformed'>;
  data: Record<string, unknown>;
  response: HttpResponse;
};

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_DRAIN_TIMEOUT = 10_000;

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
    params: { ...(request.params as Record<string, string>) },
    query: { ...(request.query as Record<string, string | string[]>) },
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

/**
 * Receives HTTP requests and routes them to workflows. The script type
 * `HttpListener`.
 *
 * Each request that matches a route runs inside a log context with a new
 * execution id (LSN-007). What happens to requests is reported as events
 * (LOG-021); the system log gets the listener starting and stopping, and the
 * error behind a request that fails unexpectedly.
 */
export class HttpListener implements IListener {
  private routes: readonly Route[] = [];
  private server: FastifyInstance | null = null;

  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: HttpListenerConfig,
    private readonly logger: ILogger,
    private readonly contextStore: ILogContextStore,
    private readonly events: IEventEmitter<HttpListenerEvent>,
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
  setRoutes(routes: readonly Route[]): void {
    this.routes = routes;
  }

  getRoutes(): readonly Route[] {
    return this.routes;
  }

  async start(workflowResolver: WorkflowResolver, config: Config): Promise<void> {
    if (this.server !== null) {
      throw new Error(`The HTTP listener '${this.id}' is already started`);
    }
    // Register each route with Fastify. Each request that matches one runs in
    // its own log context, and `handle` gives its response and how it ended.
    const server = Fastify({ logger: false });
    server.addHook('onRequest', (request, _reply, done) => {
      arrivals.set(request, performance.now());
      done();
    });
    for (const route of this.routes) {
      server.route({
        method: route.getMethod(),
        url: route.getPattern(),
        handler: (request, reply) =>
          this.contextStore.run({ sessionId: randomUUID() }, async () => {
            const { method } = request;
            const path = pathOf(request);
            this.events.emit('request.received', { route: route.getId(), method, path });
            const outcome = await this.outcome(route, request, { workflowResolver, config });
            const { statusCode } = outcome.response;
            this.events.emit(outcome.event, {
              route: route.getId(),
              ...outcome.data,
              method,
              path,
              statusCode,
              duration: durationOf(request),
            });
            return send(reply, outcome.response);
          }),
      });
    }

    // The default responses, which name only the status (RSP-002): 404 for a
    // request no route matches, and a 4xx or 500 for a request Fastify
    // rejects before any route handles it.
    server.setNotFoundHandler((request, reply) => {
      this.events.emit('request.unmatched', {
        method: request.method,
        path: pathOf(request),
        statusCode: 404,
        duration: durationOf(request),
      });
      return send(reply, statusResponse(404));
    });

    server.setErrorHandler((error, request, reply) => {
      const status = (error as { statusCode?: unknown }).statusCode;
      // Errors Fastify raises for a bad request, such as a body that is not
      // valid JSON, carry a 4xx status. Anything else is unexpected.
      const statusCode = typeof status === 'number' && status >= 400 && status < 500 ? status : 500;
      const fields = { method: request.method, path: pathOf(request), statusCode };
      if (statusCode === 500) {
        this.failedUnexpectedly(undefined, fields, error);
        this.events.emit('request.failed', { reason: 'internal', ...fields, duration: durationOf(request) });
      } else {
        this.events.emit('request.malformed', { ...fields, duration: durationOf(request), error: messageOf(error) });
      }
      return send(reply, statusResponse(statusCode));
    });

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

  // How a request that matched a route ends. Anything that fails
  // unexpectedly, such as a validator that throws, is a fault the script did
  // not cause: the error goes to the system log, and the event says only that
  // the request failed (LOG-021).
  private async outcome(
    route: Route,
    request: FastifyRequest,
    run: { workflowResolver: WorkflowResolver; config: Config },
  ): Promise<Outcome> {
    try {
      return await this.handle(route, toHttpRequest(request), run);
    } catch (error) {
      this.failedUnexpectedly(route.getId(), { method: request.method, path: pathOf(request) }, error);
      return { event: 'request.failed', data: { reason: 'internal' }, response: statusResponse(500) };
    }
  }

  // The response to a request that matched a route, and how it ended:
  // validate the request, map it to the workflow's parameters, run the
  // workflow, and turn its result into a response with the first responder
  // that matches.
  private async handle(
    route: Route,
    request: HttpRequest,
    run: { workflowResolver: WorkflowResolver; config: Config },
  ): Promise<Outcome> {
    const { config } = run;
    const rejected = (reason: string, problems: readonly string[]): Outcome => ({
      event: 'request.rejected',
      data: { reason, problems },
      response: statusResponse(400),
    });

    // Validate the request. Any validator can reject it.
    for (const validator of route.getValidators()) {
      if (!(await validator.validate(request.body))) {
        return rejected('validator', []);
      }
    }

    // Map the request to the workflow's parameters: the handler's `params`
    // expression, evaluated with `config` and `request` in scope.
    const handler = route.getHandler();
    let params: WorkflowRequest;
    try {
      params = await handler.getParams({ config, request });
    } catch (error) {
      // LSN-009: the workflow does not start.
      return rejected('mapping', [messageOf(error)]);
    }

    // Run the workflow through the resolver the framework gave at start, so
    // the listener needs no reference to the project. The workflow reports
    // its own failure, with the error (WF-041).
    const workflow = handler.getWorkflowId();
    let result: WorkflowResult;
    try {
      result = await run.workflowResolver(workflow, params);
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        // LSN-009: the parameters the request produced are not valid.
        return rejected('parameters', error.problems);
      }
      return {
        event: 'request.failed',
        data: { reason: 'workflow', workflow },
        response: statusResponse(500),
      };
    }

    // Respond with the first responder whose `condition` holds, with `config`,
    // `request` and `result` in scope. A responder whose expressions fail is
    // the script's error, so it is an outcome like the others.
    const context: ExpressionContext = { config, request, result };
    for (const responder of route.getResponders()) {
      try {
        if (await responder.matches(context)) {
          const response = await responder.respond(context);
          return { event: 'request.completed', data: { responder: responder.getId() }, response };
        }
      } catch (error) {
        return {
          event: 'request.failed',
          data: { reason: 'responder', responder: responder.getId(), error: messageOf(error) },
          response: statusResponse(500),
        };
      }
    }
    return { event: 'request.failed', data: { reason: 'responder' }, response: statusResponse(500) };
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
