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
 * What a list of steps did, run in order: one of them ended the workflow with
 * a result, or all of them ran, giving the values they produced, by step id,
 * and the last of them, `null` for none.
 */
export type StepsOutcome =
  { kind: 'halt'; result: unknown } | { kind: 'done'; values: Readonly<Record<string, unknown>>; last: unknown };

/**
 * Runs steps as the workflow runs its own: each in its own scope, with its id
 * and log level, between its events (EXC-005, LOG-014, WF-041). A step that
 * holds steps runs them with it, so that they behave as the workflow's own.
 */
export interface IStepRunner {
  /**
   * Runs one step with the context it is given.
   *
   * @throws The step's error, wrapped so that the workflow can report which
   *   step failed: the innermost one, for a step inside another.
   */
  runStep(step: IStep, context: StepContext): Promise<StepOutcome>;
  /**
   * Runs steps in order, until one ends the workflow. Each reads the state of
   * `context`, and the values of the steps before it.
   *
   * @throws StateDuplicateError if a step's id is already in the state.
   */
  runSteps(steps: readonly IStep[], context: StepContext): Promise<StepsOutcome>;
}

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
  /**
   * @param runner Runs the steps this step holds, if any. It is not part of
   *   `context`, which is what expressions read (DSL-092).
   */
  run(context: StepContext, runner: IStepRunner): Promise<StepOutcome>;
}
