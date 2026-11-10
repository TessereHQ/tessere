import { STATUS_CODES } from 'node:http';
import type {
  Config,
  ExpressionContext,
  IListener,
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
  /** Seconds to let in-flight requests finish on stop. Undefined for 10. */
  drainTimeout?: number | undefined;
};

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_DRAIN_TIMEOUT = 10;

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
  return reply
    .code(response.statusCode)
    .headers(response.headers)
    .send(response.body);
}

function toHttpRequest(request: FastifyRequest): HttpRequest {
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter(
      (entry): entry is [string, string | string[]] => entry[1] !== undefined,
    ),
  );
  return {
    method: request.method,
    path: request.url.split('?', 1)[0] ?? request.url,
    params: { ...(request.params as Record<string, string>) },
    query: { ...(request.query as Record<string, string | string[]>) },
    headers,
    body: request.body ?? null,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Receives HTTP requests and routes them to workflows. The script type
 * `HttpListener`.
 */
export class HttpListener implements IListener {
  private routes: readonly Route[] = [];
  private server: FastifyInstance | null = null;

  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: HttpListenerConfig,
    private readonly logger: ILogger,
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

  async start(
    workflowResolver: WorkflowResolver,
    config: Config,
  ): Promise<void> {
    if (this.server !== null) {
      throw new Error(`The HTTP listener '${this.id}' is already started`);
    }
    // Register each route with Fastify. A request that matches one is handled
    // by `handle`, with what it needs to run the route's workflow.
    const server = Fastify({ logger: false });
    for (const route of this.routes) {
      server.route({
        method: route.getMethod(),
        url: route.getPattern(),
        handler: (request, reply) =>
          this.handle(route, toHttpRequest(request), reply, {
            workflowResolver,
            config,
          }),
      });
    }

    // The default responses, which name only the status (RSP-002): 404 for a
    // request no route matches, and a 4xx or 500 for a request Fastify
    // rejects or that fails unexpectedly.
    server.setNotFoundHandler((request, reply) => {
      this.logger.info('No route matches the request', {
        listener: this.id,
        method: request.method,
        path: request.url.split('?', 1)[0],
      });
      return send(reply, statusResponse(404));
    });
    server.setErrorHandler((error, request, reply) => {
      const status = (error as { statusCode?: unknown }).statusCode;
      // Errors Fastify raises for a bad request, such as a body that is not
      // valid JSON, carry a 4xx status. Anything else is unexpected.
      const statusCode =
        typeof status === 'number' && status >= 400 && status < 500
          ? status
          : 500;
      const event = {
        listener: this.id,
        method: request.method,
        path: request.url.split('?', 1)[0],
        error: messageOf(error),
      };
      if (statusCode === 500) {
        this.logger.error('The request failed', event);
      } else {
        this.logger.info('The request is not valid', event);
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
      port:
        typeof address === 'object' && address !== null
          ? address.port
          : this.config.port,
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    this.server = null;
    const seconds = this.config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    // Closing stops new requests and waits for those in flight (LSN-002).
    const timer = setTimeout(() => {
      this.logger.warn(
        'Closing requests still in flight after the drain timeout',
        {
          listener: this.id,
          drainTimeout: seconds,
        },
      );
      server.server.closeAllConnections();
    }, seconds * 1000);
    try {
      await server.close();
    } finally {
      clearTimeout(timer);
    }
    this.logger.info('The HTTP listener stopped', { listener: this.id });
  }

  // Handles a request that matched a route: validate it, map it to the
  // workflow's parameters, run the workflow, and turn its result into a
  // response with the first responder that matches.
  private async handle(
    route: Route,
    request: HttpRequest,
    reply: FastifyReply,
    run: { workflowResolver: WorkflowResolver; config: Config },
  ): Promise<FastifyReply> {
    const { config } = run;
    const event = { listener: this.id, route: route.getId() };

    // Validate the request. Any validator can reject it.
    for (const validator of route.getValidators()) {
      if (!(await validator.validate(request.body))) {
        this.logger.info('A validator rejected the request', event);
        return send(reply, statusResponse(400));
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
      this.logger.info('The request cannot be mapped to workflow parameters', {
        ...event,
        error: messageOf(error),
      });
      return send(reply, statusResponse(400));
    }

    // Run the workflow through the resolver the framework gave at start, so
    // the listener needs no reference to the project.
    const workflow = handler.getWorkflowId();
    let result: WorkflowResult;
    try {
      result = await run.workflowResolver(workflow, params);
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        // LSN-009: the parameters the request produced are not valid.
        this.logger.info('The request produced invalid workflow parameters', {
          ...event,
          workflow,
          problems: error.problems,
        });
        return send(reply, statusResponse(400));
      }
      this.logger.error('The workflow failed', {
        ...event,
        workflow,
        error: messageOf(error),
      });
      return send(reply, statusResponse(500));
    }

    // Respond with the first responder whose `condition` holds, with `config`,
    // `request` and `result` in scope.
    const context: ExpressionContext = { config, request, result };
    for (const responder of route.getResponders()) {
      if (await responder.matches(context)) {
        return send(reply, await responder.respond(context));
      }
    }
    this.logger.warn('No responder matches the workflow result', event);
    return send(reply, statusResponse(500));
  }
}
