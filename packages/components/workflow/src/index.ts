import type {
  BlockSpan,
  Config,
  IDebugger,
  IEventEmitter,
  IExecutionContext,
  IHistogram,
  IResolver,
  ISpan,
  ITelemetry,
  IWorkflow,
  LogLevel,
  LogLevelName,
  Problem,
  Schema,
  SchemaFormats,
  SourceLocation,
  WorkflowRequest,
  WorkflowResult,
  WorkflowSignature,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  captures,
  debugName,
  DomainError,
  errorType,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  parseLogLevel,
  PROGRESS,
  SENSITIVE_MASK,
  TOOL_CALL,
  WorkflowParamsError,
} from '@tessere/core';
import { checkValue, redact, toData } from '@tessere/schema';
import type { IStep, StepOutcome } from './Context';
import { DebugValues } from './Debug';
import { assertSchema, ParamsChecker } from './Params';
import type { WorkflowParams } from './Params';
import { errorData, inScope, since, StepFailure, StepRunner, storedValue } from './Runner';
import type { WorkflowEvent } from './Runner';
import { ForEachStep } from './Step/ForEachStep';
import { TracedValues } from './Traced';

export type {
  IStep,
  IStepRunner,
  StepBlock,
  StepContext,
  StepItem,
  StepOutcome,
  StepResultSpec,
  StepsOutcome,
  StepStart,
} from './Context';
export { DebugValues } from './Debug';
export { StepConditionError, StepResultError, StepRunner } from './Runner';
export type { WorkflowEvent } from './Runner';
export { State, StateError, StateDuplicateError, StateNotFoundError } from './State';
export type { IWorkflowState, WorkflowSnapshot } from './State';
export { AbstractStep } from './Step/AbstractStep';
export { AssertStep, AssertStepError } from './Step/AssertStep';
export type { AssertStepEvent, AssertStepOptions } from './Step/AssertStep';
export type { StepOptions } from './Step/AbstractStep';
export { BundleStep } from './Step/BundleStep';
export type { BundleStepOptions } from './Step/BundleStep';
export { ForEachStep, ForEachStepError } from './Step/ForEachStep';
export type { ForEachStepOptions } from './Step/ForEachStep';
export { ConnectorStep } from './Step/ConnectorStep';
export type { ConnectorStepOptions } from './Step/ConnectorStep';
export { DataStep } from './Step/DataStep';
export type { DataStepOptions } from './Step/DataStep';
export { DelayStep, DelayStepError, MAX_DELAY } from './Step/DelayStep';
export { HaltStep } from './Step/HaltStep';
export type { HaltStepOptions } from './Step/HaltStep';
export { LogStep, LogStepError } from './Step/LogStep';
export type { LogStepEvent, LogStepOptions } from './Step/LogStep';
export { SwitchCase, SwitchStep } from './Step/SwitchStep';
export type { SwitchCaseOptions, SwitchStepOptions } from './Step/SwitchStep';
export { WorkflowStep, WorkflowStepParamsError } from './Step/WorkflowStep';
export type { WorkflowStepOptions } from './Step/WorkflowStep';
export { assertSchema, ParamsChecker } from './Params';
export type { ParamsRule, WorkflowParams } from './Params';

/** A workflow produced a result that does not match its `Result` (WF-008). */
export class WorkflowResultError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_RESULT';

  constructor(
    workflowId: string,
    readonly problems: readonly Problem[],
  ) {
    super(`The result of workflow '${workflowId}' is not valid: ${problems.map(({ message }) => message).join('; ')}`);
    this.name = 'WorkflowResultError';
  }
}

/**
 * A workflow's `Result` block (WF-008, WF-042): what its result must match,
 * and the resolver that produces it from `config`, `params` and `state`.
 */
export type WorkflowResultSpec = { schema?: Schema | undefined; resolver?: IResolver | undefined };

/** What a workflow may take besides its id, its execution context and its emitter. */
export type WorkflowOptions = {
  description?: string | undefined;
  /** Undefined for a workflow without parameters, which accepts none, or an empty object. */
  params?: WorkflowParams | undefined;
  /**
   * Undefined, or without a schema, to leave the result unchecked; undefined,
   * or without a resolver, for the value of the last step as the result.
   */
  result?: WorkflowResultSpec | undefined;
  /** Undefined for none. */
  steps?: readonly IStep[] | undefined;
  /**
   * The workflow's `Telemetry`: values, by name, that the span of each run
   * records once it is done (OBS-013), resolved with `config`, `params` and
   * `state`, as its `Result` is. Undefined for none.
   */
  traced?: Readonly<Record<string, IResolver>> | undefined;
  /** The workflow's `logLevel` attribute (LOG-014). Undefined to keep the level of the app log. */
  logLevel?: LogLevelName | undefined;
  /**
   * The formats of the distribution, `$formats`, which the schemas may name
   * (SCH-021). Undefined for the built-in ones only.
   */
  formats?: SchemaFormats | undefined;
  /**
   * The workflow's `$telemetry`, in which each run and each step that is
   * tried gets a span (OBS-003, OBS-011), and each run's duration is
   * recorded (OBS-004). Undefined to record nothing.
   */
  telemetry?: ITelemetry | undefined;
  /**
   * The workflow's `$debug`, through which each run and each step that runs
   * reports its debug points (DBG-011). Undefined to report none.
   */
  debug?: IDebugger | undefined;
  /**
   * Where the workflow is written, `$source`, which its spans and its debug
   * points name. Undefined for one written in code.
   */
  source?: SourceLocation | undefined;
};

/**
 * The standard workflow (WF-001): runs its steps in order, each with
 * `config`, `params` and `state` in its context, and returns its result: what
 * its `Result` resolver produces from them, else the value of the last step
 * that ran. A halt step ends it early with its own result (WF-043).
 *
 * It runs in the scope of its execution with its id, and each step with the
 * step's id (EXC-005), and with the `logLevel` of the workflow or the step if
 * it sets one (LOG-014). It emits the events of the workflow and of each step
 * (WF-041), so that step types need not.
 */
export class Workflow implements IWorkflow {
  private readonly description: string | undefined;
  private readonly formats: SchemaFormats | undefined;
  private readonly params: ParamsChecker;
  private readonly result: Schema | undefined;
  // Built the first time it is asked for, once its steps, whose schemas say
  // whether it holds anything sensitive, are all built.
  private signature: WorkflowSignature | undefined;
  private readonly resolver: IResolver | undefined;
  private readonly steps: readonly IStep[];
  private readonly logLevel: LogLevel | undefined;
  private readonly runner: StepRunner;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly values: DebugValues;
  private readonly traced: Readonly<Record<string, IResolver>> | undefined;
  private readonly tracedValues: TracedValues;
  private readonly source: SourceLocation | undefined;
  private readonly durations: IHistogram;
  // The name and attributes of its runs' spans, built the first time it runs
  // while telemetry is on, and kept: they are the same for every run.
  private named: BlockSpan | undefined;

  /**
   * @param context The execution context, `$context`, in which the workflow
   *   and its steps set their scope (EXC-005).
   * @param events The emitter, `$events`, of the workflow's events and its
   *   steps' (WF-041).
   * @throws Error if `logLevel` is not a level, or a schema is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly context: IExecutionContext,
    private readonly events: IEventEmitter<WorkflowEvent>,
    options: WorkflowOptions = {},
  ) {
    const {
      description,
      params,
      result,
      steps,
      traced,
      logLevel,
      formats,
      telemetry = NOOP_TELEMETRY,
      debug = NOOP_DEBUGGER,
      source,
    } = options;
    this.description = description;
    this.formats = formats;
    this.params = new ParamsChecker(id, `workflow '${id}'`, params, formats);
    if (result?.schema !== undefined) {
      assertSchema(result.schema, `The Result schema of workflow '${id}'`, formats);
    }
    this.result = result?.schema;
    this.resolver = result?.resolver;
    this.steps = steps ?? [];
    // The steps' own schemas, at any depth, as its own: a step a library
    // user builds in code may give one that is not valid (FW-009).
    for (const step of allSteps(this.steps)) {
      const schema = step.getResult?.();
      if (schema !== undefined) {
        const id = step.getId();
        assertSchema(
          schema,
          id === '' ? `The Result schema of a ${step.getType()}` : `The Result schema of step '${id}'`,
          formats,
        );
      }
    }
    this.logLevel = logLevel === undefined ? undefined : parseLogLevel(logLevel);
    this.telemetry = telemetry;
    this.source = source;
    this.durations = telemetry.histogram('tessere.workflow.duration', {
      description: 'How long the runs of a workflow take',
      duration: true,
    });
    this.debug = debug;
    this.values = new DebugValues(params?.schema, result?.schema, allSteps(this.steps));
    this.traced = traced;
    this.tracedValues = new TracedValues(telemetry, events, params?.schema, this.steps, result?.schema);
    this.runner = new StepRunner(
      context,
      events,
      formats,
      result?.schema,
      telemetry,
      debug,
      this.values,
      this.tracedValues,
    );
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSignature(): WorkflowSignature {
    this.signature ??= Object.freeze({
      id: this.id,
      description: this.description,
      params: this.params.getSchema(),
      result: this.result,
      formats: this.formats,
      holdsSensitive: this.tracedValues.holdsSensitive(),
    });
    return this.signature;
  }

  getSteps(): readonly IStep[] {
    return this.steps;
  }

  async run(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowResult> {
    const run = await this.runWithState(request, config);
    if (run.kind === 'completed') {
      return run.result;
    }
    throw run.error;
  }

  /**
   * Runs the workflow as `run` does, and gives how the run ended rather than
   * throwing, with the state its steps left: the value of each step that ran,
   * by its id, also when one of them halted or failed. A test reads it.
   */
  async runWithState(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowRun> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.runIn(NOOP_SPAN, false, request, config);
    }
    // The run has a span, named as the script reaches the workflow, always
    // through a reference, such as `Workflow(@order)`, in which its events are
    // emitted and its steps run (OBS-003, OBS-011). It starts before the
    // parameters are checked, so that a run whose parameters are refused has
    // one, which fails, as a call that failed. A run that an agent started as
    // its tool puts the tool call's attributes on its span, its own winning,
    // and runs its steps without them (CORE-054).
    this.named ??= blockSpan('Workflow', this.id, { reference: true, source: this.source });
    const tool = this.context.get(TOOL_CALL);
    const span = this.telemetry.startSpan(this.named.name, {
      attributes: {
        ...tool,
        ...this.named.attributes,
        'tessere.workflow.id': this.id,
        'tessere.session.id': this.context.session()?.id,
      },
    });
    const asTool = tool !== undefined && Object.keys(tool).length > 0;
    const run = () => span.run(() => this.runIn(span, true, request, config, asTool));
    return asTool ? this.context.withValue(TOOL_CALL, {}, run) : run();
  }

  // Runs the workflow in its span, which it ends: checks its parameters, then
  // runs it in its scope and its frame. `on` says whether telemetry is on,
  // and `tool` whether an agent runs it as its tool.
  private async runIn(
    span: ISpan,
    on: boolean,
    request: WorkflowRequest | undefined,
    config: Config,
    tool = false,
  ): Promise<WorkflowRun> {
    // Check the parameters against `Params`, and its rules. The caller turns
    // the error into its own response, such as a 500 from an HTTP listener,
    // whose script gave them (LSN-009), or a tool's result that tells a model
    // what is wrong with its arguments. The workflow has not started, so it
    // emits nothing, and opens no frame, but its span fails.
    // The parameters, as the run was given them, until they are accepted,
    // then as checked, which its span captures when it ends, if the operator
    // captures them and it qualifies (OBS-014): also those that were refused,
    // whose parts of another shape than Params expects are masked whole where
    // it marks a part of them sensitive (OBS-015).
    const given: { params: unknown } = { params: request };
    if (on && captures(this.telemetry, 'params') && span.isRecording()) {
      capture(span, 'params', () => ({
        'tessere.params': redact(this.params.getSchema(), given.params, { mask: SENSITIVE_MASK, strict: true }),
      }));
    }
    // A run that an agent started as its tool captures the tool call's
    // arguments, as it was given them, and its result, once the run
    // completed, if the operator captures prompts and it qualifies (OBS-014),
    // masked by Params and Result as the parameters and the result are
    // (OBS-015).
    const answered: { result?: { value: unknown } } = {};
    if (on && tool && captures(this.telemetry, 'prompts') && span.isRecording()) {
      capture(span, 'prompts', () => ({
        'gen_ai.tool.call.arguments': redact(this.params.getSchema(), request, { mask: SENSITIVE_MASK, strict: true }),
        'gen_ai.tool.call.result':
          answered.result === undefined
            ? undefined
            : redact(this.result, answered.result.value, { mask: SENSITIVE_MASK, strict: true }),
      }));
    }
    let params: WorkflowRequest;
    try {
      params = await this.params.check(request, config);
      given.params = params;
    } catch (error) {
      if (on) {
        span.fail(error);
        // A run whose parameters are refused is a call that failed (OBS-011).
        span.setAttributes({ 'tessere.outcome': 'failed' });
      }
      span.end();
      return error instanceof WorkflowParamsError
        ? { kind: 'rejected', error }
        : { kind: 'failed', error, state: Object.freeze({}) };
    }

    // A workflow that a step runs has steps of its own: the caller's step is
    // not one of them, so its records name none until one of its own runs,
    // nor the item of a for-each step's run that calls it.
    // The run has a debug frame, in which its steps report their points
    // (DBG-011), named as its span is.
    const frame = { name: debugName('Workflow', this.id, { reference: true }), source: this.source };
    return inScope(this.context, { workflowId: this.id, stepId: undefined, index: undefined }, this.logLevel, () =>
      this.debug.frame(frame, () => this.runChecked(span, on, params, config, answered)),
    );
  }

  // Runs the workflow with parameters it has checked, in its span, which it
  // ends, its scope and its frame. `answered` gets its result, once it
  // completed.
  private async runChecked(
    span: ISpan,
    on: boolean,
    params: WorkflowRequest,
    config: Config,
    answered: { result?: { value: unknown } } = {},
  ): Promise<WorkflowRun> {
    const start = performance.now();
    // A client following the run sees it start once its parameters are
    // accepted, so that a rejected request is still answered as one.
    this.context.get(PROGRESS)?.started(this.id);
    // Values the schemas mark sensitive are left out of the events (WF-024).
    this.events.emit('workflow.started', () => ({ params: redact(this.params.getSchema(), params) }));
    if (this.debug.enabled) {
      await this.debug.point({ name: 'start', source: this.source, values: { params: this.values.params(params) } });
    }
    const state: { values: Readonly<Record<string, unknown>> } = { values: Object.freeze({}) };
    try {
      const result = await this.runSteps(params, config, state, span);
      answered.result = { value: result };
      const duration = since(start);
      this.events.emit('workflow.completed', () => ({ result: redact(this.result, result), duration }));
      if (this.debug.enabled) {
        await this.debug.point({
          name: 'end',
          values: {
            params: this.values.params(params),
            state: this.values.state(state.values),
            result: this.values.result(result),
          },
        });
      }
      if (on) {
        span.setAttributes({ 'tessere.outcome': 'completed' });
        this.durations.record(duration, { 'tessere.workflow.id': this.id, 'tessere.outcome': 'completed' });
      }
      return { kind: 'completed', result, state: state.values };
    } catch (thrown) {
      const failure = thrown instanceof StepFailure ? thrown : undefined;
      const error = failure === undefined ? thrown : failure.error;
      const duration = since(start);
      // The end of a run that failed reports its failure: one outside its
      // steps, such as of its Result, first here (DBG-011).
      if (this.debug.enabled) {
        const left = failure?.values ?? state.values;
        await this.debug.point({
          name: 'end',
          values: { params: this.values.params(params), state: this.values.state(left) },
          error,
        });
      }
      this.events.emit('workflow.failed', () => ({
        ...(failure === undefined ? {} : { step: failure.step }),
        error: errorData(error),
        duration,
      }));
      if (on) {
        span.fail(error);
        span.setAttributes({ 'tessere.outcome': 'failed' });
        this.durations.record(duration, {
          'tessere.workflow.id': this.id,
          'tessere.outcome': 'failed',
          'error.type': errorType(error),
        });
      }
      state.values = failure?.values ?? state.values;
      return { kind: 'failed', error, state: state.values };
    } finally {
      // The run's Telemetry values, once it is done, also when it failed, with
      // the state its steps left (OBS-013).
      if (on && this.traced !== undefined) {
        const named = this.named ?? blockSpan('Workflow', this.id, { reference: true, source: this.source });
        await this.tracedValues.record(
          span,
          { key: this, type: 'Workflow', id: this.id, name: named.name, traced: this.traced },
          { config, params, state: state.values },
        );
      }
      span.end();
    }
  }

  /**
   * Runs one of the workflow's steps, at any depth, given the state the
   * steps before it would have left, as the workflow would run it: with its
   * condition, its events and the check of its `Result`, in the workflow's
   * scope. Its parameters are checked as the workflow's are. A test reads it.
   *
   * A step inside a for-each step reads the item of a run, which `item`
   * gives, checked against the for-each's `Item`, else `null`, and its
   * index, else 0, as the run does.
   *
   * @param state The values of the steps before it, by their ids.
   * @param item The item and its index, for a step inside a for-each step.
   *   Undefined, or either left out, for none.
   * @throws Error if the workflow has no step with that id.
   */
  async runStep(
    id: string,
    request: WorkflowRequest | undefined,
    state: Readonly<Record<string, unknown>>,
    config: Config,
    item: { item?: unknown; index?: number | undefined } = {},
  ): Promise<StepRun> {
    // A step without an id, such as the step of a switch's case, is run by
    // running the step that holds it.
    const found = id === '' ? undefined : findStep(this.steps, id);
    if (found === undefined) {
      throw new Error(`The workflow '${this.id}' has no step '${id}'`);
    }
    const { step, forEach } = found;
    let params: WorkflowRequest;
    let run: { item: unknown; index: number } | undefined;
    try {
      params = await this.params.check(request, config);
      run = this.itemFor(id, forEach, item);
    } catch (error) {
      return error instanceof WorkflowParamsError ? { kind: 'rejected', error } : { kind: 'failed', error };
    }
    const scope = { workflowId: this.id, stepId: undefined, index: run?.index };
    return inScope(this.context, scope, this.logLevel, async () => {
      let outcome: StepOutcome;
      try {
        outcome =
          run === undefined
            ? await this.runner.runStep(step, { config, params, state })
            : await this.runner.showing({ ...run, schema: forEach?.getItem() }, () =>
                this.runner.runStep(step, { config, params, state, ...run }),
              );
      } catch (thrown) {
        return { kind: 'failed', error: thrown instanceof StepFailure ? thrown.error : thrown };
      }
      switch (outcome.kind) {
        case 'value':
          return { kind: 'completed', value: outcome.value };
        case 'none':
          return { kind: 'completed', value: undefined };
        case 'skipped':
          return { kind: 'skipped', value: storedValue(step, outcome)?.value };
        case 'halt': {
          // A halt's result is the workflow's, checked against its Result.
          try {
            return { kind: 'halted', result: this.checkedResult(outcome.result) };
          } catch (error) {
            return { kind: 'failed', error };
          }
        }
      }
    });
  }

  // The item and the index that a step of the workflow reads: those given,
  // the item checked against Item, for a step inside a for-each step, and
  // none for a step outside one.
  private itemFor(
    id: string,
    forEach: ForEachStep | undefined,
    given: { item?: unknown; index?: number | undefined },
  ): { item: unknown; index: number } | undefined {
    if (forEach === undefined) {
      if (given.item !== undefined || given.index !== undefined) {
        throw new Error(
          `The step '${id}' of workflow '${this.id}' is not inside a ForEachStep, so it reads no item or index`,
        );
      }
      return undefined;
    }
    return { item: given.item === undefined ? null : forEach.checkItem(given.item), index: given.index ?? 0 };
  }

  // Runs the steps in order, through the runner, which stores each step's
  // value in the state under the step's id. A halt step ends the workflow
  // with its own result, which skips the resolver. Otherwise the result is
  // what the resolver produces, else the last value. Either is checked
  // against `Result`'s schema, if it has one. The values of the steps that
  // ran are kept in `state`.
  private async runSteps(
    params: WorkflowRequest,
    config: Config,
    state: { values: Readonly<Record<string, unknown>> },
    span: ISpan = NOOP_SPAN,
  ): Promise<WorkflowResult> {
    const outcome = await this.runner.runSteps(this.steps, { config, params, state: {} });
    let result: unknown;
    if (outcome.kind === 'halt') {
      state.values = outcome.values ?? state.values;
      result = outcome.result;
    } else {
      state.values = outcome.values;
      result =
        this.resolver === undefined
          ? outcome.last
          : await this.resolver.resolve({ config, params, state: outcome.values });
    }
    // The result, as the run gave it, until it is checked against Result,
    // then as checked, which the span captures when it ends, if the operator
    // captures results and it qualifies (OBS-014): also one Result refused,
    // whose parts of another shape than it expects are masked whole (OBS-015).
    const given = { result };
    if (captures(this.telemetry, 'results') && span.isRecording()) {
      capture(span, 'results', () => ({
        'tessere.result': redact(this.result, given.result, { mask: SENSITIVE_MASK, strict: true }),
      }));
    }
    given.result = this.checkedResult(result);
    return given.result;
  }

  // A result as data (WF-025), checked against `Result`'s schema, with its
  // defaults applied: a date becomes its ISO text.
  private checkedResult(result: unknown): WorkflowResult {
    if (this.result === undefined) {
      return toData(result, { copy: false });
    }
    const checked = checkValue(this.result, result, { formats: this.formats, what: 'The result' });
    if (!checked.ok) {
      throw new WorkflowResultError(this.id, checked.problems);
    }
    return checked.value;
  }
}

/** How a run of a workflow ended, with the state its steps left (`Workflow.runWithState`). */
export type WorkflowRun =
  | { kind: 'completed'; result: WorkflowResult; state: Readonly<Record<string, unknown>> }
  | { kind: 'rejected'; error: WorkflowParamsError }
  | { kind: 'failed'; error: unknown; state: Readonly<Record<string, unknown>> };

/**
 * How a run of one step ended (`Workflow.runStep`): with the value it stored,
 * `null` if its condition didn't hold, unless it never stores one; with the
 * workflow's result, for a halt; or with its parameters rejected, or an error.
 */
export type StepRun =
  | { kind: 'completed'; value: unknown }
  | { kind: 'skipped'; value: unknown }
  | { kind: 'halted'; result: WorkflowResult }
  | { kind: 'rejected'; error: WorkflowParamsError }
  | { kind: 'failed'; error: unknown };

// Steps, and the steps they hold, at any depth.
function* allSteps(steps: readonly IStep[]): Generator<IStep> {
  for (const step of steps) {
    yield step;
    yield* allSteps(step.getSteps?.() ?? []);
  }
}

// A step by its id, at any depth, with the innermost for-each step it is
// inside, if any, whose item it reads.
function findStep(
  steps: readonly IStep[],
  id: string,
  forEach?: ForEachStep,
): { step: IStep; forEach: ForEachStep | undefined } | undefined {
  for (const step of steps) {
    if (step.getId() === id) {
      return { step, forEach };
    }
    const inside = step instanceof ForEachStep ? step : forEach;
    const found = findStep(step.getSteps?.() ?? [], id, inside);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}
