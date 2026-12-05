import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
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
  /** At least one, tried in order: the first whose condition holds answers. */
  responders: readonly IHttpResponder[];
  /** Checked in order before anything else. Undefined for none. */
  validators?: readonly Validator[] | undefined;
  /**
   * Where the handler is written, `$source`, at which a failure of its store
   * is a debug point (DBG-011). Undefined for one written in code.
   */
  source?: SourceLocation | undefined;
};

/**
 * One step of handling a request (LHTTP-012): the script type
 * `HttpListener/Handler`. It checks the request with its validators, if it
 * has any, calls a workflow or an agent, if it has a call, stores what the
 * script asks it to in `vars`, and has responders, the first of which whose
 * condition holds answers the request. When none does, the next handler runs,
 * so that a handler can refuse some requests, with or without a call of its
 * own, such as a workflow that checks a token, before the handler that
 * answers the others.
 */
export class Handler {
  private readonly id: string | undefined;
  private readonly store: IResolver | undefined;
  private readonly call: WorkflowCall | undefined;
  private readonly responders: readonly IHttpResponder[];
  private readonly validators: readonly Validator[];
  private readonly source: SourceLocation | undefined;

  /** @throws Error if both `workflow` and `agent` are given, or no responder. */
  constructor(options: HandlerOptions) {
    const { workflow, agent, responders, validators } = options;
    this.id = options.id;
    this.store = options.store;
    this.source = options.source;
    if (workflow !== undefined && agent !== undefined) {
      throw new Error('A handler calls at most one workflow or agent');
    }
    if (responders.length === 0) {
      throw new Error(`${this.what()} has no responders: a handler answers the request, or says when it doesn't`);
    }
    this.call = workflow ?? agent;
    this.responders = responders;
    this.validators = validators ?? [];
  }

  getId(): string | undefined {
    return this.id;
  }

  /** Where the handler is written. Undefined for one written in code. */
  getSource(): SourceLocation | undefined {
    return this.source;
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

  // Names the handler in an error, at the start of a sentence.
  private what(): string {
    return this.id === undefined ? 'A handler' : `The handler '${this.id}'`;
  }
}
