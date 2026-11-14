import type {
  Config,
  IEventEmitter,
  ILogContextStore,
  IWorkflow,
  LogContext,
  LogLevel,
  LogLevelName,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import { DomainError, parseLogLevel, WorkflowParamsError } from '@tessere/core';
import type { IStep, StepContext, StepOutcome } from './Context';
import type { Field } from './Field';
import { State } from './State';

export type { IStep, StepContext, StepOutcome } from './Context';
export { Field } from './Field';
export type { FieldType } from './Field';
export { State, StateError, StateDuplicateError, StateNotFoundError } from './State';
export type { IWorkflowState, WorkflowSnapshot } from './State';
export { AbstractStep } from './Step/AbstractStep';
export { ConnectorStep } from './Step/ConnectorStep';
export { DataStep } from './Step/DataStep';
export { HaltStep } from './Step/HaltStep';
export { LogStep } from './Step/LogStep';
export type { LogStepEvent } from './Step/LogStep';
export { WorkflowStep } from './Step/WorkflowStep';

/** A workflow produced a result that does not match its `Result` (WF-008). */
export class WorkflowResultError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_RESULT';

  constructor(
    workflowId: string,
    readonly problems: readonly string[],
  ) {
    super(`The result of workflow '${workflowId}' is not valid: ${problems.join('; ')}`);
    this.name = 'WorkflowResultError';
  }
}

/** The events a workflow emits, for itself and for each of its steps (WF-041). */
export type WorkflowEvent =
  'workflow.started' | 'workflow.completed' | 'workflow.failed' | 'step.started' | 'step.completed' | 'step.failed';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Checks an object against fields, and gives the object with defaults applied,
// or the problems found.
function checkFields(
  value: unknown,
  fields: readonly Field[],
  what: string,
): { value: Record<string, unknown>; problems: string[] } {
  if (!isRecord(value)) {
    return { value: {}, problems: [`${what} must be an object`] };
  }
  const known = new Set(fields.map((field) => field.getId()));
  const problems = Object.keys(value)
    .filter((key) => !known.has(key))
    .map((key) => `'${key}' is not declared`);
  const checked: Record<string, unknown> = {};
  for (const field of fields) {
    const outcome = field.check(value[field.getId()]);
    if (!outcome.ok) {
      problems.push(outcome.problem);
    } else if (outcome.value !== undefined) {
      checked[field.getId()] = outcome.value;
    }
  }
  return { value: checked, problems };
}

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// An error as event data: its code, for one that has one (CORE-004), and its
// message.
function errorData(error: unknown): { code?: string; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? { code, message } : { message };
}

// The log context of a workflow or a step: its id, and its `logLevel` if it
// sets one. A level that is not set is left out, so that the enclosing one
// still applies (LOG-014).
function contextOf(ids: LogContext, logLevel: LogLevel | undefined): LogContext {
  return logLevel === undefined ? ids : { ...ids, logLevel };
}

// A step that failed, so that the workflow can report which one. The workflow
// rethrows the step's own error.
class StepFailure extends Error {
  constructor(
    readonly step: string,
    readonly error: unknown,
  ) {
    super(`The step '${step}' failed`, { cause: error });
  }
}

/**
 * The standard workflow (WF-001): runs its steps in order, each with
 * `config`, `params` and `state` in its context, and returns the value of the
 * last step that ran as its result.
 *
 * It runs inside a log context with its id, and each step inside one with the
 * step's id (LOG-007), and with the `logLevel` of the workflow or the step if
 * it sets one (LOG-014). It emits the events of the workflow and of each step
 * (WF-041), so that step types need not.
 */
export class Workflow implements IWorkflow {
  private readonly params: readonly Field[];
  private readonly result: readonly Field[] | undefined;
  private readonly logLevel: LogLevel | undefined;

  /**
   * @param params Undefined for a workflow without parameters.
   * @param result Undefined to leave the result unchecked.
   * @param logLevel The workflow's `logLevel` attribute (LOG-014). Undefined to
   *   keep the level of the app log.
   * @throws Error if `logLevel` is not a level.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    params: readonly Field[] | undefined,
    result: readonly Field[] | undefined,
    private readonly steps: readonly IStep[],
    private readonly contextStore: ILogContextStore,
    private readonly events: IEventEmitter<WorkflowEvent>,
    logLevel?: LogLevelName,
  ) {
    this.params = params ?? [];
    this.result = result;
    this.logLevel = logLevel === undefined ? undefined : parseLogLevel(logLevel);
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSteps(): readonly IStep[] {
    return this.steps;
  }

  async run(request: WorkflowRequest, config: Config): Promise<WorkflowResult> {
    // Check the parameters against `Params`. The caller turns the error into
    // its own response, such as a 400 from an HTTP listener. The workflow has
    // not started, so it emits nothing.
    const { value: params, problems } = checkFields(request, this.params, 'The parameters');
    if (problems.length > 0) {
      throw new WorkflowParamsError(this.id, problems);
    }

    // A workflow that a step runs has steps of its own: the caller's step is
    // not one of them, so its records name none until one of its own runs.
    return this.contextStore.run(contextOf({ workflowId: this.id, stepId: undefined }, this.logLevel), async () => {
      const start = performance.now();
      this.events.emit('workflow.started', () => ({ params }));
      try {
        const result = await this.runSteps(params, config);
        this.events.emit('workflow.completed', () => ({ result, duration: since(start) }));
        return result;
      } catch (thrown) {
        const failure = thrown instanceof StepFailure ? thrown : undefined;
        const error = failure === undefined ? thrown : failure.error;
        const duration = since(start);
        this.events.emit('workflow.failed', () => ({
          ...(failure === undefined ? {} : { step: failure.step }),
          error: errorData(error),
          duration,
        }));
        throw error;
      }
    });
  }

  // Runs the steps in order. Each step's value is stored in the state under
  // the step's id, so that later steps can read it as `state.<id>`. A halt
  // step ends the workflow with its own result. The result is the last value,
  // checked against `Result` if the workflow declares one.
  private async runSteps(params: Record<string, unknown>, config: Config): Promise<WorkflowResult> {
    const state = new State(this.id);
    let result: unknown = null;
    for (const step of this.steps) {
      const context: StepContext = {
        config,
        params,
        state: state.getValue() as Record<string, unknown>,
      };
      const outcome = await this.runStep(step, context);
      if (outcome.kind === 'halt') {
        result = outcome.result;
        break;
      }
      if (outcome.kind === 'value') {
        const stepState = new State(step.getId());
        stepState.setValue(outcome.value);
        state.addState(stepState);
        result = outcome.value;
      }
    }

    if (this.result !== undefined) {
      const checked = checkFields(result, this.result, 'The result');
      if (checked.problems.length > 0) {
        throw new WorkflowResultError(this.id, checked.problems);
      }
      return checked.value;
    }
    return result;
  }

  // Runs one step in its own log context, between its events.
  private runStep(step: IStep, context: StepContext): Promise<StepOutcome> {
    const id = step.getId();
    return this.contextStore.run(contextOf({ stepId: id }, step.getLogLevel?.()), async () => {
      const start = performance.now();
      this.events.emit('step.started', { type: step.getType() });
      let outcome: StepOutcome;
      try {
        outcome = await step.run(context);
      } catch (error) {
        const duration = since(start);
        this.events.emit('step.failed', () => ({ error: errorData(error), duration }));
        throw new StepFailure(id, error);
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
}
