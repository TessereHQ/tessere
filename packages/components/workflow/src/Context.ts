import type {
  Config,
  ExpressionContext,
  IDebugger,
  IResolver,
  LogLevel,
  Schema,
  SourceLocation,
  WorkflowRequest,
} from '@tessere/core';

/** What an expression in a step reads (DSL-092): exactly these names. */
export type StepContext = ExpressionContext & {
  config: Config;
  params: WorkflowRequest;
  /** The values of the steps that have run so far, by step id. */
  state: Readonly<Record<string, unknown>>;
};

/**
 * What a step did: produced a value, stored in the state under its id; ended
 * the workflow with a result; produced nothing, which leaves the state and
 * the result as they were, as a log step does; or did not run, because its
 * condition did not hold. The runner gives the last one: a skipped step
 * stores `null`, unless it never stores a value, and is not the workflow's
 * result. A value of `undefined` is stored as `null`, so that the state holds
 * only what JSON can.
 */
export type StepOutcome =
  { kind: 'value'; value: unknown } | { kind: 'halt'; result: unknown } | { kind: 'none' } | { kind: 'skipped' };

/**
 * What a list of steps did, run in order: one of them ended the workflow with
 * a result, or all of them ran, giving the values they produced, by step id,
 * and the last of them, `null` for none. A halt also gives the values of the
 * steps that ran before it, when the runner knows them.
 */
export type StepsOutcome =
  | { kind: 'halt'; result: unknown; values?: Readonly<Record<string, unknown>> }
  | { kind: 'done'; values: Readonly<Record<string, unknown>>; last: unknown };

/**
 * A step's `Result` block: the schema of the value it stores, which the runner
 * checks the value against when the step has run.
 */
export type StepResultSpec = { schema: Schema };

/**
 * Runs steps as the workflow runs its own: each in its own scope, with its id
 * and log level, between its events (EXC-005, LOG-014, WF-041). A step that
 * holds steps runs them with it, so that they behave as the workflow's own.
 */
export interface IStepRunner {
  /**
   * The workflow's debugger handle, `$debug`, through which a step that opens
   * a frame reports it and its points, as a bundle does for its steps and a
   * `ConnectorStep` for its connector's call (DBG-011). No step type takes
   * `$debug` itself.
   */
  readonly debug: IDebugger;
  /**
   * Runs one step with the context it is given.
   *
   * In debug mode it reports the step's point, once its condition is known,
   * and, for the innermost step that fails, its failure (DBG-011).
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
   * Gives `true` for the step to run, `false` to skip it, from its `condition`
   * attribute; the runner evaluates it. Undefined, or not implemented, to run
   * the step every time.
   */
  getCondition?(): IResolver | undefined;
  /**
   * Whether the step stores a value under its id when it runs, and so `null`
   * when it is skipped. Not implemented for `true`; a log step gives `false`.
   */
  storesValue?(): boolean;
  /**
   * The schema of the value the step stores, from its `Result` block; the
   * runner checks the value against it, with its defaults applied. Undefined,
   * or not implemented, to leave the value unchecked.
   */
  getResult?(): Schema | undefined;
  /**
   * The schema of the `Result` of what the step calls, a workflow or an
   * agent, whose result is the step's value. What the step calls has checked
   * the value against it, so the runner does not check it again; it leaves
   * what the schema marks `sensitive` out of the step's `step.completed`,
   * besides what the step's own `Result` marks (WF-024). Undefined, or not
   * implemented, for a step that calls neither, or when what it calls gives
   * no schema.
   */
  getCalledResult?(): Schema | undefined;
  /**
   * Where the step is written in the script, which its span names (OBS-003).
   * Undefined, or not implemented, for a step written in code.
   */
  getSource?(): SourceLocation | undefined;
  /**
   * The steps this step holds, if any, so that the workflow can check their
   * `Result` schemas when it is built. Not implemented for a step that holds
   * none.
   */
  getSteps?(): readonly IStep[];
  /**
   * @param runner Runs the steps this step holds, if any. It is not part of
   *   `context`, which is what expressions read (DSL-092).
   */
  run(context: StepContext, runner: IStepRunner): Promise<StepOutcome>;
}
