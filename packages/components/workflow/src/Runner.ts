import type {
  ExecutionScope,
  IDebugger,
  IEventEmitter,
  IExecutionContext,
  ISpan,
  ITelemetry,
  LogLevel,
  Problem,
  Schema,
  SchemaFormats,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import { APP_LOG_LEVEL, DomainError, NOOP_DEBUGGER, NOOP_SPAN, NOOP_TELEMETRY, ScopeKey } from '@tessere/core';
import { checkValue, redact, toData } from '@tessere/schema';
import type { IStep, IStepRunner, StepContext, StepItem, StepOutcome, StepsOutcome, StepStart } from './Context';
import { DebugValues } from './Debug';
import { State, StateDuplicateError } from './State';

// The item of the for-each step's run that the code running now is in, as
// its points show it: masked by the for-each's `Item`, so that the points
// of the steps the run runs, at any depth, show it as the run's own do. Set
// only while the workflow is debugged.
const SHOWN_ITEM = new ScopeKey<{ item: unknown; index: number }>('workflow.item');

/** The events a workflow emits, for itself and for each of its steps (WF-041). */
export type WorkflowEvent =
  | 'workflow.started'
  | 'workflow.completed'
  | 'workflow.failed'
  | 'step.started'
  | 'step.completed'
  | 'step.failed'
  | 'step.skipped';

/** Milliseconds since `start`, to a tenth. */
export function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

/**
 * The attributes of a span that say where its definition is written in the
 * script: `code.file.path`, the file as the script names it, and
 * `code.line.number`, the line counted from 1, as an editor shows it, where
 * `SourceLocation.line` counts from 0. None for a definition written in code.
 */
export function sourceAttributes(source: SourceLocation | undefined): TelemetryAttributes {
  if (source === undefined) {
    return {};
  }
  return { 'code.file.path': source.file ?? undefined, 'code.line.number': source.line + 1 };
}

/** An error as event data: its code, for one that has one (CORE-004), and its message. */
export function errorData(error: unknown): { code?: string; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? { code, message } : { message };
}

/**
 * Runs `fn` in the scope of a workflow or of a step: with its ids (EXC-005),
 * and with the app log's level it sets, if any. A level that is not set leaves
 * the enclosing one in place (LOG-014).
 */
export function inScope<T>(
  context: IExecutionContext,
  scope: ExecutionScope,
  logLevel: LogLevel | undefined,
  fn: () => T,
): T {
  const run = logLevel === undefined ? fn : () => context.withValue(APP_LOG_LEVEL, logLevel, fn);
  return context.within(scope, run);
}

/** A step's condition gave something other than `true` or `false`. */
export class StepConditionError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_CONDITION';

  constructor(
    readonly stepId: string,
    readonly value: unknown,
  ) {
    super(`The condition of step '${stepId}' must give true or false, not ${describeValue(value)}`);
    this.name = 'StepConditionError';
  }
}

/** A step produced a value that does not match its `Result`. */
export class StepResultError extends DomainError {
  readonly code = 'WORKFLOW_STEP_INVALID_RESULT';

  constructor(
    readonly stepId: string,
    readonly problems: readonly Problem[],
  ) {
    super(`The value of step '${stepId}' is not valid: ${problems.map(({ message }) => message).join('; ')}`);
    this.name = 'StepResultError';
  }
}

/**
 * A value a step refuses, for its error's message: a string quoted, as the
 * script would write it, and an object or an array by what it is.
 */
export function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return `'${value}'`;
  }
  if (Array.isArray(value)) {
    return 'an array';
  }
  return value !== null && typeof value === 'object' ? 'an object' : String(value);
}

/**
 * What a step stores under its id, given its outcome: its value; `null` for a
 * skipped step, unless the step never stores one; else nothing.
 */
export function storedValue(step: IStep, outcome: StepOutcome): { value: unknown } | undefined {
  if (outcome.kind === 'value') {
    return { value: outcome.value };
  }
  if (outcome.kind === 'skipped' && step.storesValue?.() !== false) {
    return { value: null };
  }
  return undefined;
}

// What a step did, with a value the state can hold: `undefined` is no value
// to a `State`, which builds one from its child states instead, and does not
// survive JSON, so a step that gives it stores `null`.
function storable(outcome: StepOutcome): StepOutcome {
  return outcome.kind === 'value' && outcome.value === undefined ? { ...outcome, value: null } : outcome;
}

/**
 * A step that failed, so that the workflow can report which one. The workflow
 * rethrows the step's own error.
 */
export class StepFailure extends Error {
  /**
   * @param values The values of the steps that ran before it, in the list of
   *   steps that held it, outermost last. Undefined until that list knows.
   * @param item The for-each step whose run for an item it failed in, the
   *   innermost, and the item's index, which that step's `step.failed`
   *   gives. Undefined outside such a run.
   */
  constructor(
    readonly step: string,
    readonly error: unknown,
    readonly values?: Readonly<Record<string, unknown>>,
    readonly item?: { readonly step: string; readonly index: number },
  ) {
    super(`The step '${step}' failed`, { cause: error });
  }
}

/**
 * Runs the steps of a workflow, and the steps they hold, each in its own scope
 * and between its events, so that step types need not.
 */
export class StepRunner implements IStepRunner {
  /**
   * @param formats The formats of the distribution, `$formats` (SCH-021), that
   *   steps' `Result` schemas may name.
   * @param result The schema of the workflow's `Result`. A halt's result is
   *   the workflow's, so what this schema marks `sensitive` is left out of
   *   the `step.completed` of a step that halts (WF-024). Undefined for none.
   * @param telemetry The workflow's `$telemetry`, in which each step that
   *   runs gets a span (OBS-003). Undefined for none.
   * @param debug The workflow's `$debug`, through which each step reports
   *   its point, and a failure (DBG-011). Undefined for none.
   * @param values What the points expose, with what the workflow's schemas
   *   mark sensitive masked (WF-024). Undefined to mask nothing.
   */
  constructor(
    private readonly context: IExecutionContext,
    private readonly events: IEventEmitter<WorkflowEvent>,
    private readonly formats?: SchemaFormats,
    private readonly result?: Schema,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    readonly debug: IDebugger = NOOP_DEBUGGER,
    private readonly values: DebugValues = new DebugValues(),
  ) {}

  runStep(step: IStep, context: StepContext): Promise<StepOutcome> {
    const id = step.getId();
    return inScope(this.context, { stepId: id }, step.getLogLevel?.(), async (): Promise<StepOutcome> => {
      const start = performance.now();
      // The step's events are emitted in its span, so that their records
      // name it, as the code the step runs does.
      let span: ISpan = NOOP_SPAN;
      let outcome: StepOutcome;
      try {
        // The step's point comes once its condition is known: a step that
        // is skipped has one too, so that stepping shows why it didn't run
        // (DBG-011).
        const runs = await holds(step, context, id);
        // What the step chooses comes before its point, which shows it, and
        // its step.started, which tells it.
        const begun: StepStart = runs ? ((await step.start?.(context)) ?? {}) : {};
        if (this.debug.enabled) {
          await this.debug.point({
            name: 'step',
            source: step.getSource?.(),
            values: { ...this.shown(context), ...begun.values },
            ...(runs ? {} : { note: 'skipped: its condition is false' }),
          });
        }
        // A skipped step did not start: it has only its step.skipped, and no
        // span.
        if (!runs) {
          this.events.emit('step.skipped', { type: step.getType() });
          return { kind: 'skipped' };
        }
        // While telemetry is off, nothing is built for it (OBS-006).
        if (this.telemetry.enabled) {
          span = this.telemetry.startSpan(`step ${id}`, { attributes: this.attributesOf(step, begun) });
        }
        const current = span;
        current.run(() => {
          this.events.emit('step.started', { type: step.getType(), ...begun.fields });
        });
        outcome = this.checked(step, storable(await current.run(() => step.run(context, this, begun))), id);
      } catch (thrown) {
        // A step inside this one failed: this one fails too, but the failure
        // names the inner step, which is where the error is, and only that
        // one reports it to the debugger.
        const error = thrown instanceof StepFailure ? thrown.error : thrown;
        if (!(thrown instanceof StepFailure) && this.debug.enabled) {
          await this.debug.point({ name: 'failure', source: step.getSource?.(), values: this.shown(context), error });
        }
        const duration = since(start);
        // A for-each step's failure says which item's run failed.
        const item = thrown instanceof StepFailure && thrown.item?.step === id ? { index: thrown.item.index } : {};
        span.fail(error);
        span.run(() => {
          this.events.emit('step.failed', () => ({ error: errorData(error), duration, ...item }));
        });
        span.end();
        throw thrown instanceof StepFailure ? thrown : new StepFailure(id, thrown);
      }
      const duration = since(start);
      if (outcome.kind === 'halt' && span.isRecording()) {
        span.setAttributes({ 'tessere.step.halted': true });
      }
      // Without what a schema marks sensitive (WF-024): for a halt, whose
      // result is the workflow's, the workflow's Result; for a value, the
      // step's own Result, and the Result of what the step calls, if any.
      span.run(() => {
        this.events.emit('step.completed', () => {
          if (outcome.kind === 'halt') {
            return { output: redact(this.result, outcome.result), duration, halted: true };
          }
          if (outcome.kind === 'value') {
            const shown = redact(step.getCalledResult?.(), outcome.value);
            return { output: redact(step.getResult?.(), shown), duration };
          }
          return { duration };
        });
      });
      span.end();
      return outcome;
    });
  }

  runPart(step: IStep, context: StepContext, owner: string): Promise<StepOutcome> {
    return inScope(this.context, { stepId: owner }, step.getLogLevel?.(), async (): Promise<StepOutcome> => {
      try {
        const runs = await holds(step, context, owner);
        const begun: StepStart = runs ? ((await step.start?.(context)) ?? {}) : {};
        if (this.debug.enabled) {
          await this.debug.point({
            name: 'step',
            source: step.getSource?.(),
            values: { ...this.shown(context), ...begun.values },
            ...(runs ? {} : { note: 'skipped: its condition is false' }),
          });
        }
        if (!runs) {
          return { kind: 'skipped' };
        }
        return this.checked(step, storable(await step.run(context, this, begun)), owner);
      } catch (thrown) {
        // The step's failure is reported where the step is, once, and goes on
        // as the failure of the step that holds it, which has the id.
        if (!(thrown instanceof StepFailure) && this.debug.enabled) {
          await this.debug.point({
            name: 'failure',
            source: step.getSource?.(),
            values: this.shown(context),
            error: thrown,
          });
        }
        throw thrown instanceof StepFailure ? thrown : new StepFailure(owner, thrown);
      }
    });
  }

  runItem(step: IStep, context: StepContext, owner: string, item: StepItem): Promise<StepOutcome> {
    return inScope(this.context, { stepId: owner, index: item.index }, undefined, () =>
      this.showing(item, async (): Promise<StepOutcome> => {
        // While telemetry is off, nothing is built for it (OBS-006).
        const span = this.telemetry.enabled
          ? this.telemetry.startSpan(`step ${owner} item`, {
              attributes: {
                'tessere.step.id': owner,
                'tessere.step.index': item.index,
                'tessere.workflow.id': this.context.scope().workflowId,
                ...sourceAttributes(step.getSource?.()),
              },
            })
          : NOOP_SPAN;
        let outcome: StepOutcome;
        try {
          outcome = await span.run(() => this.runPart(step, context, owner));
        } catch (thrown) {
          // runPart gives every failure as the owner's.
          const failure = thrown instanceof StepFailure ? thrown : new StepFailure(owner, thrown);
          span.fail(failure.error);
          span.end();
          throw new StepFailure(failure.step, failure.error, failure.values, { step: owner, index: item.index });
        }
        span.end();
        return outcome;
      }),
    );
  }

  /**
   * Runs `fn` with the item of a for-each step's run as the points of the
   * steps it runs show it, masked by `item.schema`. While the workflow is not
   * debugged, nothing is built for it.
   */
  showing<T>(item: StepItem, fn: () => T): T {
    if (!this.debug.enabled) {
      return fn();
    }
    return this.context.withValue(
      SHOWN_ITEM,
      { item: this.values.item(item.schema, item.item), index: item.index },
      fn,
    );
  }

  // What a step's points expose: the parameters, and the state as the step's
  // expressions read it, masked where the schemas say (WF-024), and in a run
  // of a for-each step, the item and its index.
  private shown(context: StepContext): Record<string, unknown> {
    const shown = { params: this.values.params(context.params), state: this.values.state(context.state) };
    // Only as `showing` masked it: a workflow that a run runs reads no item.
    const item = Object.hasOwn(context, 'item') ? this.context.get(SHOWN_ITEM) : undefined;
    return item === undefined ? shown : { ...shown, item: item.item, index: item.index };
  }

  // What a step's span says about it: its id and type, what it chose before
  // it started, the workflow it runs in, and where it is written.
  private attributesOf(step: IStep, begun: StepStart): TelemetryAttributes {
    const chosen = Object.entries(begun.fields ?? {}).map(([name, value]): [string, string] => [
      `tessere.step.${name}`,
      value,
    ]);
    return {
      'tessere.step.id': step.getId(),
      'tessere.step.type': step.getType(),
      ...Object.fromEntries(chosen),
      'tessere.workflow.id': this.context.scope().workflowId,
      ...sourceAttributes(step.getSource?.()),
    };
  }

  // A step's value as data (WF-025), checked against its Result, if it has
  // one, with the schema's defaults applied: a date becomes its ISO text, so
  // that the steps after it read the text. A halt's result is the workflow's,
  // which the workflow checks, but is given as data here too, so that
  // step.completed shows it as workflow.completed does; a skipped step's null
  // is not checked, nor the null of a step that ran nothing that gave a
  // value. `id` names the step in the error.
  private checked(step: IStep, outcome: StepOutcome, id: string): StepOutcome {
    if (outcome.kind === 'halt') {
      return { kind: 'halt', result: toData(outcome.result, { copy: false }) };
    }
    if (outcome.kind !== 'value') {
      return outcome;
    }
    const schema = step.getResult?.();
    if (schema === undefined || outcome.checked === false) {
      // Without a copy: only what has a toJSON is replaced.
      return { ...outcome, value: toData(outcome.value, { copy: false }) };
    }
    const checked = checkValue(schema, outcome.value, { formats: this.formats, what: 'The value' });
    if (!checked.ok) {
      throw new StepResultError(id, checked.problems);
    }
    return { kind: 'value', value: checked.value };
  }

  // Each step's value is stored under the step's id, so that the steps after
  // it read it as `state.<id>`, besides the state they were given. A skipped
  // step stores null, but is not the last value.
  async runSteps(steps: readonly IStep[], context: StepContext): Promise<StepsOutcome> {
    const values = new State('steps');
    const given = Object.keys(context.state).length > 0;
    let last: unknown = null;
    for (const step of steps) {
      const own = values.getValue() as Record<string, unknown>;
      const state = given ? { ...context.state, ...own } : own;
      let outcome: StepOutcome;
      try {
        outcome = await this.runStep(step, { ...context, state });
      } catch (thrown) {
        // The failure carries the values of this list, the outermost one's
        // last, so that the workflow can tell what its steps left.
        if (thrown instanceof StepFailure) {
          throw new StepFailure(thrown.step, thrown.error, own);
        }
        throw thrown;
      }
      if (outcome.kind === 'halt') {
        return { kind: 'halt', result: outcome.result, values: own };
      }
      const stored = storedValue(step, outcome);
      if (stored !== undefined) {
        const id = step.getId();
        if (Object.hasOwn(context.state, id)) {
          throw new StateDuplicateError(id);
        }
        const stepState = new State(id);
        stepState.setValue(stored.value);
        values.addState(stepState);
      }
      if (outcome.kind === 'value') {
        last = outcome.value;
      }
    }
    return { kind: 'done', values: values.getValue() as Record<string, unknown>, last };
  }
}

/**
 * Whether a step is to run: it has no condition, or its condition gives `true`.
 * `id` names the step in the error.
 *
 * @throws StepConditionError if the condition gives anything but a boolean.
 */
async function holds(step: IStep, context: StepContext, id: string): Promise<boolean> {
  const condition = step.getCondition?.();
  if (condition === undefined) {
    return true;
  }
  const value = await condition.resolve(context);
  if (typeof value !== 'boolean') {
    throw new StepConditionError(id, value);
  }
  return value;
}
