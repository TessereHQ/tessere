import type { Config, ExpressionContext, LogLevel, WorkflowRequest } from '@tessere/core';

/** What an expression in a step reads (DSL-092): exactly these names. */
export type StepContext = ExpressionContext & {
  config: Config;
  params: WorkflowRequest;
  /** The values of the steps that have run so far, by step id. */
  state: Readonly<Record<string, unknown>>;
};

/**
 * What a step did: produced a value, stored in the state under its id; ended
 * the workflow with a result; or produced nothing, which leaves the state and
 * the result as they were, as a log step does.
 */
export type StepOutcome = { kind: 'value'; value: unknown } | { kind: 'halt'; result: unknown } | { kind: 'none' };

/**
 * A step of a workflow. Core defines no step interface (CORE-019): this is the
 * one the standard workflow runs.
 */
export interface IStep {
  getId(): string;
  getType(): string;
  /**
   * The minimum level of the app log while the step runs, from its `logLevel`
   * attribute (LOG-014). Undefined, or not implemented, to keep the level of
   * the workflow.
   */
  getLogLevel?(): LogLevel | undefined;
  run(context: StepContext): Promise<StepOutcome>;
}
