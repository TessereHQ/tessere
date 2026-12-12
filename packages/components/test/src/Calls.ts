import { isInjectable, SENSITIVE_MASK } from '@tessere/core';
import type { Config, IListener, IWorkflow, ListenerContext, SourceLocation, WorkflowRequest } from '@tessere/core';
import { redact } from '@tessere/schema';
import type { StepRun, WorkflowRun } from '@tessere/workflow';
import type { CallOutcome } from './Expect';
import { errorValue } from './Values';

/** The call of a test: what it runs, as a listener would start it, and what that gave. */
export interface ITestCall {
  run(context: ListenerContext): Promise<CallOutcome>;
  /** Its place in the test file, which its debug point is at. */
  getSource(): SourceLocation | undefined;
  /**
   * What its debug point exposes, before it runs: its `params`, masked where
   * the schemas of what it runs mark them `sensitive` (WF-024), with the
   * `step` and `state` of a step's call, or the `event` a listener is given.
   */
  debugValues(): Readonly<Record<string, unknown>>;
  /**
   * What it gave, as the debug points of the expectations expose it: the
   * result masked as its `params` are.
   */
  shown(outcome: CallOutcome): CallOutcome;
}

// Params, masked where the Params of a workflow or an agent mark them
// `sensitive` (WF-024).
function maskedParams(target: IWorkflow, params: unknown): unknown {
  return redact(target.getSignature().params, params, { mask: SENSITIVE_MASK });
}

// What a workflow or an agent gave, its result masked where its Result
// marks it `sensitive` (WF-024).
function maskedOutcome(target: IWorkflow, outcome: CallOutcome): CallOutcome {
  if (outcome.result === undefined) {
    return outcome;
  }
  return { ...outcome, result: redact(target.getSignature().result, outcome.result, { mask: SENSITIVE_MASK }) };
}

// A workflow that gives its state with how its run ended, as the standard
// `Workflow` does: one that a mock replaces doesn't.
type StatefulWorkflow = IWorkflow & {
  runWithState(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowRun>;
};

// A workflow that can run one of its steps, and give one inside a collection
// step the item of a run.
type SteppedWorkflow = IWorkflow & {
  runStep(
    id: string,
    request: WorkflowRequest | undefined,
    state: Readonly<Record<string, unknown>>,
    config: Config,
    item?: StepItem,
  ): Promise<StepRun>;
};

/**
 * The item and its index that a step inside a collection step reads, which a
 * test gives with its step. Either is undefined when the test doesn't give it.
 */
export type StepItem = { item?: unknown; index?: number | undefined };

function isStateful(workflow: IWorkflow): workflow is StatefulWorkflow {
  return typeof (workflow as Partial<StatefulWorkflow>).runWithState === 'function';
}

function isStepped(workflow: IWorkflow): workflow is SteppedWorkflow {
  return typeof (workflow as Partial<SteppedWorkflow>).runStep === 'function';
}

// Whether an error is a workflow's rejection of its parameters (WF-002),
// which a listener answers as a request it can't take. Read by its code,
// since the error may come from another copy of Core.
function isRejection(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'WORKFLOW_INVALID_PARAMS';
}

// Runs a workflow or an agent, and gives how its run ended.
async function runOf(workflow: IWorkflow, params: WorkflowRequest | undefined, config: Config): Promise<CallOutcome> {
  if (isStateful(workflow)) {
    const run = await workflow.runWithState(params, config);
    switch (run.kind) {
      case 'completed':
        return { outcome: 'completed', result: run.result, state: run.state };
      case 'rejected':
        return { outcome: 'rejected', error: errorValue(run.error) };
      case 'failed':
        return { outcome: 'failed', error: errorValue(run.error), state: run.state };
    }
  }
  try {
    return { outcome: 'completed', result: await workflow.run(params ?? {}, config) };
  } catch (error) {
    return { outcome: isRejection(error) ? 'rejected' : 'failed', error: errorValue(error) };
  }
}

/**
 * Runs a workflow of the script with params, as a handler calls it, or, with
 * a step, one of its steps, given the state the steps before it would leave,
 * and for a step inside a collection step, the item of a run: the script type
 * `TestSuite/Test/Workflow`. It runs in an execution of its own (EXC-003).
 */
export class WorkflowCall implements ITestCall {
  private readonly item: StepItem;

  /**
   * @param target The workflow, or the mock that replaces it.
   * @param state The values of the steps before `step`, by their ids.
   * @param item The item and index that `step` reads, inside a collection
   *   step. Undefined, or either left out, for none.
   */
  constructor(
    private readonly id: string,
    private readonly target: IWorkflow,
    private readonly params: WorkflowRequest | undefined,
    private readonly step?: string,
    private readonly state?: Readonly<Record<string, unknown>>,
    private readonly source?: SourceLocation,
    item: StepItem = {},
  ) {
    // Only what the test gives, so that a run tells a given null from none.
    this.item = Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined));
  }

  getId(): string {
    return this.id;
  }

  getStep(): string | undefined {
    return this.step;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  debugValues(): Readonly<Record<string, unknown>> {
    const params = maskedParams(this.target, this.params);
    return this.step === undefined ? { params } : { params, step: this.step, state: this.state ?? {}, ...this.item };
  }

  // A step's value has no schema of the workflow's to mask it by.
  shown(outcome: CallOutcome): CallOutcome {
    return this.step === undefined ? maskedOutcome(this.target, outcome) : outcome;
  }

  run(context: ListenerContext): Promise<CallOutcome> {
    return context.execute({}, () => {
      if (this.step === undefined) {
        return runOf(this.target, this.params, context.config);
      }
      return this.runStep(this.step, context.config);
    });
  }

  private async runStep(step: string, config: Config): Promise<CallOutcome> {
    if (!isStepped(this.target)) {
      return {
        outcome: 'failed',
        error: { message: `The step '${step}' can't run: @${this.id} is replaced by a mock, which has no steps` },
      };
    }
    let run: StepRun;
    try {
      run = await this.target.runStep(step, this.params, this.state ?? {}, config, this.item);
    } catch (error) {
      return { outcome: 'failed', error: errorValue(error) };
    }
    switch (run.kind) {
      case 'completed':
        return { outcome: 'completed', value: run.value };
      case 'skipped':
        return { outcome: 'skipped', value: run.value };
      case 'halted':
        return { outcome: 'halted', result: run.result };
      case 'rejected':
        return { outcome: 'rejected', error: errorValue(run.error) };
      case 'failed':
        return { outcome: 'failed', error: errorValue(run.error) };
    }
  }
}

/** Runs an agent of the script with params: the script type `TestSuite/Test/Agent`. */
export class AgentCall implements ITestCall {
  /** @param target The agent, or the mock that replaces it. */
  constructor(
    private readonly id: string,
    private readonly target: IWorkflow,
    private readonly params: WorkflowRequest | undefined,
    private readonly source?: SourceLocation,
  ) {}

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  debugValues(): Readonly<Record<string, unknown>> {
    return { params: maskedParams(this.target, this.params) };
  }

  shown(outcome: CallOutcome): CallOutcome {
    return maskedOutcome(this.target, outcome);
  }

  run(context: ListenerContext): Promise<CallOutcome> {
    return context.execute({}, () => runOf(this.target, this.params, context.config));
  }
}

/**
 * Sends a listener of the script one event, which it handles as one from
 * outside, without being started, and reads its reply: the script type
 * `TestSuite/Test/Listener`. The listener's type must be able to take one
 * (`IInjectable`).
 */
export class ListenerCall implements ITestCall {
  constructor(
    private readonly id: string,
    private readonly target: IListener,
    private readonly event: unknown,
    private readonly source?: SourceLocation,
  ) {}

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  debugValues(): Readonly<Record<string, unknown>> {
    return { event: this.event };
  }

  shown(outcome: CallOutcome): CallOutcome {
    return outcome;
  }

  async run(context: ListenerContext): Promise<CallOutcome> {
    if (!isInjectable(this.target)) {
      const message = `The listener @${this.id} can't be sent an event: its type, ${this.target.getType()}, doesn't take one`;
      return { outcome: 'failed', error: { message } };
    }
    try {
      return { outcome: 'completed', reply: await this.target.inject(context, this.event) };
    } catch (error) {
      return { outcome: 'failed', error: errorValue(error) };
    }
  }
}

/**
 * Runs one command of an app with a command line, as the app runs a line
 * that names it, without a terminal, and reads its reply: the exit code, and
 * what the run wrote to stdout and stderr (APP-017). The script type
 * `TestSuite/Test/Command`. The command must be able to take a line
 * (`IInjectable`), as an app's are.
 */
export class CommandCall implements ITestCall {
  /**
   * @param target The command, built inside its app, which the test builds
   *   around it.
   * @param args The command line after the command's name, as a shell splits
   *   it. Empty for the command's name alone.
   */
  constructor(
    private readonly id: string,
    private readonly target: unknown,
    private readonly args: readonly string[] = [],
    private readonly source?: SourceLocation,
  ) {}

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  debugValues(): Readonly<Record<string, unknown>> {
    return { args: this.args };
  }

  shown(outcome: CallOutcome): CallOutcome {
    return outcome;
  }

  async run(context: ListenerContext): Promise<CallOutcome> {
    if (!isInjectable(this.target)) {
      return { outcome: 'failed', error: { message: `The command @${this.id} can't be given a command line` } };
    }
    try {
      return { outcome: 'completed', reply: await this.target.inject(context, { args: this.args }) };
    } catch (error) {
      return { outcome: 'failed', error: errorValue(error) };
    }
  }
}
