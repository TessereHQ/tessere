import type {
  Config,
  ExecutionScope,
  IEventEmitter,
  IExecutionContext,
  IResolver,
  IWorkflow,
  LogLevel,
  LogLevelName,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import { APP_LOG_LEVEL, DomainError, parseLogLevel, WorkflowParamsError } from '@tessere/core';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import formats from 'ajv-formats';
import type { IStep, StepContext, StepOutcome } from './Context';
import { State } from './State';

export type { IStep, StepContext, StepOutcome } from './Context';
export { State, StateError, StateDuplicateError, StateNotFoundError } from './State';
export type { IWorkflowState, WorkflowSnapshot } from './State';
export { AbstractStep } from './Step/AbstractStep';
export { ConnectorStep } from './Step/ConnectorStep';
export { DataStep } from './Step/DataStep';
export { HaltStep } from './Step/HaltStep';
export { LogStep } from './Step/LogStep';
export type { LogStepEvent } from './Step/LogStep';
export { WorkflowStep } from './Step/WorkflowStep';

/** A workflow produced a result that does not match its `Result` (WF-008). */
export class WorkflowResultError extends DomainError {
  readonly code = 'WORKFLOW_INVALID_RESULT';

  constructor(
    workflowId: string,
    readonly problems: readonly string[],
  ) {
    super(`The result of workflow '${workflowId}' is not valid: ${problems.join('; ')}`);
    this.name = 'WorkflowResultError';
  }
}

/** The events a workflow emits, for itself and for each of its steps (WF-041). */
export type WorkflowEvent =
  'workflow.started' | 'workflow.completed' | 'workflow.failed' | 'step.started' | 'step.completed' | 'step.failed';

/** A JSON Schema, draft 2020-12, as a script writes it. */
export type JsonSchema = Readonly<Record<string, unknown>>;

/** A workflow's `Params` block (WF-002): what its parameters must match. */
export type WorkflowParams = { schema: JsonSchema };

/**
 * A workflow's `Result` block (WF-008, WF-042): what its result must match,
 * and the resolver that produces it from `config`, `params` and `state`.
 */
export type WorkflowResultSpec = { schema?: JsonSchema | undefined; resolver?: IResolver | undefined };

// ajv-formats is a CommonJS module whose function is its default export.
const addFormats = (formats as unknown as { default?: typeof formats }).default ?? formats;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A problem Ajv found, for people: the path of the value as an expression
// reads it, such as 'address.city', and what is wrong with it.
function problemOf(error: ErrorObject, what: string): string {
  const path = error.instancePath
    .split('/')
    .slice(1)
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'))
    .join('.');
  const inside = (name: unknown): string => `'${path === '' ? '' : `${path}.`}${String(name)}'`;
  if (error.keyword === 'required') {
    return `${inside(error.params.missingProperty)} is required`;
  }
  if (error.keyword === 'additionalProperties') {
    return `${inside(error.params.additionalProperty)} is not declared`;
  }
  return `${path === '' ? what : `'${path}'`} ${error.message ?? 'is not valid'}`;
}

// Checks a value against a compiled schema, on a copy to which the schema's
// defaults are applied, and gives the copy, or every problem found.
function check(
  validate: ValidateFunction,
  value: unknown,
  what: string,
): { ok: true; value: unknown } | { ok: false; problems: string[] } {
  const copy = value === undefined ? undefined : structuredClone(value);
  if (validate(copy)) {
    return { ok: true, value: copy };
  }
  return { ok: false, problems: [...new Set((validate.errors ?? []).map((error) => problemOf(error, what)))] };
}

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// An error as event data: its code, for one that has one (CORE-004), and its
// message.
function errorData(error: unknown): { code?: string; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? { code, message } : { message };
}

// A step that failed, so that the workflow can report which one. The workflow
// rethrows the step's own error.
class StepFailure extends Error {
  constructor(
    readonly step: string,
    readonly error: unknown,
  ) {
    super(`The step '${step}' failed`, { cause: error });
  }
}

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
  private readonly params: ValidateFunction | undefined;
  private readonly result: ValidateFunction | undefined;
  private readonly resolver: IResolver | undefined;
  private readonly steps: readonly IStep[];
  private readonly logLevel: LogLevel | undefined;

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
  ) {
    // Each workflow has a validator of its own, so that a schema's `$id`
    // cannot clash with another workflow's. Defaults are applied to what is
    // checked, and Ajv's warnings are not written to the console.
    const ajv = addFormats(new Ajv2020({ allErrors: true, strict: false, useDefaults: true, logger: false }));
    const compile = (schema: JsonSchema, what: string): ValidateFunction => {
      try {
        return ajv.compile(schema);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`The ${what} schema of workflow '${id}' is not valid: ${message}`, { cause: error });
      }
    };
    this.params = params === undefined ? undefined : compile(params.schema, 'Params');
    this.result = result?.schema === undefined ? undefined : compile(result.schema, 'Result');
    this.resolver = result?.resolver;
    this.steps = steps ?? [];
    this.logLevel = logLevel === undefined ? undefined : parseLogLevel(logLevel);
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSteps(): readonly IStep[] {
    return this.steps;
  }

  async run(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowResult> {
    // Check the parameters against `Params`. The caller turns the error into
    // its own response, such as a 400 from an HTTP listener. The workflow has
    // not started, so it emits nothing.
    const params = this.checkParams(request);

    // A workflow that a step runs has steps of its own: the caller's step is
    // not one of them, so its records name none until one of its own runs.
    return this.inScope({ workflowId: this.id, stepId: undefined }, this.logLevel, async () => {
      const start = performance.now();
      this.events.emit('workflow.started', () => ({ params }));
      try {
        const result = await this.runSteps(params, config);
        this.events.emit('workflow.completed', () => ({ result, duration: since(start) }));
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

  // The parameters to run with: as given, with the defaults of `Params`
  // applied, if they match it. A workflow without `Params` takes none, or an
  // empty object, and runs with an empty object.
  private checkParams(request: WorkflowRequest | undefined): WorkflowRequest {
    if (this.params === undefined) {
      if (request === undefined || request === null || (isRecord(request) && Object.keys(request).length === 0)) {
        return {};
      }
      throw new WorkflowParamsError(this.id, ['The workflow takes no parameters']);
    }
    const checked = check(this.params, request, 'The parameters');
    if (!checked.ok) {
      throw new WorkflowParamsError(this.id, checked.problems);
    }
    return checked.value as WorkflowRequest;
  }

  // Runs the steps in order. Each step's value is stored in the state under
  // the step's id, so that later steps can read it as `state.<id>`. A halt
  // step ends the workflow with its own result, which skips the resolver.
  // Otherwise the result is what the resolver produces, else the last value.
  // Either is checked against `Result`'s schema, if it has one.
  private async runSteps(params: WorkflowRequest, config: Config): Promise<WorkflowResult> {
    const state = new State(this.id);
    let result: unknown = null;
    let halted = false;
    for (const step of this.steps) {
      const context: StepContext = {
        config,
        params,
        state: state.getValue() as Record<string, unknown>,
      };
      const outcome = await this.runStep(step, context);
      if (outcome.kind === 'halt') {
        result = outcome.result;
        halted = true;
        break;
      }
      if (outcome.kind === 'value') {
        const stepState = new State(step.getId());
        stepState.setValue(outcome.value);
        state.addState(stepState);
        result = outcome.value;
      }
    }

    if (!halted && this.resolver !== undefined) {
      result = await this.resolver.resolve({ config, params, state: state.getValue() });
    }
    if (this.result === undefined) {
      return result;
    }
    const checked = check(this.result, result, 'The result');
    if (!checked.ok) {
      throw new WorkflowResultError(this.id, checked.problems);
    }
    return checked.value;
  }

  // Runs one step in its own scope, between its events.
  private runStep(step: IStep, context: StepContext): Promise<StepOutcome> {
    const id = step.getId();
    return this.inScope({ stepId: id }, step.getLogLevel?.(), async () => {
      const start = performance.now();
      this.events.emit('step.started', { type: step.getType() });
      let outcome: StepOutcome;
      try {
        outcome = await step.run(context);
      } catch (error) {
        const duration = since(start);
        this.events.emit('step.failed', () => ({ error: errorData(error), duration }));
        throw new StepFailure(id, error);
      }
      const duration = since(start);
      this.events.emit('step.completed', () => {
        if (outcome.kind === 'halt') {
          return { output: outcome.result, duration, halted: true };
        }
        if (outcome.kind === 'value') {
          return { output: outcome.value, duration };
        }
        return { duration };
      });
      return outcome;
    });
  }

  // Runs `fn` in the scope of the workflow or of a step: with its ids
  // (EXC-005), and with the app log's level it sets, if any. A level that is
  // not set leaves the enclosing one in place (LOG-014).
  private inScope<T>(scope: ExecutionScope, logLevel: LogLevel | undefined, fn: () => T): T {
    const run = logLevel === undefined ? fn : () => this.context.withValue(APP_LOG_LEVEL, logLevel, fn);
    return this.context.within(scope, run);
  }
}
