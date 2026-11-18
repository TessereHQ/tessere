import type { Config } from '.';
import { DomainError } from './Error';

/**
 * The parameters a workflow is started with (WF-002): its only input, by the
 * id of each declared parameter.
 */
export type WorkflowRequest = Record<string, unknown> | string | number | boolean | null;

/** What a workflow returns when it finishes, as its result declares (WF-008). */
export type WorkflowResult = unknown;

/** A JSON Schema, draft 2020-12, as a script writes it. */
export type JsonSchema = Readonly<Record<string, unknown>>;

/**
 * What a workflow says about itself to the components that call it, such as
 * an agent that offers it to a model as a tool, or a listener that lists it
 * as one: its id, its description, and the schemas of its parameters and its
 * result (WF-002, WF-008). A schema that is undefined is not declared.
 */
export type WorkflowSignature = {
  readonly id: string;
  readonly description?: string | undefined;
  readonly params?: JsonSchema | undefined;
  readonly result?: JsonSchema | undefined;
};

/**
 * A WorkflowResolver runs a workflow, given its id and parameters, and returns
 * its result (CORE-009). Listeners use it to start workflows.
 *
 * @throws WorkflowParamsError if the parameters are not valid.
 */
export type WorkflowResolver = (workflowId: string, request: WorkflowRequest) => Promise<WorkflowResult>;

/**
 * A workflow (WF-001). How it runs its steps is up to the workflow component;
 * Core defines only how it is started and what it returns.
 */
export interface IWorkflow {
  getId(): string;
  getDescription(): string | undefined;
  /** The workflow's id, description, and the schemas of its parameters and result. */
  getSignature(): WorkflowSignature;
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
    super(`The parameters of workflow '${workflowId}' are not valid: ${problems.join('; ')}`);
    this.name = 'WorkflowParamsError';
  }
}
