import type { ExpressionContext, IResolver, WorkflowRequest } from '@tessere/core';

/**
 * A handler's call of a workflow, with the parameters to pass it (LSN-008):
 * the script type `HttpListener/Handler/Workflow`, written
 * `Workflow(@my-workflow) { params = ... }`. It is not the workflow itself.
 */
export class WorkflowCall {
  /**
   * @param workflowId The id of the workflow it calls, from `Workflow(@id)`.
   * @param params Produces the parameters from the execution's values.
   *   Undefined for none.
   */
  constructor(
    private readonly workflowId: string,
    private readonly params: IResolver | undefined,
  ) {}

  getWorkflowId(): string {
    return this.workflowId;
  }

  /** @param context The execution's values. */
  async getParams(context: ExpressionContext): Promise<WorkflowRequest | undefined> {
    return this.params === undefined ? undefined : ((await this.params.resolve(context)) as WorkflowRequest);
  }
}
