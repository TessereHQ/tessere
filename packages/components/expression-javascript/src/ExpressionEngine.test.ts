import { describe, expect, it } from '@jest/globals';
import { ExpressionError, withStd } from '@tessere/core';
import type { Util } from '@tessere/core';
import { ExpressionEngine } from './ExpressionEngine';

const engine = new ExpressionEngine();

// Helpers that a distribution could mount (CORE-051).
const helpers: Util = {
  text: {
    value: { upper: (value: string) => value.toUpperCase(), lower: (value: string) => value.toLowerCase() },
    varies: false,
  },
  count: { value: (list: unknown[]) => list.length, varies: false },
  set: {
    value: (target: Record<string, unknown>, key: string, value: unknown) => {
      target[key] = value;
      return true;
    },
    varies: false,
  },
  uuid: { value: () => 'a-random-id', varies: true },
  lookup: { value: () => Promise.resolve(1), varies: false },
};
const helped = engine.withUtil(helpers);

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

function evaluate(source: string, by: ExpressionEngine = engine): Promise<unknown> {
  return by.compile(source, scope).resolve(createContext());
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

describe('util (CORE-051, EXJS-012)', () => {
  it('offers the helpers that a distribution mounts', async () => {
    await expect(evaluate('util.text.upper(config.key_a) + util.count(params.users)', helped)).resolves.toBe('FOO3');
  });

  it('has no util without helpers', () => {
    expect(engine.check("util.text.upper('a')").reads).toEqual(['util.text.upper']);
    expect(() => engine.compile("util.text.upper('a')", scope)).toThrow("'util' is not available here");
    expect(() => engine.withUtil({}).compile("util.text.upper('a')", scope)).toThrow("'util' is not available here");
  });

  it('reports a helper that is not mounted, with those that are', () => {
    expect(helped.check("config.a + util.txt.upper('a')").errors).toEqual([
      { message: "util has no 'txt'. It has: count, lookup, set, text, uuid", line: 0, column: 11 },
    ]);
    expect(helped.check("util.text.title('a')").errors[0]?.message).toBe(
      "util.text has no 'title'. It has: lower, upper",
    );
    expect(() => helped.compile("util.text['title']('a')", scope)).toThrow("util.text has no 'title'");
  });

  it('does not report what it reads of util among the reads', () => {
    expect(helped.check('util.text.upper(config.key_a)').reads).toEqual(['config.key_a']);
  });

  it('fails an expression whose helper gives a promise', async () => {
    await expect(evaluate('util.lookup()', helped)).rejects.toThrow(
      'util.lookup gave a promise: a helper must give its value synchronously',
    );
  });

  it('cannot change the helpers', async () => {
    await expect(evaluate('const t = util.text\nt.upper = 1\nreturn 1', helped)).rejects.toThrow(TypeError);
    expect((helpers.text?.value as { upper: (value: string) => string }).upper('a')).toBe('A');
  });

  it('describes its helpers, and none without them', () => {
    expect(engine.util).toEqual({});
    expect(helped.util.uuid).toEqual({ kind: 'function', varies: true });
    expect(helped.util.text?.members).toEqual({ upper: { kind: 'function' }, lower: { kind: 'function' } });
  });

  it('gives util among its names only with helpers', () => {
    expect(engine.names).not.toContain('util');
    expect(helped.names).toContain('util');
    expect(helped.names).toContain('Math');
  });

  it('keeps its helpers in the mode for compiled code (EXJS-005)', async () => {
    const compiled = helped.compiled();
    const source = '(function (t) { return util.text.upper(t) })(config.env)';
    expect(helped.check(source).errors[0]?.message).toBe('FunctionExpression is not allowed in an expression');
    expect(compiled.check(source).errors).toEqual([]);
    await expect(evaluate(source, compiled)).resolves.toBe('PROD');
    expect(compiled.util).toEqual(helped.util);
  });

  it('refuses helpers that it cannot mount', () => {
    expect(() => engine.withUtil({ find: { value: async () => Promise.resolve(1), varies: false } })).toThrow(
      'util.find is an async function',
    );
  });
});

describe("util.std, Tessere's own helpers (CORE-053)", () => {
  // As the runtime gives them to every engine, also one with no helpers of
  // the distribution's.
  const std = engine.withUtil(withStd({}));

  it('encodes and decodes a part of a URL, and builds a query', async () => {
    await expect(evaluate('util.std.url.encode("a b&c/é")', std)).resolves.toBe('a%20b%26c%2F%C3%A9');
    await expect(evaluate('util.std.url.decode(util.std.url.encode("a b&c/é"))', std)).resolves.toBe('a b&c/é');
    await expect(evaluate('util.std.url.query({ a: "x y", b: undefined, c: [1, 2] })', std)).resolves.toBe(
      'a=x%20y&c=1&c=2',
    );
    await expect(evaluate('util.std.base64.decode(util.std.base64.encode("Grüße"))', std)).resolves.toBe('Grüße');
  });

  it('fails an expression that decodes malformed text with an expression error', async () => {
    const decoding = evaluate('util.std.url.decode("%E0%A4%A")', std);
    await expect(decoding).rejects.toThrow(ExpressionError);
    await expect(evaluate('util.std.url.decode("%E0%A4%A")', std)).rejects.toThrow(
      "util.std.url.decode can't decode the text: it has a % that doesn't start an escape of UTF-8",
    );
  });

  it('hashes text, and signs it with a key, in hex or in the encoding it is given', async () => {
    await expect(evaluate('util.std.hash.sha256("abc")', std)).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    await expect(evaluate('util.std.hash.sha256("abc", "base64url")', std)).resolves.toBe(
      'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0',
    );
    await expect(
      evaluate('util.std.hmac.sha256("key", "The quick brown fox jumps over the lazy dog")', std),
    ).resolves.toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
    await expect(evaluate('util.std.hash.md5(42)', std)).rejects.toThrow(
      new ExpressionError('util.std.hash.md5 needs a string'),
    );
    await expect(evaluate('util.std.hmac.sha512("key", "text", "binary")', std)).rejects.toThrow(ExpressionError);
  });

  it('takes the options of an HMAC as an object, such as a key written in hex', async () => {
    const fox = '"The quick brown fox jumps over the lazy dog"';
    await expect(evaluate(`util.std.hmac.sha256("6b6579", ${fox}, { key: "hex" })`, std)).resolves.toBe(
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    );
    await expect(
      evaluate(`util.std.hmac.sha256("a2V5", ${fox}, { encoding: "base64url", key: "base64" })`, std),
    ).resolves.toBe('97yD9DBThCSxMpjmqm-xQ-9NWaFJRhdZl0edvC0aPNg');
    await expect(evaluate(`util.std.hmac.sha256("6b657", ${fox}, { key: "hex" })`, std)).rejects.toThrow(
      new ExpressionError(
        `util.std.hmac.sha256's key isn't hex, as { key: "hex" } says it is: give it as an even number of the digits 0-9 and a-f, in either case`,
      ),
    );
  });

  it('reads, computes and writes dates, also of values in scope, which are frozen, and of a Date', async () => {
    await expect(
      evaluate('util.std.date.add("2026-03-28T12:00:00[Europe/Amsterdam]", { days: 1 })', std),
    ).resolves.toBe('2026-03-29T12:00:00+02:00[Europe/Amsterdam]');
    await expect(evaluate('util.std.date.diff("2026-01-01", "2026-12-19", "days")', std)).resolves.toBe(352);
    await expect(
      evaluate('util.std.date.format("2026-12-19T09:30:00Z", "YYYY-MM-DD HH:mm", "Europe/Amsterdam")', std),
    ).resolves.toBe('2026-12-19 10:30');
    const row = { created_at: new Date(Date.UTC(2026, 11, 19, 9, 30)) };
    const context = { params: { due: { days: 30 }, sent: '2026-12-19', row } };
    await expect(
      std
        .compile('[util.std.date.add(params.sent, params.due), util.std.date.parse(params.row.created_at)]', ['params'])
        .resolve(context),
    ).resolves.toEqual(['2027-01-18', '2026-12-19T09:30:00Z']);
    expect(Object.isFrozen(context.params.due)).toBe(true);
  });

  it('fails an expression with a date it cannot read, or a time zone it does not know', async () => {
    await expect(evaluate('util.std.date.parse("2026-02-30")', std)).rejects.toThrow(ExpressionError);
    await expect(evaluate('util.std.date.parse("not a date")', std)).rejects.toThrow(
      "util.std.date.parse can't read the text as a date",
    );
    await expect(evaluate('util.std.date.toZone("2026-12-19T09:30:00Z", "Mars/Olympus")', std)).rejects.toThrow(
      new ExpressionError(
        'util.std.date.toZone knows no time zone of that name: give a name of the IANA database, such as "Europe/Amsterdam" or "UTC", or an offset, such as "+01:00"',
      ),
    );
  });

  it('checks what an expression reads of it, and it never varies', () => {
    expect(std.check('util.std.date.add(config.env, { days: 1 })')).toMatchObject({ errors: [], deterministic: true });
    expect(std.check('util.std.date.now()').errors[0]?.message).toBe(
      "util.std.date has no 'now'. It has: add, between, compare, diff, duration, endOf, epoch, format, formatLocale, fromEpoch, fromParts, isAfter, isBefore, isSame, isValid, kind, parse, parts, round, set and 8 more",
    );
    expect(std.check('util.std.url.encode(config.env)')).toMatchObject({ errors: [], deterministic: true });
    expect(std.check('util.std.hmac.sha512(config.env, config.env)')).toMatchObject({
      errors: [],
      deterministic: true,
    });
    expect(std.check('util.std.hash.sha384(config.env)').errors[0]?.message).toBe(
      "util.std.hash has no 'sha384'. It has: md5, sha1, sha256, sha512",
    );
    expect(std.check('util.std.url.escape(config.env)').errors[0]?.message).toBe(
      "util.std.url has no 'escape'. It has: decode, encode, query",
    );
    expect(engine.withUtil(withStd(helpers)).check('util.nope').errors[0]?.message).toBe(
      "util has no 'nope'. It has: count, lookup, set, std, text, uuid",
    );
  });
});

describe('builtins', () => {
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
    "util.set(config, 'env', 1) && (() => { throw 'x' })",
  ])('cannot change it through %s', async (source) => {
    const context = createContext();
    const before = structuredClone(context);
    await helped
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
  it.each([
    ['util.uuid()', false],
    ['const u = util\nreturn u.uuid()', false],
    ["util['uuid']()", false],
    ['util[config.helper]()', false],
    ["util.text.upper('a')", true],
    ['const t = util.text\nreturn t.upper(config.a)', true],
    ['config.a', true],
  ])('reports whether %s is deterministic, from what its helpers say (EXJS-011)', (source, deterministic) => {
    expect(helped.check(source).deterministic).toBe(deterministic);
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
    expect(helped.check('[{ uuid: 1 }].map(util => util.uuid)').deterministic).toBe(true);
    expect(engine.check('const util = { uuid: 1 }\nreturn util.uuid').deterministic).toBe(true);
  });

  it('refuses a declaration that hides util, when it has helpers', () => {
    expect(helped.check('const util = 1\nreturn util').errors[0]?.message).toBe(
      "'util' is already a name of the expression, so it cannot be declared here. Use another name",
    );
  });

  it('reports what an expression reads', () => {
    expect(engine.check("config.key_a == 'x' && config['env'] && steps.a.b + steps[params.k].c")).toMatchObject({
      errors: [],
      reads: ['config.key_a', 'config.env', 'steps.a.b', 'steps', 'params.k'],
      readsComplete: true,
    });
  });

  it('reports the path an optional chain or a string key reads, as traced values read them (OBS-013)', () => {
    expect(engine.check('state.order?.status ?? request.headers["x-request-id"]').reads).toEqual([
      'state.order.status',
      'request.headers.x-request-id',
    ]);
  });

  it('does not report locals, parameters or builtins', () => {
    expect(helped.check('const a = config.x\nreturn [1].map(n => n + a + Math.PI + util.count([]))').reads).toEqual([
      'config.x',
    ]);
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

  it.each([
    'throw "x"',
    '{ throw "x" }',
    'const a = 1\nthrow a',
    'if (a) throw "x"; else throw "y"',
    'if (a) return 1; else { throw "y" }',
    'try { throw "x" } catch (e) { throw e }',
    'try { a() } finally { throw "x" }',
  ])('does not warn about %j, whose end cannot be reached', (source) => {
    expect(engine.check(source).warnings).toEqual([]);
  });

  it.each([
    'if (a) throw "x"',
    'if (a) throw "x"; else a()',
    'try { throw "x" } catch (e) { a() }',
    'try { a() } finally { b() }',
    'for (const x of a) { throw x }',
  ])('warns about %j, whose end can be reached', (source) => {
    expect(engine.check(source).warnings).toEqual([
      { message: 'This expression has no return statement, so its value is undefined', line: 0, column: 0 },
    ]);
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
    expect(() => engine.compile('1', ['Math'])).toThrow('reserved');
    expect(() => helped.compile('1', ['util'])).toThrow("The name 'util' is reserved for the engine");
    expect(engine.compile('util', ['util'])).toBeDefined();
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
