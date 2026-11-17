import type { ExpressionContext, IResolver } from '@tessere/core';
import type { IHttpResponder } from './Http';
import type { WorkflowCall } from './WorkflowCall';

/**
 * One step of handling a request (LHTTP-012): the script type
 * `HttpListener/Handler`. It calls a workflow, stores what the script asks it
 * to for the handlers after it, and has responders, the first of which whose
 * condition holds answers the request. When none does, the next handler runs.
 */
export class Handler {
  private readonly responders: readonly IHttpResponder[];

  /**
   * @param id Undefined for a handler written in a route, which nothing refers to.
   * @param store Produces the values to keep in `vars`. Undefined for none.
   * @param responders Undefined for none.
   */
  constructor(
    private readonly id: string | undefined,
    private readonly call: WorkflowCall,
    private readonly store: IResolver | undefined,
    responders: readonly IHttpResponder[] | undefined,
  ) {
    this.responders = responders ?? [];
  }

  getId(): string | undefined {
    return this.id;
  }

  getWorkflowCall(): WorkflowCall {
    return this.call;
  }

  getResponders(): readonly IHttpResponder[] {
    return this.responders;
  }

  /**
   * What to keep in `vars`, from the execution's values.
   *
   * @throws Error if the store does not give an object.
   */
  async getStore(context: ExpressionContext): Promise<Readonly<Record<string, unknown>> | undefined> {
    if (this.store === undefined) {
      return undefined;
    }
    const value = await this.store.resolve(context);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`The store of a handler must give an object`);
    }
    return value as Readonly<Record<string, unknown>>;
  }
}
