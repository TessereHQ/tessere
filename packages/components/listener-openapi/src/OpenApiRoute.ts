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
   */
  constructor(
    private readonly id: string,
    private readonly operation: string | undefined,
    private readonly handlers: readonly Handler[],
  ) {}

  getId(): string {
    return this.id;
  }

  /** The operationId of the operation the route implements. */
  getOperation(): string {
    return this.operation ?? this.id;
  }

  getHandlers(): readonly Handler[] {
    return this.handlers;
  }
}
