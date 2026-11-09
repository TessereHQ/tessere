import { describe, expect, it } from '@jest/globals';
import type {
  ExpressionCheck,
  ExpressionEngines,
  ExpressionScan,
  IExpressionEngine,
  IResolver,
} from '@tessere/core';
import { Expression, Template } from './Node';
import { Parser } from './Parser';
import { ParserLoader, ParserLoaderException } from './ParserLoader';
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
  return new Parser(`P {\n  a = ${source}\n}`, withEngines).parse()[0]
    ?.attributes[0]?.value;
}

function token(source: string) {
  return new Tokenizer(source, engines).getNextToken();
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
    expect(
      new Parser('P { a = (x){{ b }} }').parse()[0]?.attributes[0],
    ).toMatchObject({ name: 'a', value: { source: 'b', engine: 'x' } });
  });

  it('includes the selector when printed', () => {
    expect(new Expression('a', 'mus').toString()).toBe('(mus){{ a }}');
    expect(new Expression('a').toString()).toBe('{{ a }}');
  });

  it('works in lists and objects', () => {
    expect(value('[(mus){{ a }}, {{ b }}]')).toMatchObject({
      items: [{ engine: 'mus' }, { engine: null }],
    });
    expect(value('{ k = (mus){{ a }} }')).toMatchObject({
      entries: [{ name: 'k', value: { engine: 'mus' } }],
    });
  });

  it('rejects an unknown engine and lists the available ones', () => {
    expect(() => value('(nope){{ a }}')).toThrow(
      "Unknown expression engine 'nope'. Available: js, mus",
    );
  });

  it('rejects a default engine that does not exist', () => {
    expect(() => value('{{ a }}', { default: 'x', engines: {} })).toThrow(
      "Unknown expression engine 'x'",
    );
  });

  it('leaves a selector in a string as plain text', () => {
    expect(value('"(mus){{ a }}"')).toMatchObject({
      parts: ['(mus)', { source: 'a', engine: null }],
    });
  });

  it('does not change how a block id is read', () => {
    expect(new Parser('A(b) { c = 1 }', engines).parse()[0]).toMatchObject({
      name: 'A',
      id: 'b',
    });
  });

  it.each(['( mus){{ a }}', '(mus) {{ a }}', '(){{ a }}'])(
    'rejects the malformed selector %s',
    (source) => {
      expect(() => value(source)).toThrow(UnexpectedTokenException);
    },
  );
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

  it.each(['(js){{ a /* }} */ }}', "(js){{ a == '}}' }}", "{{ b('{') }}"])(
    'scans %s as code',
    (source) => {
      expect(token(source).value).toBe(source);
    },
  );

  it('uses the mode of the default engine', () => {
    const source = "{{ It's {{name}} }}";
    const tokenizer = new Tokenizer(source, {
      default: 'mus',
      engines: engines.engines,
    });
    expect(tokenizer.getNextToken().value).toBe(source);
  });

  it('scans as code without any engines', () => {
    expect(new Tokenizer("(mus){{ a == '}}' }}").getNextToken().value).toBe(
      "(mus){{ a == '}}' }}",
    );
  });

  it.each(['(mus){{ a', '(mus){{ {{a}}', "(js){{ 'a }}"])(
    'reports the unterminated expression %s',
    (source) => {
      expect(() => token(source)).toThrow('Unterminated expression');
    },
  );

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
  function failure(source: string): UnexpectedTokenException {
    try {
      new Parser(source, engines).parse();
    } catch (error) {
      if (error instanceof UnexpectedTokenException) return error;
      throw error;
    }
    throw new Error('Expected a failure');
  }

  it.each([
    ['P {\n  a = {{ x! }}\n}', 1, 10],
    ['P {\n  a = "x {{ b! }}"\n}', 1, 13],
    ['P {\n  a = (mus){{ x! }}\n}', 1, 15],
    ['P {\n  a = {{\n    x\n    y!\n  }}\n}', 3, 5],
    ['P {\n  a = {{\n    x!\n  }}\n}', 2, 5],
    ['P {\r\n  a = {{\r\n    x!\r\n  }}\r\n}', 2, 5],
  ])(
    'reports the error at its place in the script: %j',
    (source, line, cursor) => {
      const error = failure(source);
      expect(error.message).toContain('Invalid expression: bad');
      expect(error.message).toContain(
        `at line ${line + 1}, position ${cursor + 1}`,
      );
    },
  );

  it('points at the offending character', () => {
    expect(failure('P {\n  a = {{ x! }}\n}').getSnippet()).toBe(
      '\n  a = {{ x! }}\n          ^',
    );
  });

  it('does not check without engines', () => {
    expect(new Parser('P { a = {{ x! }} }').parse()).toHaveLength(1);
  });

  it('checks an expression nested in a list or object', () => {
    expect(() => value('[{{ x! }}]')).toThrow('Invalid expression');
    expect(() => value('{ k = {{ x! }} }')).toThrow('Invalid expression');
  });

  it('names the file through ParserLoader', async () => {
    const files: Record<string, string> = {
      'main.tess': 'P {\n  a = {{ x! }}\n}',
    };
    const loader = new ParserLoader(
      (path) => Promise.resolve(files[path] ?? ''),
      engines,
    );
    await expect(loader.load('main.tess')).rejects.toThrow(
      ParserLoaderException,
    );
    await expect(loader.load('main.tess')).rejects.toThrow(
      /main\.tess: Invalid expression: bad at line 2/,
    );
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

  it.each(['"plain"', '"a }} b"', '"a { b"', '"\\\\"'])(
    'leaves %s as a plain string',
    (source) => {
      expect(value(source)).toBe(source);
    },
  );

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
    expect(value('{ k = "{{ a }}" }')).toMatchObject({
      entries: [{ value: { parts: [{ source: 'a' }] } }],
    });
  });

  it('leaves import paths alone', () => {
    const [root] = new Parser(
      'P {\n  A [\n    import "./{{a}}.tess"\n  ]\n}',
    ).parse();
    expect(root?.children[0]?.children[0]?.path).toBe('./{{a}}.tess');
  });
});
