import type { IResolver, IWorkflow, LogLevelName, ParamsProblem, WorkflowRequest } from '@tessere/core';
import { DomainError, WorkflowParamsError } from '@tessere/core';
import type { StepContext, StepOutcome, StepResultSpec } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'WorkflowStep';

/**
 * A workflow step gave the workflow it runs parameters that it rejects. The
 * calling workflow's script is at fault, not its caller: unlike a
 * `WorkflowParamsError`, a listener does not answer it as a rejected request.
 */
export class WorkflowStepParamsError extends DomainError {
  readonly code = 'WORKFLOW_STEP_INVALID_PARAMS';

  /** The problems the other workflow found. */
  readonly problems: readonly ParamsProblem[];

  constructor(
    readonly stepId: string,
    readonly workflowId: string,
    cause: WorkflowParamsError,
  ) {
    super(`The step '${stepId}' gave workflow '${workflowId}' parameters it rejects: ${cause.message}`, { cause });
    this.name = 'WorkflowStepParamsError';
    this.problems = cause.problems;
  }
}

/** Runs another workflow, a sub-workflow (WF-005), and stores its result under the step's id. */
export class WorkflowStep extends AbstractStep {
  /** @param params Produces the other workflow's parameters. */
  constructor(
    id: string,
    description: string | undefined,
    private readonly workflow: IWorkflow,
    private readonly params: IResolver | undefined,
    result?: StepResultSpec,
    condition?: IResolver,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, { description, result, condition, logLevel });
  }

  /** @throws WorkflowStepParamsError if the other workflow rejects its parameters. */
  async run(context: StepContext): Promise<StepOutcome> {
    const params = this.params === undefined ? {} : ((await this.params.resolve(context)) as WorkflowRequest);
    try {
      return { kind: 'value', value: await this.workflow.run(params, context.config) };
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        throw new WorkflowStepParamsError(this.id, this.workflow.getId(), error);
      }
      throw error;
    }
  }
}
