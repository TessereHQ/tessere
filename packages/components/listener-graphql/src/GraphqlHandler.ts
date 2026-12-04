import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import type { GraphqlErrorForm } from './GraphqlErrorForm';
import type { AgentCall, WorkflowCall } from './WorkflowCall';

/** What a `GraphqlHandler` may be made with. */
export type GraphqlHandlerOptions = {
  /** Undefined for a handler written in a resolver, which nothing refers to. */
  readonly id?: string | undefined;
  readonly description?: string | undefined;
  /** The call of a workflow: at most one of `workflow` and `agent`. */
  readonly workflow?: WorkflowCall | undefined;
  readonly agent?: AgentCall | undefined;
  /** Produces the values to keep in `vars`. Undefined for none. */
  readonly store?: IResolver | undefined;
  /** Tried in order: the first whose condition holds answers the field. Undefined for none. */
  readonly errors?: readonly GraphqlErrorForm[] | undefined;
  /** Where it is written, at which a failure of its store is reported to the debugger (`$source`). */
  readonly source?: SourceLocation | undefined;
};

/**
 * A step that runs before a resolver's call: the script type
 * `GraphqlListener/Handler`, such as a check of a request's token. It calls
 * a workflow or an agent, if it has a call, keeps what its `store` gives in
 * `vars`, and tries its errors, the first of which whose condition holds
 * answers the field. When none does, the next handler runs, then the
 * resolver's call. A handler answers only with an error: the field's value
 * is its resolver's.
 */
export class GraphqlHandler {
  private readonly call: WorkflowCall | undefined;
  private readonly errors: readonly GraphqlErrorForm[];

  /** @throws Error if it calls both a workflow and an agent, or does nothing, naming the handler. */
  constructor(private readonly options: GraphqlHandlerOptions) {
    if (options.workflow !== undefined && options.agent !== undefined) {
      throw new Error(`${this.what()} calls a workflow and an agent: a handler calls at most one`);
    }
    this.call = options.workflow ?? options.agent;
    this.errors = options.errors ?? [];
    if (this.call === undefined && options.store === undefined && this.errors.length === 0) {
      throw new Error(
        `${this.what()} does nothing: a handler calls a workflow or an agent, keeps values with its store, or answers with an error`,
      );
    }
  }

  getId(): string | undefined {
    return this.options.id;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  /** The workflow or agent it runs. Undefined for a handler that calls nothing. */
  getCall(): WorkflowCall | undefined {
    return this.call;
  }

  getErrors(): readonly GraphqlErrorForm[] {
    return this.errors;
  }

  /**
   * What to keep in `vars`, from the field's values. Undefined for a handler
   * without a store.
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
