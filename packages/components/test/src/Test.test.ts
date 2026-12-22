import { describe, expect, it } from '@jest/globals';
import type {
  ComponentEvent,
  Execution,
  IDebugger,
  IWorkflow,
  ListenerContext,
  LogRecord,
  SourceLocation,
} from '@tessere/core';
import { LogLevel, RecordingDebugger, SENSITIVE_MASK } from '@tessere/core';
import { AgentCall, CommandCall, ListenerCall, WorkflowCall } from './Calls';
import { Check, Expect } from './Expect';
import type { IMock } from './Mocks';
import { LogRecorder, Test, TestLog, TestSuite } from './Test';

const context: ListenerContext = {
  config: {},
  workflowResolver: () => Promise.resolve(null),
  execute: (_input, fn) => fn({} as Execution),
};

function workflowOf(result: unknown): IWorkflow {
  return {
    getId: () => 'w',
    getDescription: () => undefined,
    getSignature: () => ({ id: 'w' }),
    run: () => Promise.resolve(result),
  };
}

describe('Test', () => {
  it('runs its call, checks what it gave, and then how its mocks were used', async () => {
    const mock: IMock = { verify: () => [{ message: 'A call was not made' }] };
    const test = new Test(
      't',
      'A test',
      new WorkflowCall('w', workflowOf({ cost: 1 }), {}),
      undefined,
      undefined,
      new Expect(undefined, { cost: 2 }),
    );
    expect(test.getId()).toBe('t');
    expect(test.getDescription()).toBe('A test');
    expect(test.getSource()).toBeUndefined();
    expect(await test.run({ listener: context, mocks: [mock] })).toEqual([
      { message: 'result.cost: expected 2, got 1', source: undefined },
      { message: 'A call was not made' },
    ]);
  });

  it('expects its call to complete without Expect', async () => {
    const test = new Test('t', undefined, undefined, new AgentCall('a', workflowOf('yes'), {}), undefined);
    expect(await test.run({ listener: context, mocks: [] })).toEqual([]);
  });

  it('needs exactly one call', () => {
    expect(() => new Test('t', undefined, undefined, undefined, undefined)).toThrow(
      "The test 't' must call one workflow, agent, listener or command",
    );
    const call = new AgentCall('a', workflowOf(1), {});
    expect(() => new Test('t', undefined, undefined, call, undefined).getId()).not.toThrow();
    const command = new CommandCall('quote', {}, []);
    expect(
      () => new Test('t', undefined, undefined, call, undefined, undefined, undefined, undefined, command),
    ).toThrow("The test 't' must call one workflow, agent, listener or command");
  });

  it("runs a command, its call after the others' parameters, and checks its reply", async () => {
    const command = {
      inject: () => Promise.resolve({ exitCode: 2, stdout: '', stderr: 'No such country\n' }),
    };
    const call = new CommandCall('quote', command, ['--country', 'XX']);
    const expected = new Expect(undefined, undefined, undefined, undefined, { exitCode: 1 });
    const test = new Test('t', undefined, undefined, undefined, undefined, expected, undefined, undefined, call);
    expect(await test.run({ listener: context, mocks: [] })).toEqual([
      { message: 'reply.exitCode: expected 1, got 2', source: undefined },
    ]);
  });
});

describe('Test in debug mode', () => {
  const at = (line: number): SourceLocation => ({ file: '/app/quote.test.tess', importChain: [], line, column: 2 });

  // A workflow whose run opens its frame, as the workflow component does,
  // and whose Params and Result mark a value sensitive.
  function debugged(debug: IDebugger): IWorkflow {
    return {
      getId: () => 'quote',
      getDescription: () => undefined,
      getSignature: () => ({
        id: 'quote',
        params: { type: 'object', properties: [{ name: 'card', schema: { type: 'string', sensitive: true } }] },
        result: { type: 'object', properties: [{ name: 'token', schema: { type: 'string', sensitive: true } }] },
      }),
      run: () =>
        debug.frame({ name: 'Workflow(quote)' }, async () => {
          await debug.point({ name: 'start', values: {} });
          return { cost: 1, token: 'tok' };
        }),
    };
  }

  it('runs in a frame of its own, on a thread named after it, which holds what its call runs, with its points', async () => {
    const recording = new RecordingDebugger();
    const debug = recording.handle('TestSuite/Test', 'rounds');
    const check = new Check('cost', { value: { resolve: () => Promise.resolve(1) }, equals: 1 }, at(9));
    const test = new Test(
      'rounds',
      'Rounds a quote up',
      new WorkflowCall('quote', debugged(debug), { card: '4242', weight: 2 }, undefined, undefined, at(4)),
      undefined,
      undefined,
      new Expect(undefined, { cost: 1 }, undefined, undefined, undefined, undefined, undefined, [check], at(7)),
      at(2),
      debug,
    );
    expect(await test.run({ listener: context, mocks: [], fixtures: { weight: 2 } })).toEqual([]);
    expect(recording.trace()).toEqual([
      'test Test(rounds)',
      'call Test(rounds)',
      'start Workflow(quote)',
      'expect Test(rounds)',
      'check Test(rounds)',
    ]);
    const [first] = recording.frames;
    expect(first).toMatchObject({ name: 'Test(rounds)', threadName: 'Rounds a quote up', source: at(2) });
    expect(recording.frames[1]?.parent).toBe(first);
    expect(recording.points.map(({ source }) => source?.line)).toEqual([2, 4, undefined, 7, 9]);
    expect(recording.named('test')[0]?.values).toEqual({ fixtures: { weight: 2 } });
    expect(recording.named('call')[0]?.values).toEqual({ params: { card: SENSITIVE_MASK, weight: 2 } });
    const outcome = {
      outcome: 'completed',
      result: { cost: 1, token: SENSITIVE_MASK },
      value: undefined,
      state: undefined,
      reply: undefined,
      error: undefined,
    };
    expect(recording.named('expect')[0]?.values).toEqual(outcome);
    expect(recording.named('check')[0]?.values).toEqual(outcome);
  });

  it("names a step's call's step and state, and a listener's event, and names its thread after its id without a description", async () => {
    const recording = new RecordingDebugger();
    const debug = recording.handle('TestSuite/Test', 'one');
    const stepped = new Test(
      'one',
      undefined,
      new WorkflowCall('quote', workflowOf(1), { a: 1 }, 'price', { rates: 2 }, at(4)),
      undefined,
      undefined,
      undefined,
      at(2),
      debug,
    );
    await stepped.run({ listener: context, mocks: [] });
    expect(recording.frames[0]?.threadName).toBe('Test(one)');
    expect(recording.named('test')[0]?.values).toEqual({ fixtures: {} });
    expect(recording.named('call')[0]?.values).toEqual({ params: { a: 1 }, step: 'price', state: { rates: 2 } });
    // Without Expect, the expectation that it completes is at the test.
    expect(recording.named('expect')[0]?.source).toEqual(at(2));
    const listener = new ListenerCall('api', { getId: () => 'api', getType: () => 'HttpListener' } as never, {
      path: '/',
    });
    expect(listener.debugValues()).toEqual({ event: { path: '/' } });
    expect(listener.getSource()).toBeUndefined();
    expect(new AgentCall('a', workflowOf(1), {}, at(5)).getSource()).toEqual(at(5));
  });

  it('reports nothing outside debug mode', async () => {
    const recording = new RecordingDebugger(false);
    const debug = recording.handle('TestSuite/Test', 't');
    const test = new Test(
      't',
      undefined,
      new WorkflowCall('w', workflowOf(1), {}),
      undefined,
      undefined,
      undefined,
      undefined,
      debug,
    );
    expect(await test.run({ listener: context, mocks: [] })).toEqual([]);
    expect(recording.frames).toEqual([]);
    expect(recording.points).toEqual([]);
  });
});

describe('TestSuite', () => {
  it('holds its id, description, environment, pinned process values, mocks, and tests and suites', () => {
    const inner = new TestSuite('inner', undefined, undefined, undefined, undefined);
    const suite = new TestSuite(undefined, 'Smoke', { MODE: 'TEST' }, { cpus: 2 }, 'mocks', [inner]);
    expect(suite.getId()).toBeUndefined();
    expect(inner.getId()).toBe('inner');
    expect(suite.getDescription()).toBe('Smoke');
    expect(suite.getEnv()).toEqual({ MODE: 'TEST' });
    expect(suite.getProcess()).toEqual({ cpus: 2 });
    expect(suite.getMocks()).toBe('mocks');
    expect(suite.getTests()).toEqual([inner]);
    expect(inner.getTests()).toEqual([]);
    expect(inner.getProcess()).toEqual({});
    expect(new TestSuite(undefined, undefined, undefined, undefined, undefined).getEnv()).toEqual({});
    expect(new TestLog()).toBeInstanceOf(TestLog);
  });
});

describe('LogRecorder', () => {
  it('keeps the records it is given', async () => {
    const recorder = new LogRecorder();
    const record = { timestamp: 't', level: 'INFO', stream: 'app', message: 'Hi' } as LogRecord;
    await recorder.write([{ record, output: {} }]);
    await recorder.flush();
    expect(recorder.getRecords()).toEqual([record]);
  });

  it('gives a failure for each telemetry.failed event it receives, whatever its level, and none for the log (TEST-016)', async () => {
    const recorder = new LogRecorder();
    const event = (name: string, data: unknown) =>
      ({ name, type: 'Workflow', component: 'order', level: LogLevel.WARN, message: 'm', data }) as ComponentEvent;
    recorder.receive(
      event('telemetry.failed', {
        block: 'ConnectorStep(stock)',
        name: 'item',
        location: 'index.tess:31:11',
        error: { message: 'state.order is null' },
      }),
    );
    recorder.receive(event('telemetry.failed', { name: 'order' }));
    recorder.receive(event('step.failed', {}));
    // A record of the log isn't counted again.
    await recorder.write([
      {
        record: {
          timestamp: 't',
          level: 'WARN',
          stream: 'app',
          message: 'm',
          event: { name: 'telemetry.failed', type: 'Workflow', data: { name: 'again' } },
        },
        output: {},
      },
    ]);
    expect(recorder.tracedFailures()).toEqual([
      {
        message: "The Telemetry value 'item' of ConnectorStep(stock) failed: state.order is null",
        source: { file: 'index.tess', importChain: [], line: 30, column: 10 },
      },
      { message: "The Telemetry value 'order' failed" },
    ]);
  });
});
