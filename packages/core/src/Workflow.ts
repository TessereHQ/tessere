import type { Config } from '.';
import { DomainError } from './Error';

/**
 * The parameters a workflow is started with (WF-002): its only input, by the
 * id of each declared parameter.
 */
export type WorkflowRequest =
  Record<string, unknown> | string | number | boolean | null;

/** What a workflow returns when it finishes, as its result declares (WF-008). */
export type WorkflowResult = unknown;

/**
 * A WorkflowResolver runs a workflow, given its id and parameters, and returns
 * its result (CORE-009). Listeners use it to start workflows.
 *
 * @throws WorkflowParamsError if the parameters are not valid.
 */
export type WorkflowResolver = (
  workflowId: string,
  request: WorkflowRequest,
) => Promise<WorkflowResult>;

/**
 * A workflow (WF-001). How it runs its steps is up to the workflow component;
 * Core defines only how it is started and what it returns.
 */
export interface IWorkflow {
  getId(): string;
  getDescription(): string | undefined;
  /**
   * Runs the workflow once.
   *
   * @param config The project's global config, which every expression in the
   *   workflow reads as `config` (DSL-103).
   * @throws WorkflowParamsError if the parameters are not valid (WF-002).
   */
  run(params: WorkflowRequest, config: Config): Promise<WorkflowResult>;
}

/**
 * The parameters a workflow was started with are not valid (WF-002). A listener
 * rejects the event that produced them, as LSN-009 requires.
 */
export class WorkflowParamsError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_PARAMS';

  /** @param problems One message for each invalid parameter. */
  constructor(
    workflowId: string,
    readonly problems: readonly string[],
  ) {
    super(
      `The parameters of workflow '${workflowId}' are not valid: ${problems.join('; ')}`,
    );
    this.name = 'WorkflowParamsError';
  }
}
