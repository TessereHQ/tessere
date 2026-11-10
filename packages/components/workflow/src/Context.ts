import type { Config, ExpressionContext, WorkflowRequest } from '@tessere/core';

/** What an expression in a step reads (DSL-092): exactly these names. */
export type StepContext = ExpressionContext & {
  config: Config;
  params: WorkflowRequest;
  /** The values of the steps that have run so far, by step id. */
  state: Readonly<Record<string, unknown>>;
};

/**
 * What a step did: produced a value, stored in the state under its id, or
 * ended the workflow with a result.
 */
export type StepOutcome =
  { kind: 'value'; value: unknown } | { kind: 'halt'; result: unknown };

/**
 * A step of a workflow. Core defines no step interface (CORE-019): this is the
 * one the standard workflow runs.
 */
export interface IStep {
  getId(): string;
  getType(): string;
  run(context: StepContext): Promise<StepOutcome>;
}
