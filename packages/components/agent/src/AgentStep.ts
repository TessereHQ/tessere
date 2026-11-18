import type { IResolver, IWorkflow, LogLevelName, WorkflowRequest } from '@tessere/core';
import { AbstractStep } from '@tessere/workflow';
import type { StepContext, StepOutcome } from '@tessere/workflow';

export const TYPE = 'AgentStep';

/** Runs an agent in a workflow, and stores its result under the step's id (AGT-020). */
export class AgentStep extends AbstractStep {
  /** @param params Produces the agent's parameters. Undefined for none. */
  constructor(
    id: string,
    description: string | undefined,
    private readonly agent: IWorkflow,
    private readonly params: IResolver | undefined,
    logLevel?: LogLevelName,
  ) {
    super(id, TYPE, description, logLevel);
  }

  async run(context: StepContext): Promise<StepOutcome> {
    const params = this.params === undefined ? {} : ((await this.params.resolve(context)) as WorkflowRequest);
    return { kind: 'value', value: await this.agent.run(params, context.config) };
  }
}
