import { describe, expect, it } from '@jest/globals';
import { ExpressionError } from '@tessere/core';
import { ExpressionEngine } from './ExpressionEngine';

const engine = new ExpressionEngine();

function createContext(): Record<string, unknown> {
  return {
    config: { env: 'PROD', key_a: 'FOO' },
    params: {
      users: [
        { name: 'Ann', age: 30, country: 'NL' },
        { name: 'Bob', age: 12, country: 'NL' },
        { name: 'Cy', age: 40, country: 'AU' },
      ],
    },
    request: { body: { key: 'constructor', other: '__proto__' } },
    steps: { 'resource-data': { status: 500 }, new_data: 2 },
  };
}

const scope = ['config', 'params', 'request', 'steps'];

function evaluate(source: string): Promise<unknown> {
  return engine.compile(source, scope).resolve(createContext());
}

describe('values', () => {
  it.each([
    ["config.env == 'PROD' ? 'a' : 'b'", 'a'],
    ["steps['resource-data'].status !== 200", true],
    ['{ a: 1, b: steps.new_data }', { a: 1, b: 2 }],
    ['`Bearer ${config.key_a}`', 'Bearer FOO'],
    ["steps.missing?.x ?? 'fallback'", 'fallback'],
    ['undefined', undefined],
    ['[1, 2, 3].map(x => x * 2)', [2, 4, 6]],
    ['params.users.length\n  + 1', 4],
  ])('evaluates %s', async (source, expected) => {
    await expect(evaluate(source)).resolves.toEqual(expected);
  });

  it('returns the value of a statement body', async () => {
    await expect(evaluate('const a = 1\nreturn a + 1')).resolves.toBe(2);
  });

  it('gives undefined for a body without return', async () => {
    await expect(evaluate('const a = 1\na + 1')).resolves.toBeUndefined();
  });

  it('evaluates a compiled expression repeatedly', async () => {
    const resolver = engine.compile('n * 2', ['n']);
    await expect(resolver.resolve({ n: 2 })).resolves.toBe(4);
    await expect(resolver.resolve({ n: 3 })).resolves.toBe(6);
  });
});

describe('transformations', () => {
  it.each([
    [
      'const adults = params.users.filter(u => u.age >= 18)\nreturn adults.map(({ name, country }) => ({ name, country }))',
      [
        { name: 'Ann', country: 'NL' },
        { name: 'Cy', country: 'AU' },
      ],
    ],
    [
      'const out = {}\nfor (const u of params.users) {\n  if (u.age < 18) continue\n  out[u.country] = (out[u.country] ?? 0) + 1\n}\nreturn out',
      { NL: 1, AU: 1 },
    ],
    ['params.users.reduce((a, u) => ({ ...a, [u.name]: u.age * 2 }), {})', { Ann: 60, Bob: 24, Cy: 80 }],
    [
      "params.users.map(u => { const n = u.name.replace(/[aeiou]/g, '*'); return `${n}:${u.age}` }).join(', ')",
      'Ann:30, B*b:12, Cy:40',
    ],
    ['Object.keys(steps).sort()', ['new_data', 'resource-data']],
    ['Math.max(...params.users.map(u => u.age))', 40],
    ['JSON.stringify({ a: Array.isArray(params.users) })', '{"a":true}'],
    ['let n = 0\nfor (const u of params.users) n += u.age\nreturn n', 82],
    ['const k = []\nfor (const key in config) k.push(key)\nreturn k', ['env', 'key_a']],
    ["try {\n  return JSON.parse('{')\n} catch (e) {\n  return 'bad'\n}", 'bad'],
    ["switch (config.env) {\n  case 'PROD': return 1\n  default: return 2\n}", 1],
    ['[...params.users].sort((a, b) => a.age - b.age)[0].name', 'Bob'],
    ['Number("4") + parseInt("5", 10)', 9],
    ['String(1) + Boolean(0)', '1false'],
  ])('evaluates %s', async (source, expected) => {
    await expect(evaluate(source)).resolves.toEqual(expected);
  });
});

describe('util', () => {
  it('offers lodash', async () => {
    await expect(
      evaluate("util.lodash.mapValues(util.lodash.groupBy(params.users, 'country'), g => g.length)"),
    ).resolves.toEqual({ NL: 2, AU: 1 });
  });

  it.each(['template', 'runInContext', 'mixin', 'chain', 'random', 'shuffle', 'sample', 'now', 'uniqueId', 'debounce'])(
    'does not offer lodash.%s',
    async (name) => {
      await expect(evaluate(`typeof util.lodash.${name}`)).resolves.toBe('undefined');
    },
  );

  it('offers JSONPath queries, including filters', async () => {
    await expect(evaluate("util.jsonpath(params, '$.users[?(@.age > 18)].name')")).resolves.toEqual(['Ann', 'Cy']);
  });

  it('does not run code in a JSONPath filter', async () => {
    await expect(
      evaluate('util.jsonpath(params, "$.users[?(@.constructor.constructor(\'return process\')())]")'),
    ).rejects.toThrow();
  });

  it('parses and formats dates in UTC', async () => {
    await expect(
      evaluate("util.date('2026-03-01T23:30:00+11:00').add(1, 'day').format('YYYY-MM-DD HH:mm')"),
    ).resolves.toBe('2026-03-02 12:30');
  });

  it('refuses the current time', async () => {
    await expect(evaluate('util.date()')).rejects.toThrow('needs a value');
  });

  it('does not offer Math.random', async () => {
    await expect(evaluate('typeof Math.random')).resolves.toBe('undefined');
    await expect(evaluate('Math.round(1.5)')).resolves.toBe(2);
  });
});

describe('what expressions cannot do', () => {
  it.each([
    "config.constructor.constructor('return typeof process')()",
    "config['constructor']",
    '(x => x).constructor',
    "''.sub.constructor",
    "[].map['constructor']",
    'config.__proto__',
    'config.prototype',
    '[...config.__proto__]',
    '({ constructor: 1 })',
    '({ __proto__: config })',
    'const { constructor: c } = config\nreturn c',
    "const { ['con' + 'structor']: c } = config\nreturn c",
    'const o = {}\no.__proto__ = {}\nreturn o',
    'while (true) {}',
    'do {} while (true)',
    'for (;;) {}',
    'function f() {}',
    '(function () {})',
    'class A {}',
    'new Date()',
    '(async () => 1)()',
    'function* g() {}',
    'this',
    "import('fs')",
    'delete config.env',
    'config.env = 1',
    'config.env++',
    'params.users.length = 0\nreturn 1',
    'x = 1\nreturn x',
    '[config.env] = [1]',
    'for (config of [1]) {}',
    'const __tessereKey = x => x\nreturn config[__tessereKey]',
    'config[`a`]`b`',
    '(1, 2)',
    'label: for (const a of []) {}',
  ])('refuses %s', (source) => {
    expect(engine.check(source).errors).toHaveLength(1);
    expect(() => engine.compile(source, scope)).toThrow(ExpressionError);
  });

  it.each([
    'process',
    'globalThis',
    'global',
    'fetch',
    'eval',
    'Function',
    'require',
    'Reflect',
    'Proxy',
    'Symbol',
    'Date',
    'unknownName',
  ])('refuses the name %s when it is not in scope', (name) => {
    expect(() => engine.compile(name, scope)).toThrow(/not available here/);
  });

  it.each([
    "config['con' + 'structor']",
    'config[`constructor`]',
    'config[request.body.key]',
    'config[request.body.other]',
    'config[[request.body.key]]',
    '({ [request.body.other]: 1 })',
  ])('refuses the key at run time: %s', async (source) => {
    await expect(evaluate(source)).rejects.toThrow('is not allowed');
  });

  it.each([
    'Object.getPrototypeOf(config)',
    "Object.getOwnPropertyDescriptor(config, 'x')",
    'Object.defineProperty(config, "x", {})',
  ])('offers only safe Object helpers: %s', async (source) => {
    await expect(evaluate(source)).rejects.toThrow('is not a function');
  });

  it('stops runaway recursion with an error', async () => {
    await expect(evaluate('const f = n => f(n + 1)\nreturn f(0)')).rejects.toThrow(RangeError);
  });
});

describe('the context is read-only', () => {
  it.each([
    'params.users.sort()',
    "params.users.push('x')",
    'const c = config\nc.env = 1\nreturn c',
    "util.lodash.set(config, 'env', 1) && (() => { throw 'x' })",
  ])('cannot change it through %s', async (source) => {
    const context = createContext();
    const before = structuredClone(context);
    await engine
      .compile(source, scope)
      .resolve(context)
      .catch(() => undefined);
    expect(context).toEqual(before);
  });

  it('cannot change the helpers', async () => {
    await expect(evaluate('const m = Math\nm.round = 1\nreturn 1')).rejects.toThrow(TypeError);
    expect(Math.round(1.4)).toBe(1);
  });

  it('allows destructuring into local variables', async () => {
    await expect(evaluate('let a, rest\n;({ env: a, ...rest } = config)\nreturn [a, rest]')).resolves.toEqual([
      'PROD',
      { key_a: 'FOO' },
    ]);
  });

  it.each(['let a\n;({ a, b: config.env } = { a: 1, b: 2 })', 'let a\n;[a, ...steps.x] = [1]'])(
    'refuses destructuring into the context: %j',
    (source) => {
      expect(engine.check(source).errors[0]?.message).toContain('the context is read-only');
    },
  );

  it('allows changing a local copy', async () => {
    await expect(evaluate('const copy = { ...config }\ncopy.env = 1\nreturn copy.env')).resolves.toBe(1);
  });

  it('leaves values that are not plain data unfrozen', async () => {
    const buffer = new Uint8Array(1);
    await expect(engine.compile('b.length', ['b']).resolve({ b: buffer })).resolves.toBe(1);
    expect(Object.isFrozen(buffer)).toBe(false);
  });

  it('handles cycles in the context', async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    await expect(engine.compile('c.self === c', ['c']).resolve({ c: cyclic })).resolves.toBe(true);
  });
});

describe('check', () => {
  it('offers base64 and refuses anything but a string', async () => {
    await expect(evaluate("util.base64.encode('hi')")).resolves.toBe('aGk=');
    await expect(evaluate("util.base64.decode('aGk=')")).resolves.toBe('hi');
    await expect(evaluate('util.base64.encode(1)')).rejects.toThrow('util.base64.encode needs a string');
  });

  it('offers a uuid', async () => {
    await expect(evaluate('util.uuid()')).resolves.toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it.each([
    ['util.uuid()', false],
    ['const u = util\nreturn u.uuid()', false],
    ["util['uuid']()", false],
    ["util.base64.encode('a')", true],
    ['config.a', true],
  ])('reports whether %s is deterministic', (source, deterministic) => {
    expect(engine.check(source).deterministic).toBe(deterministic);
  });

  it.each([
    ['const state = 1\nreturn state', ['state'], ['state']],
    ['let { config, other } = { config: 1 }\nreturn other', ['config'], ['config']],
    ['const Math = 1\nreturn Math', undefined, ['Math']],
    ['var state = 1\nreturn state', ['state'], []],
    ['const local = 1\nreturn local', ['state'], []],
    ['if (true) {\n  const state = 1\n}\nreturn 1', ['state'], []],
    ['state.a', ['state'], []],
  ])('reports a top-level declaration in %j that hides a name it is given', (source, scope, hidden) => {
    const { errors } = engine.check(source, scope);
    expect(errors.map(({ message }) => /^'(\w+)'/.exec(message)?.[1])).toEqual(hidden);
  });

  it('says where the declaration that hides a name is', () => {
    expect(engine.check('const a = 1\nconst state = 2\nreturn a', ['state']).errors).toEqual([
      {
        message: "'state' is already a name of the expression, so it cannot be declared here. Use another name",
        line: 1,
        column: 6,
      },
    ]);
  });

  it('does not mistake a local variable for util', () => {
    expect(engine.check('const util = { uuid: 1 }\nreturn util.uuid').deterministic).toBe(true);
  });

  it('reports what an expression reads', () => {
    expect(engine.check("config.key_a == 'x' && config['env'] && steps.a.b + steps[params.k].c")).toMatchObject({
      errors: [],
      reads: ['config.key_a', 'config.env', 'steps.a.b', 'steps', 'params.k'],
      readsComplete: true,
    });
  });

  it('does not report locals, parameters or builtins', () => {
    expect(
      engine.check('const a = config.x\nreturn [1].map(n => n + a + Math.PI + util.lodash.VERSION)').reads,
    ).toEqual(['config.x']);
  });

  it.each([
    ['config.a ==== 1', 0, 12],
    ['const a = 1\nreturn a +', 1, 10],
    ['return {\n  status = 1\n  message = 2\n}', 2, 2],
  ])('reports the position of a syntax error in %j', (source, line, column) => {
    const { errors } = engine.check(source);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ line, column });
  });

  it('reports the position of a refused construct', () => {
    expect(engine.check('const a = 1\nreturn  new Date()').errors[0]).toEqual({
      message: 'NewExpression is not allowed in an expression',
      line: 1,
      column: 8,
    });
  });

  it('warns about a body without return', () => {
    expect(engine.check('const a = 1').warnings).toHaveLength(1);
    expect(engine.check('return 1').warnings).toEqual([]);
    expect(engine.check('[1].map(x => { return x })').warnings).toEqual([]);
    expect(engine.check('if (a) return 1').warnings).toEqual([]);
  });
});

describe('compile', () => {
  it('reports the position of an invalid expression', () => {
    try {
      engine.compile('a +', ['a']);
      throw new Error('Expected an exception');
    } catch (error) {
      expect(error).toBeInstanceOf(ExpressionError);
      expect(error).toMatchObject({ line: 0, column: 3 });
    }
  });

  it('names what is available for an unknown name', () => {
    expect(() => engine.compile('nope', ['a', 'b'])).toThrow("'nope' is not available here. Available: a, b");
  });

  it('refuses a scope that uses a reserved name', () => {
    expect(() => engine.compile('1', ['util'])).toThrow('reserved');
  });

  it('reports a name missing from the context', async () => {
    await expect(engine.compile('a', ['a']).resolve({})).rejects.toThrow("no value for 'a'");
  });

  it('allows scope names that are also Object.prototype properties', async () => {
    await expect(engine.compile('toString', ['toString']).resolve({ toString: 1 })).resolves.toBe(1);
  });
});

describe('compiled code', () => {
  // As the CoffeeScript compiler emits it (EXJS-005).
  const compiled = new ExpressionEngine({ compiled: true });

  it.each([
    [
      'var i, len, results = []\nfor (i = 0, len = config.env.length; i < len; i++) { results.push(i) }\nreturn results',
      [0, 1, 2, 3],
    ],
    ['var k, keys = []\nfor (k in config) { keys.push(k) }\nreturn keys', ['env', 'key_a']],
    ['var u\nfor (u of params.users) { return u.name }', 'Ann'],
    ['return (function (x) { return x * 2 })(21)', 42],
  ])('accepts %j', async (source, expected) => {
    await expect(compiled.compile(source, scope).resolve(createContext())).resolves.toEqual(expected);
  });

  it.each([
    ['for (config of [1]) {}', 'the context is read-only: config'],
    ['for (;;) { config.env = 1 }', 'the context is read-only: config'],
    ['(async function () {})', 'async functions are not allowed'],
    ['(function* () {})', 'Generators are not allowed'],
    ['(function () { return this })', 'ThisExpression is not allowed'],
    ['while (true) {}', 'WhileStatement is not allowed'],
  ])('still refuses %j', (source, message) => {
    expect(compiled.check(source).errors[0]?.message).toContain(message);
  });

  it.each(['for (;;) {}', '(function () {})', '(1, 2)', 'let u\nfor (u of []) {}'])(
    'is not accepted from people: %j',
    (source) => {
      expect(engine.check(source).errors).toHaveLength(1);
    },
  );
});

it('declares code scanning', () => {
  expect(engine.scan).toBe('code');
});
