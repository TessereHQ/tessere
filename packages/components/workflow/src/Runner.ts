import type {
  BlockSpan,
  ExecutionScope,
  IDebugger,
  IEventEmitter,
  IExecutionContext,
  ISpan,
  ITelemetry,
  LogLevel,
  ReadsMask,
  Problem,
  Schema,
  SchemaFormats,
  TelemetryAttributes,
} from '@tessere/core';
import {
  APP_LOG_LEVEL,
  blockSpan,
  capture,
  captureConditionReads,
  captures,
  DomainError,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  ScopeKey,
  SENSITIVE_MASK,
  SWITCH_VALUE,
  readValue,
} from '@tessere/core';
import { checkValue, redact, toData } from '@tessere/schema';
import type {
  IStep,
  IStepRunner,
  StepBlock,
  StepContext,
  StepItem,
  StepOutcome,
  StepsOutcome,
  StepStart,
} from './Context';
import { DebugValues } from './Debug';
import { State, StateDuplicateError } from './State';
import type { TracedValues } from './Traced';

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
  | 'step.skipped'
  | 'telemetry.failed';

/** Milliseconds since `start`, to a tenth. */
export function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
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
    super(`The condition of step '${stepId}' must give true or false, not ${describeKind(value)}`);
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
 * What kind of value a step refuses, for its error's message, such as
 * `text` or `a number`, never the value itself: a message reaches the logs
 * and a span's status, and a value may be personal data or a secret.
 */
export function describeKind(value: unknown): string {
  if (typeof value === 'string') {
    return value === '' ? 'empty text' : 'text';
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return 'a number';
  }
  if (typeof value === 'boolean') {
    return 'a boolean';
  }
  if (Array.isArray(value)) {
    return 'an array';
  }
  if (typeof value === 'object') {
    return value === null ? 'null' : 'an object';
  }
  return value === undefined ? 'undefined' : `a ${typeof value}`;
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
  // The name and attributes of the span of each step, and of each block a
  // step runs, built the first time it runs while telemetry is on, and kept:
  // they are the same for every run (OBS-011).
  private readonly named = new WeakMap<object, BlockSpan>();

  /**
   * @param formats The formats of the distribution, `$formats` (SCH-021), that
   *   steps' `Result` schemas may name.
   * @param result The schema of the workflow's `Result`. A halt's result is
   *   the workflow's, so what this schema marks `sensitive` is left out of
   *   the `step.completed` of a step that halts (WF-024). Undefined for none.
   * @param telemetry The workflow's `$telemetry`, in which each step that
   *   is tried gets a span, as does each block a step runs, such as a
   *   switch's case (OBS-003, OBS-011). Undefined for none.
   * @param debug The workflow's `$debug`, through which each step reports
   *   its point, and a failure (DBG-011). Undefined for none.
   * @param values What the points expose, with what the workflow's schemas
   *   mark sensitive masked (WF-024). Undefined to mask nothing.
   * @param traced Evaluates the steps' `Telemetry` for their spans
   *   (OBS-013). Undefined to evaluate none.
   */
  constructor(
    private readonly context: IExecutionContext,
    private readonly events: IEventEmitter<WorkflowEvent>,
    private readonly formats?: SchemaFormats,
    private readonly result?: Schema,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    readonly debug: IDebugger = NOOP_DEBUGGER,
    private readonly values: DebugValues = new DebugValues(),
    private readonly traced?: TracedValues,
  ) {}

  runStep(step: IStep, context: StepContext): Promise<StepOutcome> {
    const id = step.getId();
    return inScope(this.context, { stepId: id }, step.getLogLevel?.(), async (): Promise<StepOutcome> => {
      const start = performance.now();
      // The step's span starts before its condition is evaluated, so that a
      // step whose condition is false has one too, and what the step
      // chooses is in it, as are its events, so that their records name it,
      // and everything it calls (OBS-011). While telemetry is off, nothing
      // is built for it (OBS-006).
      const span = this.telemetry.enabled
        ? this.startSpan(step, { 'tessere.step.id': id, 'tessere.step.type': step.getType() })
        : NOOP_SPAN;
      return span.run(async (): Promise<StepOutcome> => {
        let outcome: StepOutcome;
        try {
          // The step's point comes once its condition is known: a step that
          // is skipped has one too, so that stepping shows why it didn't run
          // (DBG-011).
          const runs = await this.holds(step, context, id, span);
          // What the step chooses comes before its point, which shows it, and
          // its step.started, which tells it.
          const begun = await this.begin(step, context, runs, span);
          // A skipped step did not start: it has only its step.skipped, and
          // its span ends at once, without failing.
          if (!runs) {
            this.events.emit('step.skipped', { type: step.getType() });
            span.end();
            return { kind: 'skipped' };
          }
          this.events.emit('step.started', { type: step.getType(), ...begun.fields });
          const output = this.capturing(step, span);
          output.outcome = storable(await step.run(context, this, begun));
          outcome = this.checked(step, output.outcome, id);
          output.outcome = outcome;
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
          this.events.emit('step.failed', () => ({ error: errorData(error), duration, ...item }));
          await this.trace(step, context, undefined, span);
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
        await this.trace(step, context, outcome, span);
        span.end();
        return outcome;
      });
    });
  }

  runPart(step: IStep, context: StepContext, owner: string): Promise<StepOutcome> {
    return this.part(step, context, owner);
  }

  runItem(step: IStep, context: StepContext, owner: string, item: StepItem): Promise<StepOutcome> {
    return inScope(this.context, { stepId: owner, index: item.index }, undefined, () =>
      this.showing(item, async (): Promise<StepOutcome> => {
        try {
          return await this.part(step, context, owner, item.index);
        } catch (thrown) {
          // A part gives every failure as the owner's.
          const failure = thrown instanceof StepFailure ? thrown : new StepFailure(owner, thrown);
          throw new StepFailure(failure.step, failure.error, failure.values, { step: owner, index: item.index });
        }
      }),
    );
  }

  async runBlock<T>(block: StepBlock, fn: () => Promise<T>): Promise<T> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return fn();
    }
    const named = this.nameOf(block, () => blockSpan(block.type, block.id, { source: block.source }));
    const span = this.telemetry.startSpan(named.name, { attributes: named.attributes });
    try {
      return await span.run(fn);
    } catch (thrown) {
      // A step's failure goes on as the failure of the step that holds it,
      // but the span fails with the step's own error, as the step's does.
      span.fail(thrown instanceof StepFailure ? thrown.error : thrown);
      throw thrown;
    } finally {
      span.end();
    }
  }

  // Runs a step as a part of the one that holds it, `owner`, in a span of its
  // own, which says the index of the item it runs for, if any.
  private part(step: IStep, context: StepContext, owner: string, index?: number): Promise<StepOutcome> {
    return inScope(this.context, { stepId: owner }, step.getLogLevel?.(), async (): Promise<StepOutcome> => {
      // While telemetry is off, nothing is built for it (OBS-006).
      const span = this.telemetry.enabled
        ? this.startSpan(step, { 'tessere.step.id': owner, 'tessere.step.index': index })
        : NOOP_SPAN;
      return span.run(async (): Promise<StepOutcome> => {
        let outcome: StepOutcome;
        try {
          const runs = await this.holds(step, context, owner, span);
          const begun = await this.begin(step, context, runs, span);
          if (!runs) {
            span.end();
            return { kind: 'skipped' };
          }
          const output = this.capturing(step, span);
          output.outcome = storable(await step.run(context, this, begun));
          outcome = this.checked(step, output.outcome, owner);
          output.outcome = outcome;
        } catch (thrown) {
          // The step's failure is reported where the step is, once, and goes
          // on as the failure of the step that holds it, which has the id.
          if (!(thrown instanceof StepFailure) && this.debug.enabled) {
            await this.debug.point({
              name: 'failure',
              source: step.getSource?.(),
              values: this.shown(context),
              error: thrown,
            });
          }
          span.fail(thrown instanceof StepFailure ? thrown.error : thrown);
          await this.trace(step, context, undefined, span);
          span.end();
          throw thrown instanceof StepFailure ? thrown : new StepFailure(owner, thrown);
        }
        if (outcome.kind === 'halt' && span.isRecording()) {
          span.setAttributes({ 'tessere.step.halted': true });
        }
        await this.trace(step, context, outcome, span);
        span.end();
        return outcome;
      });
    });
  }

  // What a step gave, which its span captures when it ends, if the operator
  // captures outputs and it qualifies (OBS-014): the value as the step gave
  // it, until it is checked against its Result, so that a value its Result
  // refused is captured too, then as checked. Masked as step.completed masks
  // it, with what a schema marks sensitive shown as ‹sensitive› (OBS-015).
  // Nothing is kept while outputs aren't captured, or the span isn't
  // recording.
  private capturing(step: IStep, span: ISpan): { outcome: StepOutcome | undefined } {
    const output: { outcome: StepOutcome | undefined } = { outcome: undefined };
    if (captures(this.telemetry, 'outputs') && span.isRecording()) {
      capture(span, 'outputs', () => {
        const shown = output.outcome === undefined ? undefined : this.output(step, output.outcome);
        return shown === undefined ? {} : { 'tessere.output': shown.value };
      });
    }
    return output;
  }

  // A step's output, as a span captures it: a halt's result by the
  // workflow's Result, a value by the step's Result and the Result of what
  // it calls, each sensitive value as ‹sensitive›, and a part of another
  // shape than its schema expects, as a value it refused may have, whole
  // where the schema marks a part of it sensitive. Nothing for a step that
  // gave none.
  private output(step: IStep, outcome: StepOutcome): { value: unknown } | undefined {
    const mask = { mask: SENSITIVE_MASK, strict: true };
    if (outcome.kind === 'halt') {
      return { value: redact(this.result, outcome.result, mask) };
    }
    if (outcome.kind === 'value') {
      return { value: redact(step.getResult?.(), redact(step.getCalledResult?.(), outcome.value, mask), mask) };
    }
    return undefined;
  }

  // Gives a step's span the values its Telemetry names (OBS-013), once it
  // has run, or failed, in its scope: its own value under its id, if it has
  // one and gave one, as the steps after it read it. Only while the span is
  // recording.
  private async trace(step: IStep, context: StepContext, outcome: StepOutcome | undefined, span: ISpan) {
    const map = step.getTraced?.();
    if (this.traced === undefined || map === undefined || !span.isRecording()) {
      return;
    }
    const id = step.getId();
    const own = outcome === undefined || id === '' ? undefined : storedValue(step, outcome);
    const named = this.nameOf(step, () => blockSpan(step.getType(), id, { source: step.getSource?.() }));
    await this.traced.record(
      span,
      { key: step, type: step.getType(), id, name: named.name, traced: map, step },
      own === undefined ? context : { ...context, state: { ...context.state, [id]: own.value } },
    );
  }

  // Whether a step is to run: it has no condition, or its condition gives
  // `true`, which its span says (OBS-011), and captures what it read, or
  // what an assertion the step evaluates itself reads, when the span ends,
  // if the operator captures conditions and the span qualifies (OBS-014):
  // also when the condition fails. `id` names the step in the error.
  private async holds(step: IStep, context: StepContext, id: string, span: ISpan): Promise<boolean> {
    const resolver = step.getCondition?.() ?? step.getAssertion?.();
    if (resolver !== undefined && captures(this.telemetry, 'conditions')) {
      captureConditionReads(this.telemetry, span, resolver, context, this.readsMask(step));
    }
    const held = await condition(step, context, id);
    if (held === undefined) {
      return true;
    }
    if (span.isRecording()) {
      span.setAttributes({ 'tessere.condition': held });
    }
    return held;
  }

  // What a step chooses before it starts, once its condition holds, which its
  // span says, and its point, which comes once its condition is known
  // (DBG-011).
  private async begin(step: IStep, context: StepContext, runs: boolean, span: ISpan): Promise<StepStart> {
    const begun: StepStart = runs ? ((await step.start?.(context)) ?? {}) : {};
    if (begun.fields !== undefined && span.isRecording()) {
      span.setAttributes(chosen(begun.fields));
    }
    // The value a switch switched on, which only its span captures, when it
    // ends, if the operator captures conditions and it qualifies (OBS-014),
    // masked by what its expression reads. Nothing is kept otherwise.
    const { switched } = begun;
    if (switched !== undefined && captures(this.telemetry, 'conditions') && span.isRecording()) {
      capture(span, 'conditions', () => ({
        [SWITCH_VALUE]: readValue(switched.by, switched.value, this.readsMask(step)),
      }));
    }
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'step',
        source: step.getSource?.(),
        values: { ...this.shown(context), ...begun.values },
        ...(runs ? {} : { note: 'skipped: its condition is false' }),
      });
    }
    return begun;
  }

  // The mask of what a step's expressions read, as its span captures it
  // under conditions: as its Telemetry values are masked, ‹sensitive› where a
  // schema marks what they read sensitive (OBS-015). None without the
  // workflow's Telemetry values, which know its schemas.
  private readsMask(step: IStep): ReadsMask | undefined {
    return this.traced?.readsMask(step);
  }

  // The span of a step, beneath the current one, named as the script writes
  // the step, with where it is written, the workflow it runs in, and
  // `attributes` (OBS-011).
  private startSpan(step: IStep, attributes: TelemetryAttributes): ISpan {
    const named = this.nameOf(step, () => blockSpan(step.getType(), step.getId(), { source: step.getSource?.() }));
    return this.telemetry.startSpan(named.name, {
      attributes: { ...named.attributes, ...attributes, 'tessere.workflow.id': this.context.scope().workflowId },
    });
  }

  // The name and attributes of the span of a step, or of a block a step
  // runs: those kept for it, else those `build` gives, which are kept.
  private nameOf(block: object, build: () => BlockSpan): BlockSpan {
    let named = this.named.get(block);
    if (named === undefined) {
      named = build();
      this.named.set(block, named);
    }
    return named;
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
 * What a step's condition gives: `true` for the step to run, `false` to skip
 * it, and undefined for a step without one. `id` names the step in the error.
 *
 * @throws StepConditionError if the condition gives anything but a boolean.
 */
async function condition(step: IStep, context: StepContext, id: string): Promise<boolean | undefined> {
  const resolver = step.getCondition?.();
  if (resolver === undefined) {
    return undefined;
  }
  const value = await resolver.resolve(context);
  if (typeof value !== 'boolean') {
    throw new StepConditionError(id, value);
  }
  return value;
}

// What a step chose before it started, as its span says it: each of its
// fields as `tessere.step.<name>`, such as the `case` a switch takes.
function chosen(fields: Readonly<Record<string, string>>): TelemetryAttributes {
  return Object.fromEntries(Object.entries(fields).map(([name, value]) => [`tessere.step.${name}`, value]));
}
