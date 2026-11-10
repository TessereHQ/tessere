import type { IHandler, IHttpResponder, IValidator } from './Http';
import { toRoutePattern } from './Path';

/** The HTTP methods a route can match (LSN-005). */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Ties a method and path to a workflow, with the mappings around it (LSN-003).
 * The script type `HttpListener/Route`.
 */
export class Route {
  private readonly pattern: string;
  private readonly validators: readonly IValidator[];

  /**
   * @param path The path, with parameters written as `{name}` (LHTTP-002).
   * @param validators Undefined when the script gives none (CORE-020).
   * @param responders Tried in order; the first that matches replies.
   * @throws Error if the path is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly method: HttpMethod,
    private readonly path: string,
    validators: readonly IValidator[] | undefined,
    private readonly handler: IHandler,
    private readonly responders: readonly IHttpResponder[],
  ) {
    this.pattern = toRoutePattern(path);
    this.validators = validators ?? [];
  }

  getId(): string {
    return this.id;
  }

  getMethod(): HttpMethod {
    return this.method;
  }

  getPath(): string {
    return this.path;
  }

  /** The path in the form of Fastify's router. */
  getPattern(): string {
    return this.pattern;
  }

  getValidators(): readonly IValidator[] {
    return this.validators;
  }

  getHandler(): IHandler {
    return this.handler;
  }

  getResponders(): readonly IHttpResponder[] {
    return this.responders;
  }
}
