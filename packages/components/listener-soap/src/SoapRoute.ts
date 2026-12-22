import type { IResolver, SourceLocation } from '@tessere/core';
import type { SoapHandler } from './SoapHandler';

/** What a `SoapRoute` may be made without. */
export type SoapRouteOptions = {
  readonly description?: string | undefined;
  /** Where it is written, which the debug points of the calls it takes are at (`$source`). */
  readonly source?: SourceLocation | undefined;
  /**
   * The route's `Telemetry`: values, by name, that its span records as
   * `tessere.telemetry.<name>`, once the call is answered (OBS-013). Undefined
   * for none.
   */
  readonly traced?: Readonly<Record<string, IResolver>> | undefined;
};

/**
 * One operation a SOAP listener serves, and the handlers that answer its
 * calls, in order: the script type `SoapListener/Route`.
 */
export class SoapRoute {
  /**
   * @param operation The operation, by its name in the WSDL's port type, or
   *   as `<endpoint>/<operation>` for that of one endpoint.
   * @param handlers Run in order until one answers.
   * @throws Error if it has no operation or no handler, naming the route.
   */
  constructor(
    private readonly id: string,
    readonly operation: string,
    private readonly handlers: readonly SoapHandler[],
    private readonly options: SoapRouteOptions = {},
  ) {
    const what = `The route '${id}'`;
    if (typeof operation !== 'string' || !/^(?:[^/\s]+\/)?[^/\s]+$/.test(operation)) {
      throw new Error(`${what}: operation must be the name of an operation, such as PlaceOrder`);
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

  getHandlers(): readonly SoapHandler[] {
    return this.handlers;
  }

  /** The route's `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.options.traced;
  }
}
