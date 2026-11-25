import { isInjectable } from '@tessere/core';
import type { Config, IListener, IWorkflow, ListenerContext, WorkflowRequest } from '@tessere/core';
import type { StepRun, WorkflowRun } from '@tessere/workflow';
import type { CallOutcome } from './Expect';
import { errorValue } from './Values';

/** The call of a test: what it runs, as a listener would start it, and what that gave. */
export interface ITestCall {
  run(context: ListenerContext): Promise<CallOutcome>;
}

// A workflow that gives its state with how its run ended, as the standard
// `Workflow` does: one that a mock replaces doesn't.
type StatefulWorkflow = IWorkflow & {
  runWithState(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowRun>;
};

// A workflow that can run one of its steps.
type SteppedWorkflow = IWorkflow & {
  runStep(
    id: string,
    request: WorkflowRequest | undefined,
    state: Readonly<Record<string, unknown>>,
    config: Config,
  ): Promise<StepRun>;
};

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
 * a step, one of its steps, given the state the steps before it would leave:
 * the script type `TestSuite/Test/Workflow`. It runs in an execution of its
 * own (EXC-003).
 */
export class WorkflowCall implements ITestCall {
  /**
   * @param target The workflow, or the mock that replaces it.
   * @param state The values of the steps before `step`, by their ids.
   */
  constructor(
    private readonly id: string,
    private readonly target: IWorkflow,
    private readonly params: WorkflowRequest | undefined,
    private readonly step?: string,
    private readonly state?: Readonly<Record<string, unknown>>,
  ) {}

  getId(): string {
    return this.id;
  }

  getStep(): string | undefined {
    return this.step;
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
      run = await this.target.runStep(step, this.params, this.state ?? {}, config);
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
  ) {}

  getId(): string {
    return this.id;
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
  ) {}

  getId(): string {
    return this.id;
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
