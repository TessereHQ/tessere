import type { IResolver, SourceLocation } from '@tessere/core';
import type { GrpcHandler } from './GrpcHandler';

/** What a `GrpcRoute` may be made without. */
export type GrpcRouteOptions = {
  readonly description?: string | undefined;
  /** Where it is written, which the debug points of the calls it takes are at (`$source`). */
  readonly source?: SourceLocation | undefined;
  /**
   * The route's `Telemetry`: values, by name, that the span of each call it
   * takes records as `tessere.telemetry.<name>`, once the call is answered
   * (OBS-013). Undefined for none.
   */
  readonly traced?: Readonly<Record<string, IResolver>> | undefined;
};

/**
 * One method a gRPC listener serves, and the handlers that answer its calls,
 * in order: the script type `GrpcListener/Route`.
 */
export class GrpcRoute {
  /**
   * @param method The method, as `<package>.<Service>/<Method>`.
   * @param handlers Run in order until one answers.
   * @throws Error if it has no method or no handler, naming the route.
   */
  constructor(
    private readonly id: string,
    readonly method: string,
    private readonly handlers: readonly GrpcHandler[],
    private readonly options: GrpcRouteOptions = {},
  ) {
    const what = `The route '${id}'`;
    if (typeof method !== 'string' || !/^\/?[^/\s]+\/[^/\s]+$/.test(method)) {
      throw new Error(`${what}: method must be <package>.<Service>/<Method>, such as shop.v1.Orders/PlaceOrder`);
    }
    if (!Array.isArray(handlers) || handlers.length === 0) {
      throw new Error(`${what} has no handlers: a route answers with one or more`);
    }
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }

  getHandlers(): readonly GrpcHandler[] {
    return this.handlers;
  }

  /** The route's `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.options.traced;
  }
}
