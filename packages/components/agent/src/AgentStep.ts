import type {
  IResolver,
  IWorkflow,
  LogLevelName,
  Schema,
  SourceLocation,
  WorkflowRequest,
  WorkflowSignature,
} from '@tessere/core';
import { WorkflowParamsError } from '@tessere/core';
import { AbstractStep, WorkflowStepParamsError } from '@tessere/workflow';
import type { StepContext, StepOutcome, StepResultSpec } from '@tessere/workflow';

export const TYPE = 'AgentStep';

/** Runs an agent in a workflow, and stores its result under the step's id (AGT-020). */
export class AgentStep extends AbstractStep {
  /**
   * @param params Produces the agent's parameters. Undefined for none.
   * @param traced Its `Telemetry`: values, by name, that the step's span
   *   records once it is done (OBS-013), which the workflow's runner evaluates, with the step's
   *   value under its id, as the steps after it read it. Undefined for none.
   */
  constructor(
    id: string,
    description: string | undefined,
    private readonly agent: IWorkflow,
    private readonly params: IResolver | undefined,
    result?: StepResultSpec,
    condition?: IResolver,
    logLevel?: LogLevelName,
    source?: SourceLocation,
    traced?: Readonly<Record<string, IResolver>>,
  ) {
    super(id, TYPE, { description, result, condition, traced, logLevel, source });
  }

  /** The agent's `Result`, which says what of the step's value is sensitive. */
  getCalledResult(): Schema | undefined {
    return this.agent.getSignature().result;
  }

  /** The agent's signature, which says whether it holds anything sensitive. */
  getCalledSignature(): WorkflowSignature {
    return this.agent.getSignature();
  }

  /**
   * @throws WorkflowStepParamsError if the agent rejects its parameters: the
   *   script gave them, so the workflow fails, as for a workflow step.
   */
  async run(context: StepContext): Promise<StepOutcome> {
    const params = this.params === undefined ? {} : ((await this.params.resolve(context)) as WorkflowRequest);
    try {
      return { kind: 'value', value: await this.agent.run(params, context.config) };
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        throw new WorkflowStepParamsError(this.id, this.agent.getId(), error, 'agent');
      }
      throw error;
    }
  }
}
