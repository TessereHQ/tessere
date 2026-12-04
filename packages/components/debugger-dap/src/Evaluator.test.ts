import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, IExpressionEngine, IResolver } from '@tessere/core';
import { Evaluator } from './Evaluator';

// An engine of the test's own: JavaScript, through Function, which counts
// what it compiles.
class Engine implements IExpressionEngine {
  readonly scan = 'code' as const;
  readonly compiled: { source: string; scope: readonly string[] }[] = [];

  constructor(private readonly prefix = '') {}

  check(source: string): ExpressionCheck {
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      new Function(`return (${source});`);
      return { errors: [], warnings: [], reads: [], readsComplete: false, deterministic: true };
    } catch (error) {
      return {
        errors: [{ message: (error as Error).message, line: 0, column: 0 }],
        warnings: [],
        reads: [],
        readsComplete: false,
        deterministic: true,
      };
    }
  }

  compile(source: string, scope: readonly string[]): IResolver {
    this.compiled.push({ source, scope });
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function(...scope, `return (${source});`) as (...values: unknown[]) => unknown;
    return {
      resolve: (context) => Promise.resolve(`${this.prefix}${String(run(...scope.map((name) => context[name])))}`),
    };
  }
}

describe('evaluating', () => {
  it("evaluates in the default engine, with the names it's given, compiling once for each set of them", async () => {
    const engine = new Engine();
    const evaluator = new Evaluator({ default: 'js', engines: { js: engine } });
    expect(await evaluator.evaluate('a + b', { b: 2, a: 1 })).toBe('3');
    expect(await evaluator.evaluate('a + b', { a: 5, b: 5 })).toBe('10');
    expect(await evaluator.evaluate('{{ a }}', { a: 'x' })).toBe('x');
    expect(engine.compiled).toEqual([
      { source: 'a + b', scope: ['a', 'b'] },
      { source: ' a ', scope: ['a'] },
    ]);
  });

  it('evaluates in the engine an expression names', async () => {
    const evaluator = new Evaluator({ default: 'js', engines: { js: new Engine(), other: new Engine('other: ') } });
    expect(await evaluator.evaluate(' (other){{ a * 2 }} ', { a: 4 })).toBe('other: 8');
  });

  it('refuses an engine the distribution lacks, and an empty expression', async () => {
    const evaluator = new Evaluator({ default: 'js', engines: { js: new Engine() } });
    await expect(evaluator.evaluate('(pour){{ a }}', { a: 1 })).rejects.toThrow(
      "The distribution has no expression engine 'pour'. It has: js",
    );
    await expect(evaluator.evaluate('{{  }}', {})).rejects.toThrow('The expression is empty');
  });

  it("says what is wrong with an expression, as its engine's check does", () => {
    const evaluator = new Evaluator({ default: 'js', engines: { js: new Engine() } });
    expect(evaluator.check('a ==')).toMatch(/Unexpected/);
    expect(evaluator.check('a == 1')).toBeUndefined();
    expect(evaluator.check('(pour){{ a }}')).toMatch(/no expression engine 'pour'/);
  });

  it('keeps no more than a bound of expressions compiled', async () => {
    const engine = new Engine();
    const evaluator = new Evaluator({ default: 'js', engines: { js: engine } });
    for (let index = 0; index < 501; index++) {
      await evaluator.evaluate(`${index}`, {});
    }
    await evaluator.evaluate('0', {});
    expect(engine.compiled).toHaveLength(502);
  });
});
