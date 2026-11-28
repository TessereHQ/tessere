import type { ExpressionContext, IResolver } from '@tessere/core';
import type { IHttpResponder } from './Http';
import type { Validator } from './Validator';
import type { WorkflowCall } from './WorkflowCall';

/** What a handler may take. */
export type HandlerOptions = {
  /** Undefined for a handler written in a route, which nothing refers to. */
  id?: string | undefined;
  /** The call of a workflow, if the handler calls one. */
  workflow?: WorkflowCall | undefined;
  /** The call of an agent, if the handler calls one. */
  agent?: WorkflowCall | undefined;
  /** Produces the values to keep in `vars`. Undefined for none. */
  store?: IResolver | undefined;
  /** Undefined for none. */
  responders?: readonly IHttpResponder[] | undefined;
  /** Checked in order before anything else. Undefined for none. */
  validators?: readonly Validator[] | undefined;
};

/**
 * One step of handling a request (LHTTP-012): the script type
 * `HttpListener/Handler`. It checks the request with its validators, if it
 * has any, calls a workflow or an agent, if it has a call, stores what the
 * script asks it to for the handlers after it, and has responders, the first
 * of which whose condition holds answers the request. When none does, the
 * next handler runs.
 */
export class Handler {
  private readonly id: string | undefined;
  private readonly store: IResolver | undefined;
  private readonly call: WorkflowCall | undefined;
  private readonly responders: readonly IHttpResponder[];
  private readonly validators: readonly Validator[];

  /** @throws Error if both `workflow` and `agent` are given. */
  constructor(options: HandlerOptions = {}) {
    const { workflow, agent, responders, validators } = options;
    this.id = options.id;
    this.store = options.store;
    if (workflow !== undefined && agent !== undefined) {
      throw new Error('A handler calls at most one workflow or agent');
    }
    this.call = workflow ?? agent;
    this.responders = responders ?? [];
    this.validators = validators ?? [];
  }

  getId(): string | undefined {
    return this.id;
  }

  /** The validators a request must pass before the handler does anything else, in order. */
  getValidators(): readonly Validator[] {
    return this.validators;
  }

  /** The call of the workflow or agent the handler runs. Undefined for a handler that only responds. */
  getCall(): WorkflowCall | undefined {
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
