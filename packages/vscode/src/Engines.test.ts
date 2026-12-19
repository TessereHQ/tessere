import { describe, expect, it, jest } from '@jest/globals';
import { mountUtil, withStd } from '@tessere/core';
import type { ExpressionCheck, IExpressionEngine, IResolver } from '@tessere/core';
import { readExport } from '@tessere/dsl';
import { CachingEngine, enginesFor, UncheckedEngine } from './Engines';

// The engines the language server checks expressions with: the extension's
// own copies of the standard engines, kept checks, and stand-ins for the
// engines it doesn't have.

const CHECKED: ExpressionCheck = {
  errors: [],
  warnings: [],
  reads: ['config'],
  readsComplete: true,
  deterministic: true,
};

function counting(): { engine: IExpressionEngine; check: jest.Mock<IExpressionEngine['check']> } {
  const check = jest.fn<IExpressionEngine['check']>(() => CHECKED);
  const resolver: IResolver = { resolve: () => Promise.resolve(1) };
  return { engine: { scan: 'text', check, compile: () => resolver }, check };
}

describe('enginesFor', () => {
  it("uses the extension's own standard engines, and stand-ins for the others", () => {
    const exported = readExport({
      format: 1,
      distribution: { name: '@acme/tessere', version: '1.0.0' },
      dsl: '1.0.0',
      root: 'Service',
      components: [],
      expressions: {
        default: 'js',
        engines: {
          js: { package: '@tessere/expression-javascript', scan: 'code' },
          mus: { package: '@tessere/expression-mustache', scan: 'text' },
          pour: { package: '@tessere/expression-coffeescript', scan: 'text' },
          xq: { package: '@acme/expression-xquery', scan: 'text' },
        },
      },
    });
    const { engines, unchecked } = enginesFor(exported);
    expect(unchecked).toEqual(['xq']);
    expect(engines.js).toBeInstanceOf(CachingEngine);
    expect(engines.js?.check('1 +').errors).toHaveLength(1);
    expect(engines.pour?.scan).toBe('text');
    expect(engines.mus?.check('Hello {{name}}').errors).toEqual([]);
    expect(engines.xq).toBeInstanceOf(UncheckedEngine);
    expect(engines.xq?.scan).toBe('text');
  });

  // The export of a distribution whose engines have these helpers.
  function exportWith(js: object | undefined, mus: object | undefined) {
    return readExport({
      format: 1,
      distribution: { name: '@acme/tessere', version: '1.0.0' },
      dsl: '1.0.0',
      root: 'Service',
      components: [],
      expressions: {
        default: 'js',
        engines: {
          js: { package: '@tessere/expression-javascript', scan: 'code', ...(js === undefined ? {} : { util: js }) },
          mus: { package: '@tessere/expression-mustache', scan: 'text', ...(mus === undefined ? {} : { util: mus }) },
          pour: {
            package: '@tessere/expression-coffeescript',
            scan: 'text',
            ...(js === undefined ? {} : { util: js }),
          },
        },
      },
    });
  }

  it('checks util against the helpers the export describes (CORE-051)', () => {
    const { engines } = enginesFor(
      exportWith(
        { slug: { kind: 'function' }, uuid: { kind: 'function', varies: true } },
        { upper: { kind: 'function' } },
      ),
    );
    expect(engines.js?.check("util.slug('A b')").errors).toEqual([]);
    expect(engines.js?.check("util.slugify('A b')").errors[0]?.message).toBe(
      "util has no 'slugify'. It has: slug, uuid",
    );
    expect(engines.js?.check('util.uuid()').deterministic).toBe(false);
    expect(engines.pour?.check('util.uuid()').deterministic).toBe(false);
    expect(engines.pour?.check('util.slugify "A"').errors).toHaveLength(1);
    expect(engines.mus?.check('{{#util.upper}}a{{/util.upper}}').errors).toEqual([]);
    expect(engines.mus?.check('{{util.lower}}').errors).toHaveLength(1);
  });

  it("checks util.std, Tessere's own helpers, as the export describes them (CORE-053)", () => {
    const { description } = mountUtil(withStd({}));
    const { engines } = enginesFor(exportWith(description, description));
    expect(engines.js?.check('util.std.url.encode(name)').errors).toEqual([]);
    expect(engines.js?.check('util.std.url.escape(name)').errors[0]?.message).toBe(
      "util.std.url has no 'escape'. It has: decode, encode, query",
    );
    expect(engines.pour?.check('util.std.base64.encode "a"').errors).toEqual([]);
    expect(engines.js?.check('util.std.date.add(day, { days: 1 })').errors).toEqual([]);
    expect(engines.pour?.check('util.std.date.today()').errors[0]?.message).toMatch(
      /^util\.std\.date has no 'today'\. It has: add, between, /,
    );
    expect(engines.mus?.check('{{util.std.url.query}}').errors).toEqual([]);
    expect(engines.mus?.check('{{util.uuid}}').errors[0]?.message).toBe("util has no 'uuid'. It has: std");
  });

  it('checks no util for engines that the export says have no helpers', () => {
    const { engines } = enginesFor(exportWith({}, {}));
    expect(engines.js?.check('util.uuid()').reads).toEqual(['util.uuid']);
    expect(() => engines.js?.compile('util.uuid()', [])).toThrow("'util' is not available here");
  });

  it("checks util as it was built in, for the export of a distribution that doesn't describe helpers", () => {
    const { engines } = enginesFor(exportWith(undefined, undefined));
    expect(engines.js?.check("util.lodash.groupBy([], 'a')").errors).toEqual([]);
    expect(engines.js?.check('util.uuid()').deterministic).toBe(false);
    expect(engines.pour?.check('util.base64.encode "a"').errors).toEqual([]);
    expect(engines.js?.check('util.random()').errors).toHaveLength(1);
    expect(engines.mus?.check('{{util.uuid}}').reads).toEqual(['util.uuid']);
  });
});

describe('UncheckedEngine', () => {
  it('accepts every expression, without saying what it reads, and evaluates none', () => {
    const engine = new UncheckedEngine('code');
    expect(engine.check()).toEqual({ errors: [], warnings: [], reads: [], readsComplete: false, deterministic: true });
    expect(() => engine.compile()).toThrow("The editor checks expressions; it doesn't evaluate them");
  });
});

describe('CachingEngine', () => {
  it('checks an expression once for each scope, and gives what it kept after', () => {
    const { engine, check } = counting();
    const caching = new CachingEngine(engine);
    expect(caching.scan).toBe('text');
    expect(caching.check('a', ['x'])).toBe(CHECKED);
    expect(caching.check('a', ['x'])).toBe(CHECKED);
    caching.check('a', ['y']);
    caching.check('a');
    expect(check.mock.calls).toEqual([
      ['a', ['x']],
      ['a', ['y']],
      ['a', undefined],
    ]);
  });

  it('drops the checks used longest ago beyond its limit', () => {
    const { engine, check } = counting();
    const caching = new CachingEngine(engine, 2);
    caching.check('a');
    caching.check('b');
    caching.check('a');
    caching.check('c');
    check.mockClear();
    caching.check('a');
    caching.check('b');
    expect(check.mock.calls).toEqual([['b', undefined]]);
  });

  it('leaves compiling to the engine', async () => {
    const { engine } = counting();
    await expect(new CachingEngine(engine).compile('a', []).resolve({})).resolves.toBe(1);
  });
});
