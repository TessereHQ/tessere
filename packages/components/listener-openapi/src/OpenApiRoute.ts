import type { IResolver, SourceLocation } from '@tessere/core';
import type { Handler } from '@tessere/listener-http';

/**
 * A route of an OpenAPI listener: the handlers of one operation of its
 * document, which it names by its operationId. The script type
 * `OpenApiListener/Route`. Its method and path are the document's.
 */
export class OpenApiRoute {
  /**
   * @param id The route's id, which is the operationId, unless `operation`
   *   gives one that can't be written as an id.
   * @param operation The operationId of the operation it implements.
   *   Undefined for its id.
   * @param handlers Run in order until one answers, as an HTTP route's are
   *   (LHTTP-012).
   * @param source Where the route is written, which the debug points of the
   *   requests it takes are at (`$source`).
   * @param traced Its `Telemetry`: values, by name, that the span of each
   *   request it takes records as `tessere.telemetry.<name>` (OBS-013).
   */
  constructor(
    private readonly id: string,
    private readonly operation: string | undefined,
    private readonly handlers: readonly Handler[],
    private readonly source?: SourceLocation,
    private readonly traced?: Readonly<Record<string, IResolver>>,
  ) {}

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /** The operationId of the operation the route implements. */
  getOperation(): string {
    return this.operation ?? this.id;
  }

  /** Its `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.traced;
  }

  getHandlers(): readonly Handler[] {
    return this.handlers;
  }
}
