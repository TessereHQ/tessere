import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, ExpressionScan, IExpressionEngine, IResolver } from '@tessere/core';
import { Dsl } from './Dsl';
import { expressionErrors } from './Expressions';
import { Expression, Template } from './Node';
import { Parser } from './Parser';
import { Tokenizer, TokenType, UnexpectedTokenException } from './Tokenizer';

// Reports an error at the position of the first "!" in the source.
class FakeEngine implements IExpressionEngine {
  constructor(readonly scan: ExpressionScan) {}

  check(source: string): ExpressionCheck {
    const index = source.indexOf('!');
    if (index === -1) {
      return {
        errors: [],
        warnings: [],
        reads: [],
        readsComplete: true,
        deterministic: true,
      };
    }
    const lines = source.slice(0, index).split('\n');
    return {
      errors: [
        {
          message: 'bad',
          line: lines.length - 1,
          column: lines.at(-1)?.length ?? 0,
        },
      ],
      warnings: [],
      reads: [],
      readsComplete: false,
      deterministic: true,
    };
  }

  compile(): IResolver {
    throw new Error('not used');
  }
}

const engines: ExpressionEngines = {
  default: 'js',
  engines: { js: new FakeEngine('code'), mus: new FakeEngine('text') },
};

function value(source: string, withEngines = engines): unknown {
  return new Parser(
    `P
  a = ${source}`,
    withEngines,
  ).parse()[0]?.attributes[0]?.value;
}

// The object `a` holds, whose one entry `k` has the value `source`.
function inObject(source: string, withEngines = engines): unknown {
  return new Parser(`P\n  a\n    k = ${source}`, withEngines).parse()[0]?.attributes[0]?.value;
}

function token(source: string) {
  return new Tokenizer(source, engines).getNextToken();
}

// The errors of a script's expressions that need no manifest.
function errorsOf(source: string, withEngines = engines) {
  return expressionErrors(new Parser(source, withEngines).parse(), withEngines);
}

function messagesOf(source: string, withEngines = engines): string[] {
  return errorsOf(source, withEngines).map(({ message }) => message);
}

describe('engine selector', () => {
  it('records no engine when none is selected', () => {
    expect(value('{{ a }}')).toMatchObject({ source: 'a', engine: null });
  });

  it('records the selected engine', () => {
    expect(value('(mus){{ a }}')).toMatchObject({
      source: 'a',
      engine: 'mus',
    });
  });

  it('allows an engine without being given any engines', () => {
    expect(new Parser('P\n  a = (x){{ b }}').parse()[0]?.attributes[0]).toMatchObject({
      name: 'a',
      value: { source: 'b', engine: 'x' },
    });
  });

  it('includes the selector when printed', () => {
    expect(new Expression('a', 'mus').toString()).toBe('(mus){{ a }}');
    expect(new Expression('a').toString()).toBe('{{ a }}');
  });

  it('works in lists and objects', () => {
    expect(value('[(mus){{ a }}, {{ b }}]')).toMatchObject({
      items: [{ engine: 'mus' }, { engine: null }],
    });
    expect(inObject('(mus){{ a }}')).toMatchObject({
      entries: [{ name: 'k', value: { engine: 'mus' } }],
    });
  });

  it('reports an unknown engine and lists the available ones', () => {
    expect(messagesOf('P\n  a = (nope){{ a }}')).toEqual(["Unknown expression engine 'nope'. Available: js, mus"]);
  });

  it('reports a default engine that does not exist', () => {
    expect(messagesOf('P\n  a = {{ a }}', { default: 'x', engines: {} })).toEqual([
      "Unknown expression engine 'x'. Available: none",
    ]);
  });

  it('leaves a selector in a string as plain text', () => {
    expect(value('"(mus){{ a }}"')).toMatchObject({
      parts: ['(mus)', { source: 'a', engine: null }],
    });
  });

  it('does not change how a block id is read', () => {
    expect(new Parser('A(b)\n  c = 1', engines).parse()[0]).toMatchObject({
      name: 'A',
      id: 'b',
    });
  });

  it.each(['( mus){{ a }}', '(mus) {{ a }}', '(){{ a }}'])('rejects the malformed selector %s', (source) => {
    expect(() => value(source)).toThrow(UnexpectedTokenException);
  });
});

describe('finding the end of an expression', () => {
  it.each([
    "(mus){{ It's {{name}} }}",
    '(mus){{ https://example.com/{{id}} }}',
    '(mus){{ a { b {{name}} }}',
    '(mus){{ a } b {{name}} }}',
    '(mus){{\n<ul>{{#u}}<li>{{n}}</li>{{/u}}</ul>\n}}',
    '(mus){{ {{{html}}} }}',
    '(mus){{{{{html}}}}}',
    '(mus){{ {{#a}}{{{b}}}{{/a}} }}',
  ])('scans %s as text', (source) => {
    const result = token(source);
    expect(result).toMatchObject({
      type: TokenType.LITERAL_EXPRESSION,
      value: source,
    });
  });

  it.each(['(js){{ a /* }} */ }}', "(js){{ a == '}}' }}", "{{ b('{') }}"])('scans %s as code', (source) => {
    expect(token(source).value).toBe(source);
  });

  it('uses the mode of the default engine', () => {
    const source = "{{ It's {{name}} }}";
    const tokenizer = new Tokenizer(source, {
      default: 'mus',
      engines: engines.engines,
    });
    expect(tokenizer.getNextToken().value).toBe(source);
  });

  it('scans as code without any engines', () => {
    expect(new Tokenizer("(mus){{ a == '}}' }}").getNextToken().value).toBe("(mus){{ a == '}}' }}");
  });

  it.each(['(mus){{ a', '(mus){{ {{a}}', "(js){{ 'a }}"])('reports the unterminated expression %s', (source) => {
    expect(() => token(source)).toThrow('Unterminated expression');
  });

  it('tracks lines after a multi-line selected expression', () => {
    const tokenizer = new Tokenizer('(mus){{\n a\n}} b', engines);
    tokenizer.getNextToken();
    expect(tokenizer.getNextToken()).toMatchObject({
      value: 'b',
      line: 2,
      cursor: 3,
    });
  });
});

describe('checking expressions', () => {
  it.each([
    ['P\n  a = {{ x! }}', 1, 10],
    ['P\n  a = "x {{ b! }}"', 1, 13],
    ['P\n  a = (mus){{ x! }}', 1, 15],
    ['P\n  a = {{\n    x\n    y!\n  }}', 3, 5],
    ['P\n  a = {{\n    x!\n  }}', 2, 5],
    ['P\r\n  a = {{\r\n    x!\r\n  }}', 2, 5],
  ])('reports the error at its place in the script: %j', (source, line, column) => {
    expect(errorsOf(source).map(({ message, location }) => ({ message, location }))).toEqual([
      { message: 'Invalid expression: bad', location: { file: null, importChain: [], line, column } },
    ]);
  });

  it('leaves the expressions to be checked: the parser only finds where they end', () => {
    expect(new Parser('P\n  a = {{ x! }}', engines).parse()).toHaveLength(1);
    expect(new Parser('P\n  a = (nope){{ x }}', engines).parse()).toHaveLength(1);
  });

  it('records where an expression is, and where its source starts', () => {
    expect(value('(mus){{  x }}')).toMatchObject({
      location: { line: 1, column: 6, end: { line: 1, column: 19 } },
      sourceStart: { line: 1, column: 15 },
    });
    expect(value('"a {{ b }}"')).toMatchObject({
      parts: [
        'a ',
        { location: { line: 1, column: 9, end: { line: 1, column: 16 } }, sourceStart: { line: 1, column: 12 } },
      ],
    });
  });

  it('checks an expression nested in a list or object', () => {
    expect(messagesOf('P\n  a = [{{ x! }}]')).toEqual(['Invalid expression: bad']);
    expect(messagesOf('P\n  a\n    k = {{ x! }}')).toEqual(['Invalid expression: bad']);
  });

  it('checks the default of a declaration, and every expression of a file', () => {
    expect(messagesOf('P\n  a: string = {{ x! }}\n  B\n    c = {{ y! }}\n    d = (nope){{ z }}')).toEqual([
      'Invalid expression: bad',
      'Invalid expression: bad',
      "Unknown expression engine 'nope'. Available: js, mus",
    ]);
  });

  it('checks the syntax of a file on its own, with its syntax errors, naming the file', async () => {
    const files: Record<string, string> = {
      'main.tess': 'P\n  a = {{ x! }}\n  b = ?\n  c = (nope){{ x }}',
    };
    const dsl = new Dsl({
      read: (path) => (files[path] === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(files[path])),
      manifests: [],
      engines,
      rootType: 'P',
    });
    expect((await dsl.checkSyntax('main.tess')).map((each) => each.toString())).toEqual([
      "main.tess:3:7: error DSL_SYNTAX: Unexpected token: '?'",
      'main.tess:2:11: error DSL_INVALID_EXPRESSION: Invalid expression: bad',
      "main.tess:4:7: error DSL_INVALID_EXPRESSION: Unknown expression engine 'nope'. Available: js, mus",
    ]);
    // A file that can't be read has no line to point at (DSL-131).
    expect((await dsl.checkSyntax('other.tess')).map((each) => each.toString())).toEqual([
      `error DSL_SCRIPT_NOT_FOUND: Cannot read the file ${resolve('other.tess')}: missing`,
    ]);
  });
});

describe('template strings', () => {
  it('splits text and expressions, in order', () => {
    expect(value('"a {{ b }} c {{ d }} e"')).toMatchObject({
      parts: ['a ', { source: 'b' }, ' c ', { source: 'd' }, ' e'],
    });
  });

  it('treats a string that is one expression as a template', () => {
    const template = value('"{{ a }}"');
    expect(template).toBeInstanceOf(Template);
    expect(template).toMatchObject({ parts: [{ source: 'a' }] });
  });

  it('prints as it was written', () => {
    expect(String(value("'a {{ b }}'"))).toBe("'a {{ b }}'");
  });

  it.each(['"plain"', '"a }} b"', '"a { b"', '"\\\\"'])('leaves %s as a plain string', (source) => {
    expect(value(source)).toBe(source);
  });

  it('does not start an expression at an escaped {{', () => {
    expect(value('"a \\{{ b }}"')).toBe('"a \\{{ b }}"');
  });

  it('finds an expression after one that is escaped', () => {
    expect(value('"\\{{ a {{ b }}"')).toMatchObject({
      parts: ['\\{{ a ', { source: 'b' }],
    });
  });

  it('starts an expression after an escaped backslash', () => {
    expect(value('"\\\\{{ a }}"')).toMatchObject({
      parts: ['\\\\', { source: 'a' }],
    });
  });

  it('finds the end as the default engine would', () => {
    expect(value('"{{ a == \'}}\' }} b"')).toMatchObject({
      parts: [{ source: "a == '}}'" }, ' b'],
    });
    expect(
      value('"{{ it\'s }}"', {
        default: 'mus',
        engines: { mus: new FakeEngine('text') },
      }),
    ).toMatchObject({ parts: [{ source: "it's" }] });
  });

  it('rejects an expression that does not close inside the string', () => {
    expect(() => value('"a {{ b"')).toThrow(
      'Unterminated expression in a string: write \\{{ for a literal {{ at line 2, position 10',
    );
  });

  it('finds templates inside lists and objects', () => {
    expect(value('["{{ a }}"]')).toMatchObject({
      items: [{ parts: [{ source: 'a' }] }],
    });
    expect(inObject('"{{ a }}"')).toMatchObject({
      entries: [{ value: { parts: [{ source: 'a' }] } }],
    });
  });

  it('leaves import paths alone', () => {
    const [root] = new Parser('P\n  A\n    import "./{{a}}.tess"').parse();
    expect(root?.children[0]?.children[0]?.path).toBe('./{{a}}.tess');
  });
});
