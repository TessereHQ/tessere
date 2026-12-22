import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import type { GraphqlErrorForm } from './GraphqlErrorForm';
import type { GraphqlHandler } from './GraphqlHandler';
import type { AgentCall, WorkflowCall } from './WorkflowCall';

/** What a `GraphqlResolver` may be made with. */
export type GraphqlResolverOptions = {
  readonly description?: string | undefined;
  /** Run in order before its call. Undefined for none. */
  readonly handlers?: readonly GraphqlHandler[] | undefined;
  /** The call of a workflow: at most one of `workflow` and `agent`. */
  readonly workflow?: WorkflowCall | undefined;
  readonly agent?: AgentCall | undefined;
  /** Tried in order after its call: the first whose condition holds answers the field. Undefined for none. */
  readonly errors?: readonly GraphqlErrorForm[] | undefined;
  /** Produces the field's value. Undefined for the result of its call. */
  readonly value?: IResolver | undefined;
  /**
   * Its `Telemetry`: values, by name, that the span of the field it resolves
   * records as `tessere.telemetry.<name>`, once the field's first value in a
   * request is resolved (OBS-013). Undefined for none.
   */
  readonly traced?: Readonly<Record<string, IResolver>> | undefined;
  /** Where it is written, which the debug points of the fields it resolves are at (`$source`). */
  readonly source?: SourceLocation | undefined;
};

/**
 * What resolves one field of the schema: the script types
 * `GraphqlListener/Query`, `GraphqlListener/Mutation` and
 * `GraphqlListener/Type/Field`, named by the field. Its handlers run first,
 * in order, then its call, if it has one, whose result is kept as
 * `workflow` or `agent`; then its errors, the first of which whose
 * condition holds answers the field; and else its value, or the result of
 * its call.
 */
export class GraphqlResolver {
  private readonly call: WorkflowCall | undefined;
  private readonly handlers: readonly GraphqlHandler[];
  private readonly errors: readonly GraphqlErrorForm[];

  /**
   * @param id The name of the field it resolves, such as `customer`.
   * @throws Error if it calls both a workflow and an agent, or calls nothing
   *   and has no value, nor an error that always answers, naming the resolver.
   */
  constructor(
    private readonly id: string,
    private readonly options: GraphqlResolverOptions = {},
  ) {
    const what = `The resolver '${id}'`;
    if (options.workflow !== undefined && options.agent !== undefined) {
      throw new Error(`${what} calls a workflow and an agent: a resolver calls at most one`);
    }
    this.call = options.workflow ?? options.agent;
    this.handlers = options.handlers ?? [];
    this.errors = options.errors ?? [];
    if (this.call === undefined && options.value === undefined && this.errors.at(-1)?.isUnconditional() !== true) {
      throw new Error(
        `${what} calls nothing, so it needs a value, such as value = {{ parent.totalCents / 100 }}, or an error without a condition`,
      );
    }
  }

  /** The name of the field it resolves. */
  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  /** Its `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.options.traced;
  }

  getHandlers(): readonly GraphqlHandler[] {
    return this.handlers;
  }

  /** The workflow or agent it runs. Undefined for a resolver that calls nothing. */
  getCall(): WorkflowCall | undefined {
    return this.call;
  }

  getErrors(): readonly GraphqlErrorForm[] {
    return this.errors;
  }

  /** Whether it has a `value`, rather than giving the result of its call. */
  hasValue(): boolean {
    return this.options.value !== undefined;
  }

  /**
   * The field's value, from the field's values: its `value`, or, without
   * one, the result of its call.
   *
   * @param result The result of its call. Undefined for one without a call.
   * @throws Error if one of its value's expressions fails.
   */
  async getValue(context: ExpressionContext, result: unknown): Promise<unknown> {
    return this.options.value === undefined ? result : await this.options.value.resolve(context);
  }
}
