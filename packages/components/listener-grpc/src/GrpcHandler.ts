import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import type { GrpcResponder } from './GrpcResponder';
import type { AgentCall, WorkflowCall } from './WorkflowCall';

/** What a `GrpcHandler` may be made with. */
export type GrpcHandlerOptions = {
  /** Undefined for a handler written in a route, which nothing refers to. */
  readonly id?: string | undefined;
  /** The call of a workflow: at most one of `workflow` and `agent`. */
  readonly workflow?: WorkflowCall | undefined;
  readonly agent?: AgentCall | undefined;
  /** Produces the values to keep in `vars`. Undefined for none. */
  readonly store?: IResolver | undefined;
  /** At least one, tried in order: the first whose condition holds answers. */
  readonly responders: readonly GrpcResponder[];
  /** Where it is written, at which a failure of its store is reported to the debugger (`$source`). */
  readonly source?: SourceLocation | undefined;
};

/**
 * One step of answering a call: the script type `GrpcListener/Handler`. It
 * calls a workflow or an agent, if it has a call, keeps what its `store`
 * gives in `vars`, and has responders, the first of which whose condition
 * holds answers the call. When none does, a handler with a call fails the
 * call, and one without lets the next handler of the route run. A handler
 * that only checks the call, such as its token, and answers one that doesn't
 * pass, runs before the handler that calls, which a route lists after it.
 */
export class GrpcHandler {
  private readonly call: WorkflowCall | undefined;
  private readonly responders: readonly GrpcResponder[];

  /** @throws Error if it calls both a workflow and an agent, or has no responder, naming the handler. */
  constructor(private readonly options: GrpcHandlerOptions) {
    if (options.workflow !== undefined && options.agent !== undefined) {
      throw new Error(`${this.what()} calls a workflow and an agent: a handler calls at most one`);
    }
    if (options.responders.length === 0) {
      throw new Error(`${this.what()} has no responders: a handler answers the call, or says when it doesn't`);
    }
    this.call = options.workflow ?? options.agent;
    this.responders = options.responders;
  }

  getId(): string | undefined {
    return this.options.id;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }

  /** The workflow or agent it runs. Undefined for a handler that only responds. */
  getCall(): WorkflowCall | undefined {
    return this.call;
  }

  getResponders(): readonly GrpcResponder[] {
    return this.responders;
  }

  /**
   * What to keep in `vars`, from the execution's values. Undefined for a
   * handler without a store.
   *
   * @throws Error if the store doesn't give an object, or one of its expressions fails.
   */
  async getStore(context: ExpressionContext): Promise<Readonly<Record<string, unknown>> | undefined> {
    if (this.options.store === undefined) {
      return undefined;
    }
    const value = await this.options.store.resolve(context);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`The store of ${this.what(false)} must give an object`);
    }
    return value as Readonly<Record<string, unknown>>;
  }

  // Names the handler in an error, at the start of a sentence or within one.
  private what(start = true): string {
    if (this.options.id === undefined) {
      return start ? 'A handler' : 'a handler';
    }
    return `${start ? 'The' : 'the'} handler '${this.options.id}'`;
  }
}
