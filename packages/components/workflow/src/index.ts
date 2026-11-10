import type {
  Config,
  ILogger,
  IWorkflow,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import { DomainError, WorkflowParamsError } from '@tessere/core';
import type { IStep, StepContext } from './Context';
import type { Field } from './Field';
import { State } from './State';

export type { IStep, StepContext, StepOutcome } from './Context';
export { Field } from './Field';
export type { FieldType } from './Field';
export {
  State,
  StateError,
  StateDuplicateError,
  StateNotFoundError,
} from './State';
export type { IWorkflowState, WorkflowSnapshot } from './State';
export { AbstractStep } from './Step/AbstractStep';
export { ConnectorStep } from './Step/ConnectorStep';
export { DataStep } from './Step/DataStep';
export { HaltStep } from './Step/HaltStep';
export { WorkflowStep } from './Step/WorkflowStep';

/** A workflow produced a result that does not match its `Result` (WF-008). */
export class WorkflowResultError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_RESULT';

  constructor(
    workflowId: string,
    readonly problems: readonly string[],
  ) {
    super(
      `The result of workflow '${workflowId}' is not valid: ${problems.join('; ')}`,
    );
    this.name = 'WorkflowResultError';
  }
}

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
    if (!outcome.ok) problems.push(outcome.problem);
    else if (outcome.value !== undefined)
      checked[field.getId()] = outcome.value;
  }
  return { value: checked, problems };
}

/**
 * The standard workflow (WF-001): runs its steps in order, each with
 * `config`, `params` and `state` in its context, and returns the value of the
 * last step that ran as its result.
 */
export class Workflow implements IWorkflow {
  private readonly params: readonly Field[];
  private readonly result: readonly Field[] | undefined;

  /**
   * @param params Undefined for a workflow without parameters.
   * @param result Undefined to leave the result unchecked.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    params: readonly Field[] | undefined,
    result: readonly Field[] | undefined,
    private readonly steps: readonly IStep[],
    private readonly logger: ILogger,
  ) {
    this.params = params ?? [];
    this.result = result;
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
    // its own response, such as a 400 from an HTTP listener.
    const { value: params, problems } = checkFields(
      request,
      this.params,
      'The parameters',
    );
    if (problems.length > 0) {
      throw new WorkflowParamsError(this.id, problems);
    }

    // Run the steps in order. Each step's value is stored in the state under
    // the step's id, so that later steps can read it as `state.<id>`. A halt
    // step ends the workflow with its own result.
    const state = new State(this.id);
    let result: unknown = null;
    for (const step of this.steps) {
      const context: StepContext = {
        config,
        params,
        state: state.getValue() as Record<string, unknown>,
      };
      this.logger.debug('The step started', {
        workflow: this.id,
        step: step.getId(),
      });
      const outcome = await step.run(context);
      if (outcome.kind === 'halt') {
        this.logger.debug('The step ended the workflow', {
          workflow: this.id,
          step: step.getId(),
        });
        result = outcome.result;
        break;
      }
      const stepState = new State(step.getId());
      stepState.setValue(outcome.value);
      state.addState(stepState);
      result = outcome.value;
    }

    // The result is the last value, checked against `Result` if the workflow
    // declares one.
    if (this.result !== undefined) {
      const checked = checkFields(result, this.result, 'The result');
      if (checked.problems.length > 0) {
        throw new WorkflowResultError(this.id, checked.problems);
      }
      return checked.value;
    }
    return result;
  }
}
