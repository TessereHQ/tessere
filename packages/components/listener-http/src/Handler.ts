import type { ExpressionContext, IResolver } from '@tessere/core';
import type { IHttpResponder } from './Http';
import type { WorkflowCall } from './WorkflowCall';

/**
 * One step of handling a request (LHTTP-012): the script type
 * `HttpListener/Handler`. It calls a workflow or an agent, stores what the
 * script asks it to for the handlers after it, and has responders, the first
 * of which whose condition holds answers the request. When none does, the
 * next handler runs.
 */
export class Handler {
  private readonly call: WorkflowCall;
  private readonly responders: readonly IHttpResponder[];

  /**
   * @param id Undefined for a handler written in a route, which nothing refers to.
   * @param workflow The call of a workflow, if the handler calls one.
   * @param agent The call of an agent, if the handler calls one.
   * @param store Produces the values to keep in `vars`. Undefined for none.
   * @param responders Undefined for none.
   * @throws Error unless exactly one of `workflow` and `agent` is given.
   */
  constructor(
    private readonly id: string | undefined,
    workflow: WorkflowCall | undefined,
    agent: WorkflowCall | undefined,
    private readonly store: IResolver | undefined,
    responders: readonly IHttpResponder[] | undefined,
  ) {
    const call = workflow ?? agent;
    if (call === undefined || (workflow !== undefined && agent !== undefined)) {
      throw new Error('A handler calls exactly one workflow or agent');
    }
    this.call = call;
    this.responders = responders ?? [];
  }

  getId(): string | undefined {
    return this.id;
  }

  /** The call of the workflow or agent the handler runs. */
  getCall(): WorkflowCall {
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
