import type { IResolver, SourceLocation } from '@tessere/core';
import type { Handler } from './Handler';
import type { IRouteCheck } from './Http';
import { toRoutePattern } from './Path';

/** The HTTP methods a route can match (LSN-005). */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** What a listener built on the HTTP listener adds to a route, and where a script writes one. */
export type RouteExtension = {
  /**
   * Where the route is written, `$source`, at which its debug points are
   * (DBG-011). Undefined for one written in code.
   */
  source?: SourceLocation | undefined;
  /** Checks the route's requests, and its responses, around its handlers. */
  check?: IRouteCheck | undefined;
  /**
   * What every event that names the route says of it, in place of its id as
   * `route`, such as the operation it implements as well.
   */
  fields?: Readonly<Record<string, string>> | undefined;
  /**
   * Whether the route is a block of the script, whose requests have a span
   * of the route's own (OBS-011). Undefined for true. False for a route that
   * a listener built on the HTTP listener makes itself, such as the OpenAPI
   * listener's for an operation without a `Route`, which no block is.
   */
  block?: boolean | undefined;
  /**
   * The route's `Telemetry`: values, by name, that the span of each request
   * it takes records as `tessere.telemetry.<name>`, once the request is
   * answered (OBS-013). Undefined for none.
   */
  traced?: Readonly<Record<string, IResolver>> | undefined;
};

/**
 * Ties a method and path to the handlers that answer it (LSN-003). The script
 * type `HttpListener/Route`.
 */
export class Route {
  private readonly pattern: string;

  /**
   * @param path The path, with parameters written as `{name}` (LHTTP-002).
   * @param handlers Run in order until one answers (LHTTP-012).
   * @param extension What a listener built on the HTTP listener adds. Scripts
   *   give only where the route is written, and its `Telemetry`.
   * @throws Error if the path is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly method: HttpMethod,
    private readonly path: string,
    private readonly handlers: readonly Handler[],
    private readonly extension: RouteExtension = {},
  ) {
    this.pattern = toRoutePattern(path);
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

  getHandlers(): readonly Handler[] {
    return this.handlers;
  }

  /** Undefined for a route without a check, as every route of a script is. */
  getCheck(): IRouteCheck | undefined {
    return this.extension.check;
  }

  /** Where the route is written. Undefined for one written in code. */
  getSource(): SourceLocation | undefined {
    return this.extension.source;
  }

  /** Whether the route is a block of the script, which has a span of its own, unless its extension says otherwise. */
  isBlock(): boolean {
    return this.extension.block ?? true;
  }

  /** The route's `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.extension.traced;
  }

  /** What every event that names the route says of it: its id, as `route`, unless its extension says otherwise. */
  getFields(): Readonly<Record<string, string>> {
    return this.extension.fields ?? { route: this.id };
  }
}
