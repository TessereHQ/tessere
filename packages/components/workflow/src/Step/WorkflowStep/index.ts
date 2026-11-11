import type { IResolver, IWorkflow, LogLevelName, WorkflowRequest } from '@tessere/core';
import type { StepContext, StepOutcome } from '../../Context';
import { AbstractStep } from '../AbstractStep';

export const TYPE = 'WorkflowStep';

/**
 * Runs another workflow and stores its result under the step's id. Not in the
 * manifest yet, so scripts cannot use it.
 */
export class WorkflowStep extends AbstractStep {
  /** @param params Produces the other workflow's parameters. */
  constructor(
    id: string,
    description: string | undefined,
    private readonly workflow: IWorkflow,
    private readonly params: IResolver | undefined,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, description, logLevel);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const params = this.params === undefined ? {} : ((await this.params.resolve(context)) as WorkflowRequest);
    return {
      kind: 'value',
      value: await this.workflow.run(params, context.config),
    };
  }
}
