import { describe, expect, it } from '@jest/globals';
import { SpecRule, Token, Tokenizer, TokenType, UnexpectedTokenException } from './Tokenizer';

function tokenizeAll(source: string): Token[] {
  const tokenizer = new Tokenizer(source);
  const tokens: Token[] = [];
  for (;;) {
    const token = tokenizer.getNextToken();
    tokens.push(token);
    if (token.type === TokenType.NULL) {
      return tokens;
    }
  }
}

function assertTokens(source: string, expected: [TokenType, string | null][]): Token[] {
  const tokens = tokenizeAll(source);
  expect(tokens.map(({ type, value }) => [type, value])).toEqual(expected);
  return tokens;
}

const end: [TokenType, null] = [TokenType.NULL, null];
const id = TokenType.IDENTIFIER;
const newline = TokenType.NEW_LINE;

describe('Tokenizer original tests', () => {
  it('uses numeric token types while keeping diagnostic names readable', () => {
    expect(typeof TokenType.NEW_LINE).toBe('number');
    expect(TokenType.NEW_LINE).toBe(0);
    expect(TokenType.WHITE_SPACE).toBe(1);
    expect(new Token(TokenType.IDENTIFIER, 'foo', 0, 0).toString()).toBe(
      'Token: type=IDENTIFIER, value=foo, line=1, cursor=1',
    );
    expect(new SpecRule(/^,/, TokenType.SEPARATOR_COMMA).toString()).toBe('SpecRule(/^,/, SEPARATOR_COMMA)');
  });
  it('tracks a block comment containing a newline', () => {
    const tokens = assertTokens('f/* comment line 1\ncomment line 2 */', [[id, 'f'], end]);
    expect(tokens[1]).toMatchObject({ line: 1, cursor: 17 });
  });

  it('handles CRLF newlines', () => {
    const tokens = assertTokens('foo\r\nbar\r\n', [
      [id, 'foo'],
      [newline, '\r\n'],
      [id, 'bar'],
      [newline, '\r\n'],
      end,
    ]);
    expect(tokens[2]).toMatchObject({ line: 1, cursor: 0 });
    expect(tokens[4]).toMatchObject({ line: 2, cursor: 0 });
  });

  it('handles standalone carriage returns', () => {
    const tokens = assertTokens('foo\rbar', [[id, 'foo'], [newline, '\r'], [id, 'bar'], end]);
    expect(tokens[2]).toMatchObject({ line: 1, cursor: 0 });
  });

  it('tracks position after a multiline block comment', () => {
    const tokens = assertTokens('foo/* first\r\n  second */bar', [[id, 'foo'], [id, 'bar'], end]);
    expect(tokens[1]).toMatchObject({ line: 1, cursor: 11 });
    expect(tokens[2]).toMatchObject({ line: 1, cursor: 14 });
  });

  it('handles a line comment followed by CRLF', () => {
    const tokens = assertTokens('foo // comment\r\nbar', [[id, 'foo'], [newline, '\r\n'], [id, 'bar'], end]);
    expect(tokens[2]).toMatchObject({ line: 1, cursor: 0 });
  });

  it.each([
    [' \t\n  \n', [[newline, '\n'], [newline, '\n'], end]],
    ['foo\nbar\n', [[id, 'foo'], [newline, '\n'], [id, 'bar'], [newline, '\n'], end]],
    [
      'a,b,c',
      [[id, 'a'], [TokenType.SEPARATOR_COMMA, ','], [id, 'b'], [TokenType.SEPARATOR_COMMA, ','], [id, 'c'], end],
    ],
    ['foo // comment\nbar /* block\ncomment */baz', [[id, 'foo'], [newline, '\n'], [id, 'bar'], [id, 'baz'], end]],
    [
      '{[(,)]}',
      [
        [TokenType.BLOCK_OPEN, '{'],
        [TokenType.LIST_OPEN, '['],
        [TokenType.PAREN_OPEN, '('],
        [TokenType.SEPARATOR_COMMA, ','],
        [TokenType.PAREN_CLOSE, ')'],
        [TokenType.LIST_CLOSE, ']'],
        [TokenType.BLOCK_CLOSE, '}'],
        end,
      ],
    ],
    ['foo=42', [[id, 'foo'], [TokenType.OPERATOR_ASSIGN, '='], [TokenType.LITERAL_NUMBER_INTEGER, '42'], end]],
    ['foo=42.42', [[id, 'foo'], [TokenType.OPERATOR_ASSIGN, '='], [TokenType.LITERAL_NUMBER_FLOAT, '42.42'], end]],
    ['foo=4.5E-3', [[id, 'foo'], [TokenType.OPERATOR_ASSIGN, '='], [TokenType.LITERAL_NUMBER_EXPONENT, '4.5E-3'], end]],
    [
      'foo=0xdeadbeaf',
      [[id, 'foo'], [TokenType.OPERATOR_ASSIGN, '='], [TokenType.LITERAL_NUMBER_HEXADECIMAL, '0xdeadbeaf'], end],
    ],
    ['foo=0o1234', [[id, 'foo'], [TokenType.OPERATOR_ASSIGN, '='], [TokenType.LITERAL_NUMBER_OCTAL, '0o1234'], end]],
    [
      '"abc" \'def\' "a\\n\\t\\"b"',
      [
        [TokenType.LITERAL_STRING, '"abc"'],
        [TokenType.LITERAL_STRING, "'def'"],
        [TokenType.LITERAL_STRING, '"a\\n\\t\\"b"'],
        end,
      ],
    ],
    ['123 45.67', [[TokenType.LITERAL_NUMBER_INTEGER, '123'], [TokenType.LITERAL_NUMBER_FLOAT, '45.67'], end]],
    [
      '1e10 2.5E-3 42e+7',
      [
        [TokenType.LITERAL_NUMBER_EXPONENT, '1e10'],
        [TokenType.LITERAL_NUMBER_EXPONENT, '2.5E-3'],
        [TokenType.LITERAL_NUMBER_EXPONENT, '42e+7'],
        end,
      ],
    ],
    [
      '0xFF 0X10 0b1011 0B1100 0o77 0O12',
      [
        [TokenType.LITERAL_NUMBER_HEXADECIMAL, '0xFF'],
        [TokenType.LITERAL_NUMBER_HEXADECIMAL, '0X10'],
        [TokenType.LITERAL_NUMBER_BINARY, '0b1011'],
        [TokenType.LITERAL_NUMBER_BINARY, '0B1100'],
        [TokenType.LITERAL_NUMBER_OCTAL, '0o77'],
        [TokenType.LITERAL_NUMBER_OCTAL, '0O12'],
        end,
      ],
    ],
    ['true false', [[TokenType.LITERAL_BOOLEAN, 'true'], [TokenType.LITERAL_BOOLEAN, 'false'], end]],
    ['truefoo falsebar', [[id, 'truefoo'], [id, 'falsebar'], end]],
    ['foo $bar', [[id, 'foo'], [TokenType.UNKNOWN, '$'], [id, 'bar'], end]],
    [
      '"Hello αβγ world" \'Café naïve\' "Русский текст"',
      [
        [TokenType.LITERAL_STRING, '"Hello αβγ world"'],
        [TokenType.LITERAL_STRING, "'Café naïve'"],
        [TokenType.LITERAL_STRING, '"Русский текст"'],
        end,
      ],
    ],
    [
      'foo // Unicode αβγ comment\nbar /* Русский block こんにちは */baz',
      [[id, 'foo'], [newline, '\n'], [id, 'bar'], [id, 'baz'], end],
    ],
    [
      'type システム { nombre = "x" Benutzer_Name = true café = 3 }',
      [
        [id, 'type'],
        [id, 'システム'],
        [TokenType.BLOCK_OPEN, '{'],
        [id, 'nombre'],
        [TokenType.OPERATOR_ASSIGN, '='],
        [TokenType.LITERAL_STRING, '"x"'],
        [id, 'Benutzer_Name'],
        [TokenType.OPERATOR_ASSIGN, '='],
        [TokenType.LITERAL_BOOLEAN, 'true'],
        [id, 'café'],
        [TokenType.OPERATOR_ASSIGN, '='],
        [TokenType.LITERAL_NUMBER_INTEGER, '3'],
        [TokenType.BLOCK_CLOSE, '}'],
        end,
      ],
    ],
  ] satisfies [string, [TokenType, string | null][]][])('tokenizes %s', (source, expected) => {
    assertTokens(source, expected);
  });

  it.each([
    ["{{ a === '}}' }}", "{{ a === '}}' }}"],
    ['{{ `}}` }}', '{{ `}}` }}'],
    ['{{ { a: { b: 1 }} }}', '{{ { a: { b: 1 }} }}'],
    ['{{ a /* }} */ }}', '{{ a /* }} */ }}'],
    ['{{ a // }}\n}}', '{{ a // }}\n}}'],
    ['{{\n  a = 1\n  b = 2\n}}', '{{\n  a = 1\n  b = 2\n}}'],
    ['{{}}', '{{}}'],
  ])('reads %s as one expression token', (source, value) => {
    assertTokens(source, [[TokenType.LITERAL_EXPRESSION, value], end]);
  });

  it('tracks position after a multi-line expression', () => {
    const tokens = assertTokens('{{\n  a\n}} b', [[TokenType.LITERAL_EXPRESSION, '{{\n  a\n}}'], [id, 'b'], end]);
    expect(tokens[1]).toMatchObject({ line: 2, cursor: 3 });
  });

  it.each(['{{ a', "{{ 'a }}", '{{ a /* }}', '{{ `a }}'])('reports the unterminated expression %s', (source) => {
    expect(() => tokenizeAll(source)).toThrow('Unterminated expression');
  });

  it.each([
    ['%env(MODE)%', TokenType.PLACEHOLDER_ENV],
    ['%env(PORT, "8080")%', TokenType.PLACEHOLDER_ENV],
    ["%env(A , 'a)%b' )%", TokenType.PLACEHOLDER_ENV],
    ['%secret(MY-SECRET)%', TokenType.PLACEHOLDER_SECRET],
    // The parser rejects a secret's default, with a clearer message.
    ['%secret(A, "x")%', TokenType.PLACEHOLDER_SECRET],
    ['@my_id-2', TokenType.ID_REFERENCE],
    ['my-http-connector', TokenType.IDENTIFIER_HYPHENATED],
    ['true-x', TokenType.IDENTIFIER_HYPHENATED],
    ['null', TokenType.LITERAL_NULL],
    ['null-x', TokenType.IDENTIFIER_HYPHENATED],
    ['nullable', TokenType.IDENTIFIER],
  ])('reads %s as a single token', (source, type) => {
    assertTokens(source, [[type, source], end]);
  });

  it.each([
    ['@', [[TokenType.UNKNOWN, '@'], end]],
    [
      '%env()%',
      [
        [TokenType.UNKNOWN, '%'],
        [id, 'env'],
        [TokenType.PAREN_OPEN, '('],
        [TokenType.PAREN_CLOSE, ')'],
        [TokenType.UNKNOWN, '%'],
        end,
      ],
    ],
  ] satisfies [string, [TokenType, string | null][]][])('keeps malformed %s unknown', (source, expected) => {
    assertTokens(source, expected);
  });

  it('peeks ahead without advancing', () => {
    const tokenizer = new Tokenizer('a,b,c');
    expect(tokenizer.peekAhead(3).map((token) => token.value)).toEqual(['a', ',', 'b']);
    expect(tokenizer.getNextToken().value).toBe('a');
  });

  it('reports end of an empty source', () => {
    const tokenizer = new Tokenizer('');
    expect(tokenizer.isEOF()).toBe(true);
    expect(tokenizer.hasMoreTokens()).toBe(false);
    expect(tokenizer.peek().type).toBe(TokenType.NULL);
  });

  it.each([
    ['Test(test) { message = "unterminated }', 0, 23],
    ['Test(test) {\n  message = "unterminated\n  name = other', 1, 12],
  ])('reports an unterminated string in %s', (source, line, cursor) => {
    try {
      tokenizeAll(source);
      throw new Error('Expected an exception');
    } catch (error) {
      expect(error).toBeInstanceOf(UnexpectedTokenException);
      if (!(error instanceof UnexpectedTokenException)) {
        throw error;
      }
      expect(error.message).toContain('Unterminated string literal');
      expect(error.message).toContain(`at line ${line + 1}, position ${cursor + 1}`);
      expect(error.getToken()).toMatchObject({
        type: TokenType.LITERAL_STRING,
        line,
        cursor,
      });
    }
  });
});

describe('negative numbers', () => {
  it.each([
    ['-1', TokenType.LITERAL_NUMBER_INTEGER],
    ['-1.5', TokenType.LITERAL_NUMBER_FLOAT],
    ['-2e3', TokenType.LITERAL_NUMBER_EXPONENT],
  ])('reads %s as one token', (source, type) => {
    expect(new Tokenizer(source).getNextToken()).toMatchObject({
      type,
      value: source,
    });
  });

  it('does not change a hyphenated id', () => {
    expect(new Tokenizer('a-1').getNextToken().value).toBe('a-1');
  });
});

describe('numeric separators', () => {
  it.each([
    ['30_000', TokenType.LITERAL_NUMBER_INTEGER],
    ['-1_000_000', TokenType.LITERAL_NUMBER_INTEGER],
    ['1_000.000_5', TokenType.LITERAL_NUMBER_FLOAT],
    ['1_0e1_0', TokenType.LITERAL_NUMBER_EXPONENT],
    ['2.5_5E-1_0', TokenType.LITERAL_NUMBER_EXPONENT],
    ['0xFF_FF', TokenType.LITERAL_NUMBER_HEXADECIMAL],
    ['0b1010_0001', TokenType.LITERAL_NUMBER_BINARY],
    ['0o7_7', TokenType.LITERAL_NUMBER_OCTAL],
  ])('reads %s as one number', (source, type) => {
    expect(new Tokenizer(source).getNextToken()).toMatchObject({ type, value: source });
  });

  it.each([
    '30__000',
    '30_',
    '1_.5',
    '1._5',
    '1_e5',
    '1e_5',
    '1e+_5',
    '0x_FF',
    '0b_1',
    '0_1',
    '-0_1',
    '1.',
    '1.5.2',
    '30abc',
    '0xFFG',
  ])('reads %s as one invalid number', (source) => {
    expect(new Tokenizer(source).getNextToken()).toMatchObject({
      type: TokenType.LITERAL_NUMBER_INVALID,
      value: source,
    });
  });

  it('reads an underscore before the digits as a name, as JavaScript does', () => {
    expect(new Tokenizer('_30').getNextToken()).toMatchObject({ type: TokenType.IDENTIFIER, value: '_30' });
  });

  it('ends a number at a separator or a bracket', () => {
    assertTokens('[1_0, 2_0]', [
      [TokenType.LIST_OPEN, '['],
      [TokenType.LITERAL_NUMBER_INTEGER, '1_0'],
      [TokenType.SEPARATOR_COMMA, ','],
      [TokenType.LITERAL_NUMBER_INTEGER, '2_0'],
      [TokenType.LIST_CLOSE, ']'],
      end,
    ]);
  });
});

describe('the notation of schemas, and items', () => {
  it('reads a colon, a question mark, a pipe and the dash of an item, but not a minus sign', () => {
    assertTokens('a?: "x" |\n- b = -1', [
      [id, 'a'],
      [TokenType.QUESTION, '?'],
      [TokenType.COLON, ':'],
      [TokenType.LITERAL_STRING, '"x"'],
      [TokenType.PIPE, '|'],
      [newline, '\n'],
      [TokenType.ITEM, '-'],
      [id, 'b'],
      [TokenType.OPERATOR_ASSIGN, '='],
      [TokenType.LITERAL_NUMBER_INTEGER, '-1'],
      end,
    ]);
  });
});
