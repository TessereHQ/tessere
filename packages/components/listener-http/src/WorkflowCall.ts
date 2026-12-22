import type {
  ExpressionContext,
  IResolver,
  IWorkflow,
  ProgressOptions,
  SourceLocation,
  WorkflowRequest,
} from '@tessere/core';

/** What a call may take besides the id of the workflow or agent it calls. */
export type WorkflowCallOptions = {
  /** Produces the parameters from the execution's values. Undefined for none. */
  params?: IResolver | undefined;
  /**
   * What a client that asks for server-sent events sees of the run.
   * Undefined for a call that does not stream.
   */
  stream?: ProgressOptions | undefined;
  /** Where the call is written, `$source`, at which its debug point is (DBG-011). Undefined for one written in code. */
  source?: SourceLocation | undefined;
  /**
   * What it calls, `$target`, whose `Result` says what of its result a
   * route's `traced` map masks (OBS-013). Undefined for a call written in
   * code without it, whose result nothing masks.
   */
  target?: IWorkflow | undefined;
};

/**
 * A handler's call of a workflow, with the parameters to pass it (LSN-008):
 * the script type `HttpListener/Handler/Workflow`, written
 * `Workflow(@my-workflow)`, with its `params` below it. It is not the workflow itself.
 */
export class WorkflowCall {
  /** What the call starts, which also names the value its result is kept as. */
  readonly kind: 'workflow' | 'agent' = 'workflow';

  private readonly params: IResolver | undefined;
  private readonly stream: ProgressOptions | undefined;
  private readonly source: SourceLocation | undefined;
  private readonly target: IWorkflow | undefined;

  /** @param workflowId The id of the workflow it calls, from `Workflow(@id)`. */
  constructor(
    private readonly workflowId: string,
    options: WorkflowCallOptions = {},
  ) {
    this.params = options.params;
    this.stream = options.stream;
    this.source = options.source;
    this.target = options.target;
  }

  /** What it calls. Undefined for a call written in code without it. */
  getTarget(): IWorkflow | undefined {
    return this.target;
  }

  /** Where the call is written. Undefined for one written in code. */
  getSource(): SourceLocation | undefined {
    return this.source;
  }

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
