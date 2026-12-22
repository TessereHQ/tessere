import type {
  Config,
  ExpressionContext,
  IDebugger,
  IResolver,
  LogLevel,
  Schema,
  SourceLocation,
  WorkflowRequest,
  WorkflowSignature,
} from '@tessere/core';

/** What an expression in a step reads (DSL-092): exactly these names. */
export type StepContext = ExpressionContext & {
  config: Config;
  params: WorkflowRequest;
  /** The values of the steps that have run so far, by step id. */
  state: Readonly<Record<string, unknown>>;
  /**
   * In a run of a for-each step, at any depth, the item it is for. Not
   * given outside one.
   */
  item?: unknown;
  /** In a run of a for-each step, the item's position in the list, from 0. */
  index?: number;
};

/**
 * The item that a run of a for-each step is for (`IStepRunner.runItem`):
 * its position, which the run's scope and span carry, and what its debug
 * points show of it.
 */
export type StepItem = {
  /** Its position in the list, from 0. */
  index: number;
  /** The item, as the run's context gives it. */
  item: unknown;
  /**
   * The for-each's `Item`, by which the points mask what it marks
   * `sensitive` (WF-024). Undefined to show the item as it is.
   */
  schema?: Schema | undefined;
};

/**
 * What a step did: produced a value, stored in the state under its id; ended
 * the workflow with a result; produced nothing, which leaves the state and
 * the result as they were, as a log step does; or did not run, because its
 * condition did not hold. The runner gives the last one: a skipped step
 * stores `null`, unless it never stores a value, and is not the workflow's
 * result. A value of `undefined` is stored as `null`, and a value that has a
 * `toJSON` method, such as a date, at any depth, as what that method gives
 * (WF-025), so that the state holds only what JSON can.
 */
export type StepOutcome =
  | {
      kind: 'value';
      value: unknown;
      /**
       * `false` for the `null` of a step that ran nothing that gave a value,
       * such as a switch whose case's step was skipped, or that no case
       * matched: its `Result` does not check it, as it does not check a
       * skipped step's.
       */
      checked?: false;
    }
  | { kind: 'halt'; result: unknown }
  | { kind: 'none' }
  | { kind: 'skipped' };

/**
 * What a step chose before it starts (`IStep.start`), once its condition
 * holds, such as the case of a switch: what its `run` is given, and what the
 * runner tells of it.
 */
export type StepStart = {
  /** What the step chose, which its `run` is given back. */
  choice?: unknown;
  /**
   * Public fields that the runner adds to the step's `step.started`, and to
   * its span as `tessere.step.<name>`, such as the `case` a switch takes.
   * Each is declared among the fields of the workflow's `step.started`.
   */
  fields?: Readonly<Record<string, string>>;
  /** What the step's point exposes besides `params` and `state` (DBG-011). */
  values?: Readonly<Record<string, unknown>>;
  /**
   * The value a switch switched on, and the expression that gave it, which
   * only its span takes, as `tessere.switch.value`, when the operator
   * captures `conditions` and the span qualifies (OBS-014), masked by what
   * the expression reads. Never one of `fields`, which go on `step.started`
   * too, and so in the app's log.
   */
  switched?: { readonly value: unknown; readonly by: IResolver };
};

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
   * Runs one step with the context it is given, in a span of its own beneath
   * the current one, named as the script writes the step, such as
   * `ConnectorStep(ask)` (OBS-011). The span starts before the step's
   * condition is evaluated, and a step whose condition is false ends it at
   * once.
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
  /**
   * Runs a step as a part of the step that holds it, such as the step of a
   * switch's case, whose value is the switch's: with its condition, its log
   * level, its points and the check of its `Result`, and in a span of its
   * own, named for the step as the script writes it, such as `BundleStep` for
   * one without an id, which starts before its condition is evaluated
   * (OBS-011); but in the scope of the step that holds it, without events of
   * its own, and without storing its value. A step whose condition does not
   * hold gives `skipped`.
   *
   * @param owner The id of the step that holds it, which its errors name.
   * @throws The step's error, wrapped as the failure of `owner`.
   */
  runPart(step: IStep, context: StepContext, owner: string): Promise<StepOutcome>;
  /**
   * Runs a step for one item of the step that holds it, as a for-each step
   * does, which gives `context` the item and its index: as `runPart` does,
   * whose span says the item's index, and besides, in the scope of `owner`
   * with the item's index (EXC-005), with the item shown at the points of
   * every step the run runs (DBG-011).
   *
   * @param owner The id of the step that holds it, which its errors name.
   * @throws The step's error, wrapped as the failure of `owner` for the
   *   item, whose index `owner`'s `step.failed` gives.
   */
  runItem(step: IStep, context: StepContext, owner: string, item: StepItem): Promise<StepOutcome>;
  /**
   * Runs `fn` in the span of a block that a step holds and runs, beneath the
   * current one, such as the `Case` of a switch that runs, which holds the
   * case's step (OBS-011): named as the script writes the block, with its
   * place, and failed with the error `fn` throws. Its name and attributes are
   * built the first time the block runs while telemetry is on, and kept for
   * `block`, so a step gives the same object for a block every time. While
   * telemetry is off, it only runs `fn`.
   */
  runBlock<T>(block: StepBlock, fn: () => Promise<T>): Promise<T>;
}

/**
 * A block that a step holds and runs, other than a step, such as the `Case`
 * of a switch (`IStepRunner.runBlock`).
 */
export type StepBlock = {
  /** Its type as the script writes it, such as `Case` or `Default`. */
  readonly type: string;
  /** Undefined, or empty, for a block without an id. */
  readonly id?: string | undefined;
  /** Where it is written, its `$source`. Undefined for a block written in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * A step of a workflow. Core defines no step interface (CORE-019): this is the
 * one the standard workflow runs.
 */
export interface IStep {
  /**
   * The step's id, under which its value is stored. Empty for a step written
   * without one, such as the step of a switch's case, whose value is the
   * switch's.
   */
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
   * A `condition` that the step evaluates itself, rather than whether it
   * runs, such as an `AssertStep`'s assertion, in the context the step is
   * run in: what it read is captured on the step's span as a condition's is,
   * under `conditions` (OBS-014). Undefined, or not implemented, for none.
   */
  getAssertion?(): IResolver | undefined;
  /**
   * The values, by name, that the step's span records once the step is done
   * (OBS-013), from its `traced` attribute; the runner evaluates them, only
   * while the span is recording. Undefined, or not implemented, for none.
   */
  getTraced?(): Readonly<Record<string, IResolver>> | undefined;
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
   * The signature of what the step calls, a workflow or an agent, which says
   * whether it holds anything `sensitive` that its result may hold a copy
   * of, where its `Result` doesn't say what a part holds (OBS-013).
   * Undefined, or not implemented, for a step that calls neither.
   */
  getCalledSignature?(): WorkflowSignature | undefined;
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
   * Chooses what the step runs, once its condition holds and before it
   * starts, so that its `step.started`, its span and its point can tell, as a
   * switch chooses its case. Not implemented for a step that chooses nothing.
   */
  start?(context: StepContext): Promise<StepStart>;
  /**
   * @param runner Runs the steps this step holds, if any. It is not part of
   *   `context`, which is what expressions read (DSL-092).
   * @param start What `start` gave, for a step that implements it. Undefined
   *   when the step is run without its runner.
   */
  run(context: StepContext, runner: IStepRunner, start?: StepStart): Promise<StepOutcome>;
}
