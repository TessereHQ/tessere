import type {
  Config,
  IEventEmitter,
  IExecutionContext,
  IResolver,
  IWorkflow,
  LogLevel,
  LogLevelName,
  Problem,
  Schema,
  SchemaFormats,
  WorkflowRequest,
  WorkflowResult,
  WorkflowSignature,
} from '@tessere/core';
import { DomainError, parseLogLevel, PROGRESS } from '@tessere/core';
import { checkValue, redact } from '@tessere/schema';
import type { IStep } from './Context';
import { assertSchema, ParamsChecker } from './Params';
import type { WorkflowParams } from './Params';
import { errorData, inScope, since, StepFailure, StepRunner } from './Runner';
import type { WorkflowEvent } from './Runner';

export type { IStep, IStepRunner, StepContext, StepOutcome, StepResultSpec, StepsOutcome } from './Context';
export { StepConditionError, StepResultError, StepRunner } from './Runner';
export type { WorkflowEvent } from './Runner';
export { State, StateError, StateDuplicateError, StateNotFoundError } from './State';
export type { IWorkflowState, WorkflowSnapshot } from './State';
export { AbstractStep } from './Step/AbstractStep';
export { AssertStep, AssertStepError } from './Step/AssertStep';
export type { AssertStepEvent } from './Step/AssertStep';
export type { StepOptions } from './Step/AbstractStep';
export { BundleStep } from './Step/BundleStep';
export { ConnectorStep } from './Step/ConnectorStep';
export { DataStep } from './Step/DataStep';
export { DelayStep, DelayStepError, MAX_DELAY } from './Step/DelayStep';
export { HaltStep } from './Step/HaltStep';
export { LogStep } from './Step/LogStep';
export type { LogStepEvent } from './Step/LogStep';
export { WorkflowStep, WorkflowStepParamsError } from './Step/WorkflowStep';
export { assertSchema, ParamsChecker } from './Params';
export type { ParamsRule, WorkflowParams } from './Params';

/** A workflow produced a result that does not match its `Result` (WF-008). */
export class WorkflowResultError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_RESULT';

  constructor(
    workflowId: string,
    readonly problems: readonly Problem[],
  ) {
    super(`The result of workflow '${workflowId}' is not valid: ${problems.map(({ message }) => message).join('; ')}`);
    this.name = 'WorkflowResultError';
  }
}

/**
 * A workflow's `Result` block (WF-008, WF-042): what its result must match,
 * and the resolver that produces it from `config`, `params` and `state`.
 */
export type WorkflowResultSpec = { schema?: Schema | undefined; resolver?: IResolver | undefined };

/**
 * The standard workflow (WF-001): runs its steps in order, each with
 * `config`, `params` and `state` in its context, and returns its result: what
 * its `Result` resolver produces from them, else the value of the last step
 * that ran. A halt step ends it early with its own result (WF-043).
 *
 * It runs in the scope of its execution with its id, and each step with the
 * step's id (EXC-005), and with the `logLevel` of the workflow or the step if
 * it sets one (LOG-014). It emits the events of the workflow and of each step
 * (WF-041), so that step types need not.
 */
export class Workflow implements IWorkflow {
  private readonly params: ParamsChecker;
  private readonly result: Schema | undefined;
  private readonly signature: WorkflowSignature;
  private readonly resolver: IResolver | undefined;
  private readonly steps: readonly IStep[];
  private readonly logLevel: LogLevel | undefined;
  private readonly runner: StepRunner;

  /**
   * @param params Undefined for a workflow without parameters, which accepts
   *   none, or an empty object.
   * @param result Undefined, or without a schema, to leave the result
   *   unchecked; undefined, or without a resolver, for the value of the last
   *   step as the result.
   * @param steps Undefined for none.
   * @param context The execution context, `$context`, in which the workflow
   *   and its steps set their scope (EXC-005).
   * @param logLevel The workflow's `logLevel` attribute (LOG-014). Undefined to
   *   keep the level of the app log.
   * @param formats The formats of the distribution, `$formats`, which the
   *   schemas may name (SCH-021). Undefined for the built-in ones only.
   * @throws Error if `logLevel` is not a level, or a schema is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    params: WorkflowParams | undefined,
    result: WorkflowResultSpec | undefined,
    steps: readonly IStep[] | undefined,
    private readonly context: IExecutionContext,
    private readonly events: IEventEmitter<WorkflowEvent>,
    logLevel?: LogLevelName,
    private readonly formats?: SchemaFormats,
  ) {
    this.params = new ParamsChecker(id, `workflow '${id}'`, params, formats);
    if (result?.schema !== undefined) {
      assertSchema(result.schema, `The Result schema of workflow '${id}'`, formats);
    }
    this.result = result?.schema;
    this.signature = Object.freeze({ id, description, params: params?.schema, result: result?.schema, formats });
    this.resolver = result?.resolver;
    this.steps = steps ?? [];
    // The steps' own schemas, at any depth, as its own: a step a library
    // user builds in code may give one that is not valid (FW-009).
    for (const step of allSteps(this.steps)) {
      const schema = step.getResult?.();
      if (schema !== undefined) {
        assertSchema(schema, `The Result schema of step '${step.getId()}'`, formats);
      }
    }
    this.logLevel = logLevel === undefined ? undefined : parseLogLevel(logLevel);
    this.runner = new StepRunner(context, events, formats);
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSignature(): WorkflowSignature {
    return this.signature;
  }

  getSteps(): readonly IStep[] {
    return this.steps;
  }

  async run(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowResult> {
    // Check the parameters against `Params`, and its rules. The caller turns
    // the error into its own response, such as a 400 from an HTTP listener.
    // The workflow has not started, so it emits nothing.
    const params = await this.params.check(request, config);

    // A workflow that a step runs has steps of its own: the caller's step is
    // not one of them, so its records name none until one of its own runs.
    return inScope(this.context, { workflowId: this.id, stepId: undefined }, this.logLevel, async () => {
      const start = performance.now();
      // A client following the run sees it start once its parameters are
      // accepted, so that a rejected request is still answered as one.
      this.context.get(PROGRESS)?.started(this.id);
      // Values the schemas mark sensitive are left out of the events (WF-024).
      this.events.emit('workflow.started', () => ({ params: redact(this.params.getSchema(), params) }));
      try {
        const result = await this.runSteps(params, config);
        this.events.emit('workflow.completed', () => ({ result: redact(this.result, result), duration: since(start) }));
        return result;
      } catch (thrown) {
        const failure = thrown instanceof StepFailure ? thrown : undefined;
        const error = failure === undefined ? thrown : failure.error;
        const duration = since(start);
        this.events.emit('workflow.failed', () => ({
          ...(failure === undefined ? {} : { step: failure.step }),
          error: errorData(error),
          duration,
        }));
        throw error;
      }
    });
  }

  // Runs the steps in order, through the runner, which stores each step's
  // value in the state under the step's id. A halt step ends the workflow
  // with its own result, which skips the resolver. Otherwise the result is
  // what the resolver produces, else the last value. Either is checked
  // against `Result`'s schema, if it has one.
  private async runSteps(params: WorkflowRequest, config: Config): Promise<WorkflowResult> {
    const outcome = await this.runner.runSteps(this.steps, { config, params, state: {} });
    let result: unknown;
    if (outcome.kind === 'halt') {
      result = outcome.result;
    } else if (this.resolver !== undefined) {
      result = await this.resolver.resolve({ config, params, state: outcome.values });
    } else {
      result = outcome.last;
    }
    if (this.result === undefined) {
      return result;
    }
    const checked = checkValue(this.result, result, { formats: this.formats, what: 'The result' });
    if (!checked.ok) {
      throw new WorkflowResultError(this.id, checked.problems);
    }
    return checked.value;
  }
}

// Steps, and the steps they hold, at any depth.
function* allSteps(steps: readonly IStep[]): Generator<IStep> {
  for (const step of steps) {
    yield step;
    yield* allSteps(step.getSteps?.() ?? []);
  }
}
