import type { Config } from '.';
import { DomainError } from './Error';
import type { Schema, SchemaFormats } from './Schema';

/**
 * The parameters a workflow is started with (WF-002): its only input, by the
 * id of each declared parameter.
 */
export type WorkflowRequest = Record<string, unknown> | string | number | boolean | null;

/** What a workflow returns when it finishes, as its result declares (WF-008). */
export type WorkflowResult = unknown;

/**
 * What a workflow says about itself to the components that call it, such as
 * an agent that offers it to a model as a tool, or a listener that lists it
 * as one: its id, its description, and the schemas of its parameters and its
 * result (WF-002, WF-008). A schema that is undefined is not declared.
 */
export type WorkflowSignature = {
  readonly id: string;
  readonly description?: string | undefined;
  readonly params?: Schema | undefined;
  readonly result?: Schema | undefined;
  /**
   * The formats of the distribution that the schemas may name, so that a
   * caller can describe them, such as in the JSON Schema it exports
   * (SCH-040). Undefined for the built-in formats only.
   */
  readonly formats?: SchemaFormats | undefined;
  /**
   * Whether a schema of the workflow marks a value `sensitive`: its
   * `Params`, its `Result`, or one of the values it holds while it runs,
   * such as a step's, which a part of its result that `result` doesn't
   * describe, of type `any`, may hold a copy of (OBS-013); for an agent,
   * also a value that a workflow or an agent among its tools holds, which
   * its answer may repeat. Undefined where only `params` and `result` say,
   * as for one written in code without it.
   */
  readonly holdsSensitive?: boolean | undefined;
};

/**
 * What is wrong with a workflow's parameters: a problem its schema finds
 * (SCH-030), or a rule of its `Params` that doesn't hold (WF-045), as
 * `{ rule, path?, error }`, whose `error` is the script's own.
 */
export type ParamsProblem = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A problem as a sentence: its message, or its error's, or else as JSON.
function sentenceOf(problem: ParamsProblem): string {
  const { message, error } = problem;
  if (typeof message === 'string') {
    return message;
  }
  return isRecord(error) && typeof error.message === 'string' ? error.message : JSON.stringify(problem);
}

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
   * @param config The service's global config, which every expression in the
   *   workflow reads as `config` (DSL-103).
   * @throws WorkflowParamsError if the parameters are not valid (WF-002).
   */
  run(params: WorkflowRequest, config: Config): Promise<WorkflowResult>;
}

/**
 * The parameters a workflow was started with are not valid (WF-002). Those a
 * listener maps from an event are a mistake in the script, not in the event,
 * which the listener reports as a failure of the script (LSN-009).
 */
export class WorkflowParamsError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_PARAMS';

  /**
   * @param problems What is wrong: the problems the schema finds, or the
   *   errors of the rules that don't hold, never both.
   */
  constructor(
    workflowId: string,
    readonly problems: readonly ParamsProblem[],
  ) {
    super(`The parameters of workflow '${workflowId}' are not valid: ${problems.map(sentenceOf).join('; ')}`);
    this.name = 'WorkflowParamsError';
  }
}
