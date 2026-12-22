import { describe, expect, it } from '@jest/globals';
import { ExpressionError, withStd } from '@tessere/core';
import type { Util } from '@tessere/core';
import { ExpressionEngine as JavaScriptEngine } from '@tessere/expression-javascript';
import { ExpressionEngine } from './ExpressionEngine';

// Helpers that a distribution could mount on its JavaScript engine (CORE-051).
const helpers: Util = {
  text: { value: { upper: (value: string) => value.toUpperCase() }, varies: false },
  count: { value: (list: unknown[]) => list.length, varies: false },
  uuid: { value: () => 'a-random-id', varies: true },
};

const engine = new ExpressionEngine(new JavaScriptEngine().withUtil(helpers));

function createContext(): Record<string, unknown> {
  return {
    config: { env: 'PROD' },
    params: {
      a: 1,
      b: 2,
      json: '{"ok":true}',
      list: [1, 2, 3],
      users: [
        { name: 'Ann', age: 30, country: 'NL' },
        { name: 'Bob', age: 12, country: 'NL' },
        { name: 'Cy', age: 40, country: 'AU' },
      ],
    },
    state: { count: 1 },
  };
}

const scope = ['config', 'params', 'state'];

function pour(source: string): Promise<unknown> {
  return engine.compile(source, scope).resolve(createContext());
}

describe('values', () => {
  it.each([
    ['params.list.length * 2', 6],
    ['if config.env is "PROD" then "live" else "test"', 'live'],
    ['"Hi #{params.users[0].name}"', 'Hi Ann'],
    ['params.missing?.deep ? "fallback"', 'fallback'],
    ['2 in params.list', true],
    ['7 // 2', 3],
    ['-7 %% 3', 2],
    ['1 < params.b < 3', true],
    ['{a: params.a, b: params.b}', { a: 1, b: 2 }],
    ['[first, rest...] = params.list\nrest', [2, 3]],
    ['{name, age} = params.users[0]\n"#{name} is #{age}"', 'Ann is 30'],
    ['x = 1\nx += 1', 2],
    ['util.text.upper "ada"', 'ADA'],
    ['Math.max params.list...', 3],
  ])('pours %j', async (source, expected) => {
    await expect(pour(source)).resolves.toEqual(expected);
  });

  it.each([
    ['(u.name for u in params.users when u.age >= 18)', ['Ann', 'Cy']],
    ['(x * x for x in [1..5] by 2)', [1, 9, 25]],
    ['(k for own k, v of config)', ['env']],
    ['(user.name for user, i in params.users when i > 0)', ['Bob', 'Cy']],
    ['adults = (u for u in params.users when u.age >= 18)\nutil.count adults', 2],
  ])('comprehends %j', async (source, expected) => {
    await expect(pour(source)).resolves.toEqual(expected);
  });

  it.each([
    ['double = (x) -> x * 2\ndouble 21', 42],
    ['params.list.map (x) => x + 1', [2, 3, 4]],
    ['do (n = 3) -> n * n', 9],
    ['try JSON.parse(params.json).ok catch then false', true],
    ['try JSON.parse("nope") catch then "bad json"', 'bad json'],
    ['switch params.a\n  when 1 then "one"\n  else "other"', 'one'],
  ])('runs functions and blocks: %j', async (source, expected) => {
    await expect(pour(source)).resolves.toEqual(expected);
  });
});

describe('multi-line expressions', () => {
  // As the DSL passes them: the first line trimmed, the rest as indented in
  // the script.
  it.each([
    ['lines beside the first', 'a = params.a\n    b = params.b\n    a + b', 3],
    [
      'an implicit object after a statement',
      'total = params.a + params.b\n    total: total\n    count: 2',
      { total: 3, count: 2 },
    ],
    ['the block of a switch', 'switch config.env\n      when "PROD" then 1\n      else 2', 1],
    ['the block of a loop', 'for u in params.users\n      u.age', [30, 12, 40]],
    ['the body of a function', '(x) ->\n      x * 2', expect.any(Function)],
    ['a function beside other lines', 'double = (x) ->\n      x * 2\n    double 21', 42],
    ['the block of a try', 'try\n      JSON.parse "nope"\n    catch\n      "bad json"', 'bad json'],
    ['an if with an else', 'if params.a > 1\n      "big"\n    else\n      "small"', 'small'],
    ['CRLF line endings', 'a = params.a\r\n    a + 1', 2],
    ['comments', "# Don't spill it\n    a = params.a ### the first ###\n    # then\n    a", 1],
  ])('reads %s', async (_, source, expected) => {
    await expect(pour(source)).resolves.toEqual(expected);
  });

  it('reports a problem on a later line at its column in the script', () => {
    expect(engine.check('a = 1\n    b = 2\n    config.constructor', scope).errors).toEqual([
      { message: "The property 'constructor' is not allowed", line: 2, column: 11 },
    ]);
  });
});

describe('what expressions cannot do', () => {
  it.each([
    ['`process.exit()`', 'Embedded JavaScript is not allowed in an expression', 0, 0],
    ['a = 1\n    ```\n    for(;;){}\n    ```', 'Embedded JavaScript is not allowed in an expression', 1, 4],
    ['x while true', "'while' loops are not allowed in an expression: use 'for'", 0, 2],
    ['until params.a then 1', "'until' loops are not allowed in an expression: use 'for'", 0, 0],
    ['loop then 1', "'loop' loops are not allowed in an expression: use 'for'", 0, 0],
    ['config.constructor', "The property 'constructor' is not allowed", 0, 7],
    ['config::x', "The property 'prototype' is not allowed", 0, 6],
    ['@name', 'ThisExpression is not allowed in an expression', 0, 0],
    ['new Date', 'NewExpression is not allowed in an expression', 0, 0],
    ['class A', 'ClassExpression is not allowed in an expression', 0, 0],
    ['f = -> await params.a', 'async functions are not allowed in an expression', 0, 4],
    ['delete config.env', 'delete is not allowed in an expression', 0, 0],
    ['state = 3', 'Only local variables can be assigned to, the context is read-only: state', 0, 0],
    ['config.env = 1', 'Only local variables can be assigned to, the context is read-only: config', 0, 0],
    ['{env} = {}\n{config} = {env}', 'Only local variables can be assigned to, the context is read-only: config', 1, 1],
    ['util = 1', 'Only local variables can be assigned to, the context is read-only: util', 0, 0],
  ])('refuses %j', (source, message, line, column) => {
    expect(engine.check(source, scope).errors).toEqual([{ message, line, column }]);
    expect(() => engine.compile(source, scope)).toThrow(ExpressionError);
  });

  it.each(['process', 'eval', 'require', 'arguments', 'unknownName'])(
    'refuses the name %s when it is not in scope',
    (name) => {
      expect(() => engine.compile(name, scope)).toThrow(`'${name}' is not available here`);
    },
  );

  it('reports where a name that is not in scope is used', () => {
    try {
      engine.compile('a = 1\n    a + nope', scope);
      throw new Error('Expected an error');
    } catch (error) {
      expect(error).toMatchObject({ message: expect.stringContaining("'nope'"), line: 1, column: 8 });
    }
  });

  it('refuses a dynamic key at run time', async () => {
    const context = { ...createContext(), key: 'constructor' };
    await expect(engine.compile('config[key]', [...scope, 'key']).resolve(context)).rejects.toThrow(
      "The property 'constructor' is not allowed",
    );
  });

  it('cannot change the context', async () => {
    const context = createContext();
    const before = structuredClone(context);
    await expect(engine.compile('params.list.push 4', scope).resolve(context)).rejects.toThrow(TypeError);
    expect(context).toEqual(before);
  });
});

describe('check', () => {
  it('reports what an expression reads', () => {
    expect(engine.check('(u.name for u in params.users when u.age >= config.min)', scope)).toEqual({
      errors: [],
      warnings: [],
      reads: ['params.users', 'config.min'],
      readsComplete: true,
      deterministic: true,
    });
  });

  it('reports what a soak reads up to the value it tests, which holds the rest (OBS-013)', () => {
    expect(engine.check('state.order?.status', ['state']).reads).toEqual(['state.order']);
  });

  it('does not count its own variables as reads', () => {
    expect(engine.check('x = params.a\nx * 2', scope).reads).toEqual(['params.a']);
  });

  it('reports a varying helper', () => {
    expect(engine.check('util.uuid()', scope).deterministic).toBe(false);
    expect(engine.check('util.text.upper "a"', scope).deterministic).toBe(true);
  });

  it("reports a helper that the JavaScript engine doesn't have", () => {
    expect(engine.check('util.text.lower "A"', scope).errors[0]?.message).toBe(
      "util.text has no 'lower'. It has: upper",
    );
  });

  it.each([
    ['a = (', 'missing )', 0, 4],
    ['a = 1\n    b = [', 'missing ]', 1, 8],
    ['if', 'unexpected if', 0, 0],
  ])('reports syntax errors in %j', (source, message, line, column) => {
    expect(engine.check(source).errors).toEqual([{ message, line, column }]);
  });

  it('cannot tell what an invalid expression reads', () => {
    expect(engine.check('a = (')).toMatchObject({ reads: [], readsComplete: false });
  });

  it('reports a name in scope that is assigned to, once the scope is known', () => {
    expect(engine.check('state = 1').errors).toEqual([]);
    expect(engine.check('state = 1', scope).errors).toHaveLength(1);
  });
});

describe('compile', () => {
  it('throws a syntax error with its position', () => {
    expect(() => engine.compile('a = 1\n    b = [', scope)).toThrow(
      expect.objectContaining({ message: 'missing ]', line: 1, column: 8 }),
    );
  });

  it('refuses a scope that hides a helper', () => {
    expect(() => engine.compile('1', ['util'])).toThrow("The name 'util' is reserved for the engine");
    expect(() => engine.compile('1', ['Math'])).toThrow("The name 'Math' is reserved for the engine");
  });

  it('reports a context without a name in scope', async () => {
    await expect(engine.compile('a', ['a']).resolve({})).rejects.toThrow("no value for 'a'");
  });

  it('can be evaluated many times', async () => {
    const resolver = engine.compile('(u.age for u in params.users)', scope);
    await expect(resolver.resolve(createContext())).resolves.toEqual([30, 12, 40]);
    await expect(resolver.resolve(createContext())).resolves.toEqual([30, 12, 40]);
  });
});

it('declares text scanning', () => {
  expect(engine.scan).toBe('text');
});

describe('the JavaScript engine it runs on (EXCS-001)', () => {
  it("uses the JavaScript engine's helpers, and describes them as its own", () => {
    expect(engine.util).toEqual(new JavaScriptEngine().withUtil(helpers).util);
    expect(new ExpressionEngine(new JavaScriptEngine()).util).toEqual({});
  });

  it('has no util when the JavaScript engine has no helpers', () => {
    const plain = new ExpressionEngine(new JavaScriptEngine());
    expect(plain.check('util.uuid()', scope).reads).toEqual(['util.uuid']);
    expect(() => plain.compile('util.uuid()', scope)).toThrow("'util' is not available here");
  });

  it("shares Tessere's own helpers, util.std, which the runtime gives the JavaScript engine (CORE-053)", async () => {
    const std = new ExpressionEngine(new JavaScriptEngine().withUtil(withStd({})));
    const encode = std.compile('util.std.url.encode "a b&c/é"', scope);
    await expect(encode.resolve(createContext())).resolves.toBe('a%20b%26c%2F%C3%A9');
    const query = std.compile('util.std.url.query a: "x y", b: undefined, c: [1, 2]', scope);
    await expect(query.resolve(createContext())).resolves.toBe('a=x%20y&c=1&c=2');
    expect(std.check('util.std.url.escape "a"', scope).errors[0]?.message).toBe(
      "util.std.url has no 'escape'. It has: decode, encode, query",
    );
    const add = std.compile('util.std.date.add "2026-03-28T12:00:00[Europe/Amsterdam]", days: 1', scope);
    await expect(add.resolve(createContext())).resolves.toBe('2026-03-29T12:00:00+02:00[Europe/Amsterdam]');
    const format = std.compile('util.std.date.format "2026-12-19T09:30:00Z", "D MMM YYYY, HH:mm", "Asia/Tokyo"', scope);
    await expect(format.resolve(createContext())).resolves.toBe('19 Dec 2026, 18:30');
  });

  it.each([undefined, {}, new ExpressionEngine(new JavaScriptEngine())])('refuses to run without it: %p', (given) => {
    expect(() => new ExpressionEngine(given as unknown as JavaScriptEngine)).toThrow(
      "The CoffeeScript engine runs on the JavaScript engine of @tessere/expression-javascript: give it as its argument, as args: ['@JavaScriptExpressions']",
    );
  });
});
