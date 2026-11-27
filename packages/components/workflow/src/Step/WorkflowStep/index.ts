import type { IResolver, IWorkflow, LogLevelName, ParamsProblem, Schema, WorkflowRequest } from '@tessere/core';
import { DomainError, WorkflowParamsError } from '@tessere/core';
import type { StepContext, StepOutcome, StepResultSpec } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'WorkflowStep';

/**
 * A step gave the workflow, or the agent, it runs parameters that it rejects.
 * The calling workflow's script is at fault, not its caller: unlike a
 * `WorkflowParamsError`, a listener does not answer it as a rejected request.
 */
export class WorkflowStepParamsError extends DomainError {
  readonly code = 'WORKFLOW_STEP_INVALID_PARAMS';

  /** The problems the other workflow, or the agent, found. */
  readonly problems: readonly ParamsProblem[];

  /**
   * @param workflowId The id of what the step runs.
   * @param what What the step runs, for the message: a `workflow`, or an
   *   `agent` for an agent step.
   */
  constructor(
    readonly stepId: string,
    readonly workflowId: string,
    cause: WorkflowParamsError,
    what: 'workflow' | 'agent' = 'workflow',
  ) {
    super(`The step '${stepId}' gave ${what} '${workflowId}' parameters it rejects: ${cause.message}`, { cause });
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

  /** The other workflow's `Result`, which says what of the step's value is sensitive. */
  getCalledResult(): Schema | undefined {
    return this.workflow.getSignature().result;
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
