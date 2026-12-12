import { describe, expect, it } from '@jest/globals';
import { WorkflowParamsError } from '@tessere/core';
import type {
  Config,
  Execution,
  ExecutionInput,
  IListener,
  IWorkflow,
  ListenerContext,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import type { StepRun, WorkflowRun } from '@tessere/workflow';
import { AgentCall, CommandCall, ListenerCall, WorkflowCall } from './Calls';

// A listener context whose executions only count, and run what they are given.
function contextOf(config: Config = {}): { context: ListenerContext; executions: ExecutionInput[] } {
  const executions: ExecutionInput[] = [];
  const context: ListenerContext = {
    config,
    workflowResolver: () => Promise.reject(new Error('No workflow')),
    execute: (input, fn) => {
      executions.push(input);
      return fn({} as Execution);
    },
  };
  return { context, executions };
}

function workflowOf(run: (params: WorkflowRequest) => Promise<WorkflowResult>): IWorkflow {
  return {
    getId: () => 'w',
    getDescription: () => undefined,
    getSignature: () => ({ id: 'w' }),
    run,
  };
}

// A workflow as the standard one is, which gives its state and runs steps.
function steppedOf(run: WorkflowRun, step?: StepRun | Error): IWorkflow {
  return {
    ...workflowOf(() => Promise.resolve(null)),
    runWithState: () => Promise.resolve(run),
    runStep: (
      id: string,
      params: WorkflowRequest,
      state: Readonly<Record<string, unknown>>,
      _config: Config,
      item: unknown,
    ) => {
      if (step instanceof Error) {
        return Promise.reject(step);
      }
      return Promise.resolve(step ?? { kind: 'completed', value: { id, params, state, item } });
    },
  } as IWorkflow;
}

describe('WorkflowCall', () => {
  it('runs a workflow in an execution of its own, and gives its result and state', async () => {
    const { context, executions } = contextOf();
    const call = new WorkflowCall('w', steppedOf({ kind: 'completed', result: { ok: true }, state: { a: 1 } }), {});
    expect(call.getId()).toBe('w');
    expect(call.getStep()).toBeUndefined();
    expect(await call.run(context)).toEqual({ outcome: 'completed', result: { ok: true }, state: { a: 1 } });
    expect(executions).toEqual([{}]);
  });

  it('tells a rejection from a failure', async () => {
    const { context } = contextOf();
    const rejected = new WorkflowCall(
      'w',
      steppedOf({ kind: 'rejected', error: new WorkflowParamsError('w', []) }),
      {},
    );
    expect(await rejected.run(context)).toMatchObject({
      outcome: 'rejected',
      error: { code: 'WORKFLOW_INVALID_PARAMS' },
    });
    const failed = new WorkflowCall(
      'w',
      steppedOf({ kind: 'failed', error: new Error('It broke'), state: { a: 1 } }),
      {},
    );
    expect(await failed.run(context)).toEqual({ outcome: 'failed', error: { message: 'It broke' }, state: { a: 1 } });
  });

  it('runs a workflow that gives no state, as a mock, by its run', async () => {
    const { context } = contextOf({ limit: 1 });
    const echo = new WorkflowCall(
      'w',
      workflowOf((params) => Promise.resolve(params)),
      undefined,
    );
    expect(await echo.run(context)).toEqual({ outcome: 'completed', result: {} });
    const rejecting = new WorkflowCall(
      'w',
      workflowOf(() => Promise.reject(new WorkflowParamsError('w', []))),
      {},
    );
    expect((await rejecting.run(context)).outcome).toBe('rejected');
    const failing = new WorkflowCall(
      'w',
      workflowOf(() => Promise.reject(new Error('Down'))),
      {},
    );
    expect(await failing.run(context)).toEqual({ outcome: 'failed', error: { message: 'Down' } });
  });

  it('runs one step, with the state it is given', async () => {
    const { context } = contextOf();
    const call = new WorkflowCall('w', steppedOf({ kind: 'completed', result: null, state: {} }), { a: 1 }, 'check', {
      fetch: 200,
    });
    expect(call.getStep()).toBe('check');
    expect(await call.run(context)).toEqual({
      outcome: 'completed',
      value: { id: 'check', params: { a: 1 }, state: { fetch: 200 }, item: {} },
    });
    const empty = new WorkflowCall('w', steppedOf({ kind: 'completed', result: null, state: {} }), {}, 'check');
    expect(await empty.run(context)).toMatchObject({ value: { state: {} } });
  });

  it('gives a step inside a collection step the item and index it is given, and only those', async () => {
    const { context } = contextOf();
    const call = (item: { item?: unknown; index?: number | undefined }) =>
      new WorkflowCall(
        'w',
        steppedOf({ kind: 'completed', result: null, state: {} }),
        {},
        'label',
        {},
        undefined,
        item,
      );
    expect(await call({ item: { id: 7 }, index: 3 }).run(context)).toMatchObject({
      value: { item: { item: { id: 7 }, index: 3 } },
    });
    expect(await call({ item: null, index: undefined }).run(context)).toMatchObject({
      value: { item: { item: null } },
    });
    expect(call({ item: { id: 7 }, index: 3 }).debugValues()).toEqual({
      params: {},
      step: 'label',
      state: {},
      item: { id: 7 },
      index: 3,
    });
  });

  it('gives each way a step can end', async () => {
    const { context } = contextOf();
    const run = (step: StepRun | Error) =>
      new WorkflowCall('w', steppedOf({ kind: 'completed', result: null, state: {} }, step), {}, 'check').run(context);
    expect(await run({ kind: 'skipped', value: null })).toEqual({ outcome: 'skipped', value: null });
    expect(await run({ kind: 'halted', result: { status: 'error' } })).toEqual({
      outcome: 'halted',
      result: { status: 'error' },
    });
    expect(await run({ kind: 'rejected', error: new WorkflowParamsError('w', []) })).toMatchObject({
      outcome: 'rejected',
    });
    expect(await run({ kind: 'failed', error: new Error('Broke') })).toEqual({
      outcome: 'failed',
      error: { message: 'Broke' },
    });
    expect(await run(new Error("The workflow 'w' has no step 'check'"))).toEqual({
      outcome: 'failed',
      error: { message: "The workflow 'w' has no step 'check'" },
    });
  });

  it("can't run a step of a workflow a mock replaces", async () => {
    const { context } = contextOf();
    const call = new WorkflowCall(
      'w',
      workflowOf(() => Promise.resolve(null)),
      {},
      'check',
    );
    expect(await call.run(context)).toEqual({
      outcome: 'failed',
      error: { message: "The step 'check' can't run: @w is replaced by a mock, which has no steps" },
    });
  });
});

describe('AgentCall', () => {
  it('runs an agent in an execution of its own', async () => {
    const { context, executions } = contextOf();
    const call = new AgentCall(
      'a',
      workflowOf(() => Promise.resolve({ answer: 'yes' })),
      { question: 'q' },
    );
    expect(call.getId()).toBe('a');
    expect(await call.run(context)).toEqual({ outcome: 'completed', result: { answer: 'yes' } });
    expect(executions).toHaveLength(1);
  });
});

describe('ListenerCall', () => {
  const listener: IListener = {
    getId: () => 'web',
    getDescription: () => undefined,
    getType: () => 'GrpcListener',
    getConfig: () => ({}),
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  };

  it('sends a listener its event, and gives its reply', async () => {
    const { context } = contextOf();
    const injectable = {
      ...listener,
      inject: (_: ListenerContext, event: unknown) => Promise.resolve({ echo: event }),
    };
    const call = new ListenerCall('web', injectable, { path: '/' });
    expect(call.getId()).toBe('web');
    expect(await call.run(context)).toEqual({ outcome: 'completed', reply: { echo: { path: '/' } } });
  });

  it('fails for a listener that can not take an event, or refuses it', async () => {
    const { context } = contextOf();
    expect(await new ListenerCall('web', listener, {}).run(context)).toEqual({
      outcome: 'failed',
      error: { message: "The listener @web can't be sent an event: its type, GrpcListener, doesn't take one" },
    });
    const refusing = { ...listener, inject: () => Promise.reject(new Error('No such schedule')) };
    expect(await new ListenerCall('web', refusing, {}).run(context)).toEqual({
      outcome: 'failed',
      error: { message: 'No such schedule' },
    });
  });
});

describe('CommandCall', () => {
  it('gives a command its line, and its reply: the exit code and what it wrote', async () => {
    const { context } = contextOf();
    const events: unknown[] = [];
    const command = {
      inject: (_: ListenerContext, event: unknown) => {
        events.push(event);
        return Promise.resolve({ exitCode: 0, stdout: 'Hello\n', stderr: '' });
      },
    };
    const call = new CommandCall('hello', command, ['--name', 'Ada']);
    expect(call.getId()).toBe('hello');
    expect(call.debugValues()).toEqual({ args: ['--name', 'Ada'] });
    expect(await call.run(context)).toEqual({
      outcome: 'completed',
      reply: { exitCode: 0, stdout: 'Hello\n', stderr: '' },
    });
    // Without args, the line is the command's name alone.
    await new CommandCall('hello', command).run(context);
    expect(events).toEqual([{ args: ['--name', 'Ada'] }, { args: [] }]);
  });

  it("fails for a command that can't take a line, or refuses it", async () => {
    const { context } = contextOf();
    expect(await new CommandCall('hello', {}, []).run(context)).toEqual({
      outcome: 'failed',
      error: { message: "The command @hello can't be given a command line" },
    });
    const outside = { inject: () => Promise.reject(new Error("The command 'hello' can't run outside its app")) };
    expect(await new CommandCall('hello', outside).run(context)).toEqual({
      outcome: 'failed',
      error: { message: "The command 'hello' can't run outside its app" },
    });
  });
});
