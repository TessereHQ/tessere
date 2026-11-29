import { describe, expect, it } from '@jest/globals';
import type { Execution, IWorkflow, ListenerContext, LogRecord } from '@tessere/core';
import { AgentCall, WorkflowCall } from './Calls';
import { Expect } from './Expect';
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
      "The test 't' must call one workflow, agent or listener",
    );
    const call = new AgentCall('a', workflowOf(1), {});
    expect(() => new Test('t', undefined, undefined, call, undefined).getId()).not.toThrow();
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
});
