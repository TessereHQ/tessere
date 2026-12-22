import type {
  Config,
  IEventEmitter,
  IExecutionContext,
  IInjectable,
  IListener,
  ILogger,
  ListenerContext,
} from '@tessere/core';
import { BUILT_IN_RESPONSES, HttpListener, Route } from '@tessere/listener-http';
import type {
  Handler,
  HttpListenerConfig,
  HttpListenerEvent,
  HttpListenerOptions,
  HttpMethod,
  HttpReply,
  IHttpResponder,
} from '@tessere/listener-http';
import {
  Compiler,
  documentedFor,
  isReadable,
  nameOf,
  OpenApiDocumentError,
  operationsOf,
  readDocument,
} from '@tessere/openapi';
import type { Operation } from '@tessere/openapi';
import { OperationCheck } from './Check';
import type { OpenApiRoute } from './OpenApiRoute';
import { givenStatuses, unanswered } from './Statuses';

/** An `OpenApiListener`'s `Config`: the HTTP listener's, and the document. */
export type OpenApiListenerConfig = HttpListenerConfig & {
  /** The OpenAPI document, as data, such as `%yaml("openapi.yaml")%` reads it. */
  spec: Readonly<Record<string, unknown>>;
  /** A prefix for the document's paths, such as `/v1`. Undefined for none. */
  basePath?: string | undefined;
  /** Whether each response is checked against the document before it is sent. Undefined for true. */
  checkResponses?: boolean | undefined;
};

/**
 * What an OpenAPI listener may take besides its id, its config and what is
 * injected: what an HTTP listener may, which it gives the HTTP listener it
 * runs. Its `debug` reports the points of each request at the routes, calls
 * and responders of the script (DBG-011), and its `telemetry` and `source`
 * give the span of each request, named for the OpenAPI listener (OBS-011).
 */
export type OpenApiListenerOptions = HttpListenerOptions;

/**
 * The events an OpenAPI listener emits: the HTTP listener's, and what it
 * finds when the service starts.
 */
export type OpenApiListenerEvent =
  | HttpListenerEvent
  | 'operations.checked'
  | 'operation.unimplemented'
  | 'operation.unsupported'
  | 'response.unanswered';

/** The methods whose operations the listener serves. */
const SERVED: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

// The response the listener gives an operation that no route implements, by
// the id that replaces it.
const NOT_IMPLEMENTED = { 'not-implemented': 501 };

// The id that replaces the listener's own response for each status.
const REPLACEMENT_IDS: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries({ ...BUILT_IN_RESPONSES, ...NOT_IMPLEMENTED }).map(([id, status]) => [status, id]),
);

// A path parameter's name that the HTTP listener's router reads (LHTTP-002).
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The prefix of every path: empty, or a path without a / at its end.
function prefixOf(basePath: string | undefined): string {
  const trimmed = (basePath ?? '').replace(/\/+$/, '');
  return trimmed === '' || trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

// An operation's path as the HTTP listener's route writes it, with the
// prefix, and the names it gives the parameters whose names it can't read,
// such as {order-id}, by the document's names.
function routePathOf(prefix: string, operation: Operation): { path: string; aliases: Map<string, string> } {
  const aliases = new Map<string, string>();
  const path = operation.path.replace(/\{([^{}]*)\}/g, (written, name: string) => {
    if (NAME.test(name)) {
      return written;
    }
    const alias = `p${aliases.size}`;
    aliases.set(name, alias);
    return `{${alias}}`;
  });
  return { path: `${prefix}${path}`, aliases };
}

/**
 * Serves the operations an OpenAPI document describes: the script type
 * `OpenApiListener`. Each route implements one operation, by its
 * operationId, and the listener checks every request against the document
 * before the route's handlers see it, and, with `checkResponses`, every
 * response a responder gives before it is sent. Everything else is an HTTP
 * listener's, which it runs: sessions, handlers, responders, streaming, the
 * responses it gives itself, and its events.
 */
export class OpenApiListener implements IListener, IInjectable {
  private routes: readonly OpenApiRoute[] = [];
  private handlers: readonly Handler[] = [];
  private responders: readonly IHttpResponder[] = [];
  private http: HttpListener | undefined;

  /**
   * @param context The execution context, as an `HttpListener`'s.
   */
  constructor(
    private readonly id: string,
    private readonly config: OpenApiListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<OpenApiListenerEvent>,
    private readonly context: IExecutionContext | undefined,
    private readonly options: OpenApiListenerOptions = {},
  ) {}

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  getType(): string {
    return 'OpenApiListener';
  }

  getConfig(): Config {
    return this.config;
  }

  /** Sets the listener-level handlers, as an `HttpListener`'s, which run only where a route refers to one. */
  setHandlers(handlers: readonly Handler[] | undefined): void {
    this.handlers = handlers ?? [];
  }

  /** Sets the listener-level responders, as an `HttpListener`'s, and `not-implemented`. */
  setResponders(responders: readonly IHttpResponder[] | undefined): void {
    this.responders = responders ?? [];
  }

  /** Sets the routes, which `checkOperations` matches to the document's operations. */
  setRoutes(routes: readonly OpenApiRoute[] | undefined): void {
    this.routes = routes ?? [];
  }

  getRoutes(): readonly OpenApiRoute[] {
    return this.routes;
  }

  /**
   * Reads the document, and checks the script against it, when the service
   * starts (sections 3 and 8 of the proposal): every route must implement an
   * operation of the document, one route each, and every status its
   * responders give must be one its operation documents. What the script
   * leaves out, operations without a route and documented responses that
   * nothing gives, are warnings.
   *
   * @throws Error that lists every problem, if there is one.
   */
  async checkOperations(): Promise<void> {
    this.http = await this.build();
  }

  // The HTTP listener that serves the document's operations, once the
  // script has been checked against it, with what the check warns of
  // reported.
  private async build(): Promise<HttpListener> {
    let document;
    try {
      document = await readDocument(this.config.spec);
    } catch (error) {
      throw error instanceof OpenApiDocumentError ? this.cannotStart(error.problems) : error;
    }
    const operations = operationsOf(document.data);
    const problems: string[] = [];
    const warnings: (() => void)[] = [];

    // Each route implements an operation the document has, one route each.
    const byId = new Map(
      operations.flatMap((operation) => (operation.id === undefined ? [] : [[operation.id, operation]])),
    );
    const implemented = new Map<Operation, OpenApiRoute>();
    for (const route of this.routes) {
      const id = route.getOperation();
      const operation = byId.get(id);
      const other = operation === undefined ? undefined : implemented.get(operation);
      if (operation === undefined) {
        const available = [...byId.keys()];
        problems.push(
          `The route '${route.getId()}' implements the operation '${id}', which the document doesn't have. Available: ${available.length === 0 ? 'none' : available.join(', ')}`,
        );
      } else if (other !== undefined) {
        problems.push(`The routes '${other.getId()}' and '${route.getId()}' both implement the operation '${id}'`);
      } else if (!SERVED.includes(operation.method)) {
        problems.push(
          `The route '${route.getId()}' implements the operation '${id}', whose method, ${operation.method}, the listener doesn't serve yet`,
        );
      } else {
        implemented.set(operation, route);
      }
    }

    // The script may do less than the document, never more: each status a
    // route's responders give must be one its operation documents.
    const replacing = new Map(
      this.responders.flatMap((responder) => {
        const id = responder.getId();
        const statuses: Readonly<Record<string, number>> = { ...BUILT_IN_RESPONSES, ...NOT_IMPLEMENTED };
        const status = id === undefined ? undefined : statuses[id];
        return id === undefined || status === undefined ? [] : [[status, id] as const];
      }),
    );
    for (const [operation, route] of implemented) {
      const documented = operation.responses.map(({ key }) => key.toLowerCase());
      for (const { status, responder } of givenStatuses(route.getHandlers())) {
        if (documentedFor(operation.responses, status) === undefined) {
          problems.push(
            `The route '${route.getId()}' gives ${status}, by ${responder}, which its operation doesn't document. It documents: ${documented.length === 0 ? 'none' : documented.join(', ')}`,
          );
        }
      }
    }

    // A route of the HTTP listener for each operation it serves, with the
    // check of its operation. One for an operation without a route of the
    // script is no block of it, so it has no span of its own (OBS-011).
    const compiler = new Compiler(document);
    const prefix = prefixOf(this.config.basePath);
    const checkResponses = this.config.checkResponses ?? true;
    const routes: Route[] = [];
    for (const operation of operations) {
      const { method, path } = operation;
      const named = operation.id === undefined ? {} : { operation: operation.id };
      if (!SERVED.includes(method)) {
        warnings.push(() => {
          this.events.emit('operation.unsupported', { ...named, method, path });
        });
        continue;
      }
      const unreadable = (operation.body?.content ?? []).map(({ type }) => type).filter((type) => !isReadable(type));
      if (unreadable.length > 0) {
        warnings.push(() => {
          this.events.emit('operation.unsupported', { ...named, method, path, mediaTypes: unreadable });
        });
      }
      const route = implemented.get(operation);
      if (route === undefined) {
        warnings.push(() => {
          this.events.emit('operation.unimplemented', operation.id === undefined ? { method, path } : named);
        });
      } else {
        const given = givenStatuses(route.getHandlers()).map(({ status }) => status);
        const own = operation.body === undefined ? [400, 500] : [400, 415, 500];
        for (const { status, responder } of unanswered(
          operation,
          given,
          own,
          (code) => replacing.get(code),
          REPLACEMENT_IDS,
        )) {
          warnings.push(() => {
            this.events.emit('response.unanswered', {
              route: route.getId(),
              operation: operation.id,
              status,
              ...(responder === undefined ? {} : { builtIn: true, responder }),
            });
          });
        }
      }
      const { path: routePath, aliases } = routePathOf(prefix, operation);
      try {
        const check = new OperationCheck(operation, compiler, aliases, {
          implemented: route !== undefined,
          checkResponses,
        });
        routes.push(
          new Route(
            route?.getId() ?? operation.id ?? `${method} ${path}`,
            method as HttpMethod,
            routePath,
            route?.getHandlers() ?? [],
            {
              check,
              fields: route === undefined ? named : { route: route.getId(), ...named },
              source: route?.getSource(),
              block: route !== undefined,
              traced: route?.getTraced(),
            },
          ),
        );
      } catch (error) {
        problems.push(`The operation ${nameOf(operation)} can't be served: ${messageOf(error)}`);
      }
    }
    if (problems.length > 0) {
      throw this.cannotStart(problems);
    }

    // Its spans are named for this listener, `OpenApiListener(orders)`, and
    // its blocks for the script's, a listener-level handler reached through
    // an alias as `Handler(@lookup)` (OBS-011).
    const http = new HttpListener(this.id, this.config, this.logger, this.events, this.context, this.options, {
      name: 'OpenAPI',
      type: this.getType(),
      builtInResponses: NOT_IMPLEMENTED,
      errorsInBody: true,
      errorsInScope: true,
      anyMediaType: true,
      malformedBodyMessage: 'Malformed request body',
    });
    http.setHandlers(this.handlers);
    http.setResponders(this.responders);
    http.setRoutes(routes);
    warnings.forEach((warn) => {
      warn();
    });
    this.events.emit('operations.checked', {
      operations: operations.length,
      routes: implemented.size,
      unimplemented: operations.filter((operation) => SERVED.includes(operation.method) && !implemented.has(operation))
        .length,
    });
    return http;
  }

  async start(context: ListenerContext): Promise<void> {
    this.http ??= await this.build();
    await this.http.start(context);
  }

  async stop(): Promise<void> {
    await this.http?.stop();
  }

  /**
   * Handles one request without listening (`IInjectable`), as the HTTP
   * listener it runs does: checked against the document as one on a socket
   * is, and its response too, with `checkResponses`.
   */
  async inject(context: ListenerContext, event: unknown): Promise<HttpReply> {
    this.http ??= await this.build();
    return this.http.inject(context, event);
  }

  private cannotStart(problems: readonly string[]): Error {
    return new Error(
      problems.length === 1
        ? `The OpenAPI listener '${this.id}' can't start: ${problems[0] ?? ''}`
        : `The OpenAPI listener '${this.id}' can't start:\n${problems.map((problem) => `- ${problem}`).join('\n')}`,
    );
  }
}
