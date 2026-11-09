import { describe, expect, it } from '@jest/globals';
import { ExpressionError } from '@tessere/core';
import { MustacheExpressionEngine } from './MustacheExpressionEngine';

const engine = new MustacheExpressionEngine();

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
    await expect(
      render('<ul>{{#params.users}}<li>{{name}}</li>{{/params.users}}</ul>'),
    ).resolves.toBe('<ul><li>Ann</li><li>Bob</li></ul>');
  });

  it('renders inverted sections', async () => {
    await expect(
      render('{{^params.empty}}none{{/params.empty}}'),
    ).resolves.toBe('none');
  });

  it('keeps text such as apostrophes and URLs', async () => {
    await expect(
      render("It's https://example.com/{{config.env}}"),
    ).resolves.toBe("It's https://example.com/PROD");
  });

  it('escapes HTML by default', async () => {
    await expect(render('{{params.title}}')).resolves.toBe(
      'A &lt;b&gt; &amp; C',
    );
  });

  it.each(['{{{params.html}}}', '{{&params.html}}'])(
    'does not escape %s',
    async (source) => {
      await expect(render(source)).resolves.toBe('<i>x</i>');
    },
  );

  it('always produces a string', async () => {
    await expect(render('{{params.users.length}}')).resolves.toBe('2');
  });

  it('reports a name missing from the context', async () => {
    await expect(engine.compile('{{a}}', ['a']).resolve({})).rejects.toThrow(
      "no value for 'a'",
    );
  });

  it('exposes only the names in scope', async () => {
    await expect(
      engine
        .compile('{{#a}}{{secret}}{{/a}}', ['a'])
        .resolve({ a: true, secret: 'x' }),
    ).resolves.toBe('');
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
    expect(
      engine.check('{{#params.users}}{{name}}{{/params.users}}'),
    ).toMatchObject({ reads: ['params.users'], readsComplete: false });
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
    expect(() => engine.compile('{{nope}}', ['a'])).toThrow(
      "'nope' is not available here. Available: a",
    );
  });

  it('allows names inside a section that are not in scope', () => {
    expect(() => engine.compile('{{#a}}{{name}}{{/a}}', ['a'])).not.toThrow();
  });
});

it('declares text scanning', () => {
  expect(engine.scan).toBe('text');
});
