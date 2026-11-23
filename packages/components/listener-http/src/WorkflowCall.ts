import type { ExpressionContext, IResolver, ProgressOptions, WorkflowRequest } from '@tessere/core';

/**
 * A handler's call of a workflow, with the parameters to pass it (LSN-008):
 * the script type `HttpListener/Handler/Workflow`, written
 * `Workflow(@my-workflow)`, with its `params` below it. It is not the workflow itself.
 */
export class WorkflowCall {
  /** What the call starts, which also names the value its result is kept as. */
  readonly kind: 'workflow' | 'agent' = 'workflow';

  /**
   * @param workflowId The id of the workflow it calls, from `Workflow(@id)`.
   * @param params Produces the parameters from the execution's values.
   *   Undefined for none.
   * @param stream What a client that asks for server-sent events sees of the
   *   run. Undefined for a call that does not stream.
   */
  constructor(
    private readonly workflowId: string,
    private readonly params: IResolver | undefined,
    private readonly stream?: ProgressOptions,
  ) {}

  getWorkflowId(): string {
    return this.workflowId;
  }

  /** How the call streams. Undefined for a call that does not. */
  getStream(): ProgressOptions | undefined {
    return this.stream;
  }

  /** @param context The execution's values. */
  async getParams(context: ExpressionContext): Promise<WorkflowRequest | undefined> {
    return this.params === undefined ? undefined : ((await this.params.resolve(context)) as WorkflowRequest);
  }
}

/**
 * A handler's call of an agent: the script type `HttpListener/Handler/Agent`,
 * written `Agent(@my-agent)`, with its `params` below it. The listener starts it as it
 * does a workflow, and keeps its result as `agent`.
 */
export class AgentCall extends WorkflowCall {
  override readonly kind = 'agent';
}
