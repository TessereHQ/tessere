import { describe, expect, it } from '@jest/globals';
import { ExpressionError, withStd } from '@tessere/core';
import type { Util } from '@tessere/core';
import { ExpressionEngine } from './ExpressionEngine';

const engine = new ExpressionEngine();

const context = {
  config: { env: 'PROD' },
  params: {
    title: 'A <b> & C',
    html: '<i>x</i>',
    users: [{ name: 'Ann' }, { name: 'Bob' }],
    empty: [],
  },
};

const scope = ['config', 'params'];

function render(source: string): Promise<unknown> {
  return engine.compile(source, scope).resolve(context);
}

describe('rendering', () => {
  it('renders values and sections', async () => {
    await expect(render('<ul>{{#params.users}}<li>{{name}}</li>{{/params.users}}</ul>')).resolves.toBe(
      '<ul><li>Ann</li><li>Bob</li></ul>',
    );
  });

  it('renders inverted sections', async () => {
    await expect(render('{{^params.empty}}none{{/params.empty}}')).resolves.toBe('none');
  });

  it('keeps text such as apostrophes and URLs', async () => {
    await expect(render("It's https://example.com/{{config.env}}")).resolves.toBe("It's https://example.com/PROD");
  });

  it('escapes HTML by default', async () => {
    await expect(render('{{params.title}}')).resolves.toBe('A &lt;b&gt; &amp; C');
  });

  it.each(['{{{params.html}}}', '{{&params.html}}'])('does not escape %s', async (source) => {
    await expect(render(source)).resolves.toBe('<i>x</i>');
  });

  it('always produces a string', async () => {
    await expect(render('{{params.users.length}}')).resolves.toBe('2');
  });

  it('reports a name missing from the context', async () => {
    await expect(engine.compile('{{a}}', ['a']).resolve({})).rejects.toThrow("no value for 'a'");
  });

  it('exposes only the names in scope', async () => {
    await expect(engine.compile('{{#a}}{{secret}}{{/a}}', ['a']).resolve({ a: true, secret: 'x' })).resolves.toBe('');
  });
});

describe('check', () => {
  it('reports what a template reads', () => {
    expect(engine.check('{{config.env}} {{{params.a}}}')).toEqual({
      errors: [],
      warnings: [],
      reads: ['config.env', 'params.a'],
      readsComplete: true,
      deterministic: true,
    });
  });

  it('cannot tell everything a template with sections reads', () => {
    expect(engine.check('{{#params.users}}{{name}}{{/params.users}}')).toMatchObject({
      reads: ['params.users'],
      readsComplete: false,
    });
  });

  it.each([
    ['{{#a}}x', 'Unclosed section "a"', 0, 7],
    ['x\n{{/a}}', 'Unopened section "a"', 1, 0],
    ['a\nb {{c', 'Unclosed tag', 1, 5],
  ])('reports syntax errors in %j', (source, message, line, column) => {
    expect(engine.check(source).errors).toEqual([{ message, line, column }]);
  });

  it.each([
    '{{constructor}}',
    '{{{config.__proto__}}}',
    '{{#config.constructor.constructor}}x{{/config.constructor.constructor}}',
    '{{#a}}{{prototype}}{{/a}}',
  ])('refuses %s', (source) => {
    expect(engine.check(source).errors[0]?.message).toContain('is not allowed');
  });

  it('refuses partials', () => {
    expect(engine.check('x\n{{> other}}').errors).toEqual([
      { message: 'Partials are not supported', line: 1, column: 0 },
    ]);
  });
});

describe('compile', () => {
  it('throws for an invalid template, with its position', () => {
    expect(() => engine.compile('{{#a}}', ['a'])).toThrow(ExpressionError);
    try {
      engine.compile('a\n{{/b}}', ['b']);
    } catch (error) {
      expect(error).toMatchObject({ line: 1, column: 0 });
    }
  });

  it('refuses a top-level name that is not in scope', () => {
    expect(() => engine.compile('{{nope}}', ['a'])).toThrow("'nope' is not available here. Available: a");
  });

  it('allows names inside a section that are not in scope', () => {
    expect(() => engine.compile('{{#a}}{{name}}{{/a}}', ['a'])).not.toThrow();
  });
});

it('declares text scanning', () => {
  expect(engine.scan).toBe('text');
});

describe('util (CORE-051, EXMU-004)', () => {
  // Helpers written for Mustache: lambdas.
  const helpers: Util = {
    upper: {
      value: () => (text: string, render: (text: string) => string) => render(text).toUpperCase(),
      varies: false,
    },
    today: { value: () => '2026-12-11', varies: false },
    env: {
      value: function (this: { config: { env: string } }) {
        return this.config.env;
      },
      varies: false,
    },
    uuid: { value: () => 'a-random-id', varies: true },
  };
  const helped = engine.withUtil(helpers);

  it('calls a helper as a lambda, with the text of its section', async () => {
    const template = '{{#util.upper}}Hello {{params.users.0.name}}{{/util.upper}} on {{util.today}}';
    await expect(helped.compile(template, scope).resolve(context)).resolves.toBe('HELLO ANN on 2026-12-11');
  });

  it("calls a helper with the template's view as this", async () => {
    await expect(helped.compile('{{util.env}}', scope).resolve(context)).resolves.toBe('PROD');
  });

  it('reports a helper that is not mounted, at its place', () => {
    expect(helped.check('Hi\n {{util.lower}}').errors).toEqual([
      { message: "util has no 'lower'. It has: env, today, upper, uuid", line: 1, column: 1 },
    ]);
    expect(() => helped.compile('{{#util.lower}}a{{/util.lower}}', scope)).toThrow("util has no 'lower'");
  });

  it('does not report what it reads of util among the reads', () => {
    expect(helped.check('{{util.today}} {{params.title}}').reads).toEqual(['params.title']);
  });

  it.each([
    ['{{util.uuid}}', false],
    ['{{#params.users}}{{util.uuid}}{{/params.users}}', false],
    ['{{#util}}{{today}}{{/util}}', false],
    ['{{util.today}}', true],
    ['{{params.title}}', true],
  ])('reports whether %s is deterministic', (source, deterministic) => {
    expect(helped.check(source).deterministic).toBe(deterministic);
  });

  it('has no util without helpers', () => {
    expect(engine.check('{{util.today}}').reads).toEqual(['util.today']);
    expect(() => engine.compile('{{util.today}}', scope)).toThrow("'util' is not available here");
    expect(() => engine.withUtil({}).compile('{{util.today}}', scope)).toThrow("'util' is not available here");
  });

  it('refuses a scope that uses util, when it has helpers', () => {
    expect(() => helped.compile('a', ['util'])).toThrow("The name 'util' is reserved for the engine");
  });

  it('describes its helpers, and none without them', () => {
    expect(engine.util).toEqual({});
    expect(helped.util.uuid).toEqual({ kind: 'function', varies: true });
  });
});

describe("util.std, Tessere's own helpers (CORE-053)", () => {
  // As the runtime gives them to every engine, also one with no helpers of
  // the distribution's, as Mustache has in the Standard Distribution.
  const std = engine.withUtil(withStd({}));

  it('checks what a template reads of it', () => {
    expect(std.check('{{util.std.url.encode}}')).toMatchObject({ errors: [], reads: [], deterministic: true });
    expect(std.check('{{util.std.hash.sha256}}{{util.std.hmac.sha512}}')).toMatchObject({
      errors: [],
      reads: [],
      deterministic: true,
    });
    expect(std.check('{{util.std.url.escape}}').errors[0]?.message).toBe(
      "util.std.url has no 'escape'. It has: decode, encode, query",
    );
    expect(std.check('{{util.std.date.format}}')).toMatchObject({ errors: [], reads: [], deterministic: true });
    expect(std.check('{{util.uuid}}').errors[0]?.message).toBe("util has no 'uuid'. It has: std");
  });

  it('fails a tag that calls one of its functions, which a tag gives no text', async () => {
    const resolver = std.compile('{{util.std.url.encode}}', scope);
    await expect(Promise.resolve().then(() => resolver.resolve(context))).rejects.toThrow(
      'util.std.url.encode needs text, a number or a boolean',
    );
  });
});
