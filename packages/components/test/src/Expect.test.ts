import { describe, expect, it } from '@jest/globals';
import type { ExpressionContext, IResolver, SourceLocation } from '@tessere/core';
import { Check, Expect } from './Expect';
import type { CallOutcome } from './Expect';

const source: SourceLocation = { file: '/project/index.test.tess', importChain: [], line: 9, column: 4 };

// A resolver that gives what a function of its context gives.
function resolver(fn: (context: ExpressionContext) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(fn(context)) };
}

const completed: CallOutcome = { outcome: 'completed', result: { cost: 6.5, currency: 'EUR' }, state: { price: 4 } };

describe('Expect', () => {
  it('expects a call to complete, without anything else', async () => {
    expect(await new Expect().failures(completed, {})).toEqual([]);
    expect(await new Expect().failures({ outcome: 'failed', error: { message: 'It broke' } }, {})).toEqual([
      { message: 'outcome: expected completed, got failed: It broke', source: undefined },
    ]);
  });

  it('leaves out the error of a call that a mock refused, which the mock reports', async () => {
    const refused: CallOutcome = { outcome: 'failed', error: { message: 'No mock answers', code: 'TEST_UNANSWERED' } };
    expect(await new Expect().failures(refused, {})).toEqual([
      { message: 'outcome: expected completed, got failed', source: undefined },
    ]);
  });

  it('compares each value it gives by example, with where the expectation is', async () => {
    const expectation = new Expect(
      undefined,
      { cost: 7 },
      undefined,
      { price: 4 },
      undefined,
      undefined,
      undefined,
      [],
      source,
    );
    expect(await expectation.failures(completed, {})).toEqual([
      { message: 'result.cost: expected 7, got 6.5', source },
    ]);
  });

  it('checks the outcome and the error of a call that was rejected', async () => {
    const rejected: CallOutcome = {
      outcome: 'rejected',
      error: { message: 'Not valid', code: 'WORKFLOW_INVALID_PARAMS', problems: [{ rule: 'heavy' }] },
    };
    const expectation = new Expect('rejected', undefined, undefined, undefined, undefined, {
      problems: [{ rule: 'heavy' }],
    });
    expect(await expectation.failures(rejected, {})).toEqual([]);
    expect(await new Expect('completed').failures(rejected, {})).toHaveLength(1);
  });

  it('checks that `that` gives true, with the outcome and config in scope', async () => {
    const holds = new Expect(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      resolver((context) => {
        const { result, config } = context as { result: { cost: number }; config: { limit: number } };
        return result.cost < config.limit;
      }),
    );
    expect(await holds.failures(completed, { limit: 10 })).toEqual([]);
    expect(await holds.failures(completed, { limit: 5 })).toEqual([
      { message: 'that: expected true, got false', source: undefined },
    ]);
    const fails = new Expect(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      resolver(() => {
        throw new Error('No such name');
      }),
    );
    expect(await fails.failures(completed, {})).toEqual([
      { message: "that: can't be evaluated: No such name", source: undefined },
    ]);
  });

  it('runs its checks', async () => {
    const check = new Check(
      'cost',
      { value: resolver(({ result }) => (result as { cost: number }).cost), greaterThan: 10 },
      source,
    );
    const expectation = new Expect(undefined, undefined, undefined, undefined, undefined, undefined, undefined, [
      check,
    ]);
    expect(expectation.getChecks()).toEqual([check]);
    expect(await expectation.failures(completed, {})).toEqual([
      { message: 'Check cost: expected greater than 10, got 6.5', source },
    ]);
  });
});

describe('Check', () => {
  it('reads its value from what the call gave, and compares it with its matchers', async () => {
    const check = new Check(undefined, {
      value: resolver(({ state }) => state),
      like: { price: 4 },
      not: { equals: {} },
    });
    expect(check.getId()).toBeUndefined();
    expect(check.hasMatchers()).toBe(true);
    expect(await check.failures(completed, {})).toEqual([]);
  });

  it('reports a value that can not be read', async () => {
    const check = new Check('broken', {
      value: resolver(() => {
        throw new Error('result is undefined');
      }),
      defined: true,
    });
    expect(await check.failures(completed, {})).toEqual([
      { message: "Check broken: its value can't be read: result is undefined", source: undefined },
    ]);
  });

  it('knows a check without matchers', () => {
    expect(new Check(undefined, { value: resolver(() => 1) }).hasMatchers()).toBe(false);
  });
});
