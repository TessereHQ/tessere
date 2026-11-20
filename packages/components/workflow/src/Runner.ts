import type { ExecutionScope, IEventEmitter, IExecutionContext, LogLevel } from '@tessere/core';
import { APP_LOG_LEVEL } from '@tessere/core';
import type { IStep, IStepRunner, StepContext, StepOutcome, StepsOutcome } from './Context';
import { State, StateDuplicateError } from './State';

/** The events a workflow emits, for itself and for each of its steps (WF-041). */
export type WorkflowEvent =
  'workflow.started' | 'workflow.completed' | 'workflow.failed' | 'step.started' | 'step.completed' | 'step.failed';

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

/**
 * A step that failed, so that the workflow can report which one. The workflow
 * rethrows the step's own error.
 */
export class StepFailure extends Error {
  constructor(
    readonly step: string,
    readonly error: unknown,
  ) {
    super(`The step '${step}' failed`, { cause: error });
  }
}

/**
 * Runs the steps of a workflow, and the steps they hold, each in its own scope
 * and between its events, so that step types need not.
 */
export class StepRunner implements IStepRunner {
  constructor(
    private readonly context: IExecutionContext,
    private readonly events: IEventEmitter<WorkflowEvent>,
  ) {}

  runStep(step: IStep, context: StepContext): Promise<StepOutcome> {
    const id = step.getId();
    return inScope(this.context, { stepId: id }, step.getLogLevel?.(), async () => {
      const start = performance.now();
      this.events.emit('step.started', { type: step.getType() });
      let outcome: StepOutcome;
      try {
        outcome = await step.run(context, this);
      } catch (thrown) {
        // A step inside this one failed: this one fails too, but the failure
        // names the inner step, which is where the error is.
        const error = thrown instanceof StepFailure ? thrown.error : thrown;
        const duration = since(start);
        this.events.emit('step.failed', () => ({ error: errorData(error), duration }));
        throw thrown instanceof StepFailure ? thrown : new StepFailure(id, thrown);
      }
      const duration = since(start);
      this.events.emit('step.completed', () => {
        if (outcome.kind === 'halt') {
          return { output: outcome.result, duration, halted: true };
        }
        if (outcome.kind === 'value') {
          return { output: outcome.value, duration };
        }
        return { duration };
      });
      return outcome;
    });
  }

  // Each step's value is stored under the step's id, so that the steps after
  // it read it as `state.<id>`, besides the state they were given.
  async runSteps(steps: readonly IStep[], context: StepContext): Promise<StepsOutcome> {
    const values = new State('steps');
    const given = Object.keys(context.state).length > 0;
    let last: unknown = null;
    for (const step of steps) {
      const own = values.getValue() as Record<string, unknown>;
      const state = given ? { ...context.state, ...own } : own;
      const outcome = await this.runStep(step, { ...context, state });
      if (outcome.kind === 'halt') {
        return { kind: 'halt', result: outcome.result };
      }
      if (outcome.kind === 'value') {
        const id = step.getId();
        if (Object.hasOwn(context.state, id)) {
          throw new StateDuplicateError(id);
        }
        const stepState = new State(id);
        stepState.setValue(outcome.value);
        values.addState(stepState);
        last = outcome.value;
      }
    }
    return { kind: 'done', values: values.getValue() as Record<string, unknown>, last };
  }
}
