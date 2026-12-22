import type { ExpressionContext, IResolver, IWorkflow, SourceLocation, WorkflowRequest } from '@tessere/core';

/**
 * A handler's call of a workflow, with the parameters to pass it (LSN-008):
 * the script type `SoapListener/Handler/Workflow`, written
 * `Workflow(@my-workflow)`, with its `params` below it. It is not the
 * workflow itself.
 */
export class WorkflowCall {
  /** What the call starts, which also names the value its result is kept as. */
  readonly kind: 'workflow' | 'agent' = 'workflow';

  /**
   * @param workflowId The id of the workflow it calls, from `Workflow(@id)`.
   * @param params Produces the parameters from the execution's values:
   *   `config`, `request`, `headers`, `httpHeaders`, `soap`, `security`,
   *   `addressing`, `client`, `session`, `vars`, and the `workflow` and
   *   `agent` of the handlers before it. Undefined for none.
   * @param source Where the call is written, which its debug point is at
   *   (`$source`).
   * @param target What it calls, `$target`, whose `Result` says what of its
   *   result a `traced` map masks (OBS-013). Undefined for a call written in
   *   code without it, whose result nothing masks.
   */
  constructor(
    private readonly workflowId: string,
    private readonly params: IResolver | undefined,
    private readonly source?: SourceLocation,
    private readonly target?: IWorkflow,
  ) {}

  /** What it calls. Undefined for a call written in code without it. */
  getTarget(): IWorkflow | undefined {
    return this.target;
  }

  getWorkflowId(): string {
    return this.workflowId;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /** @param context The execution's values. */
  async getParams(context: ExpressionContext): Promise<WorkflowRequest | undefined> {
    return this.params === undefined ? undefined : ((await this.params.resolve(context)) as WorkflowRequest);
  }
}

/**
 * A handler's call of an agent: the script type
 * `SoapListener/Handler/Agent`, written `Agent(@my-agent)`, with its `params`
 * below it. The listener starts it as it does a workflow, and keeps its
 * result as `agent`.
 */
export class AgentCall extends WorkflowCall {
  override readonly kind = 'agent';
}
