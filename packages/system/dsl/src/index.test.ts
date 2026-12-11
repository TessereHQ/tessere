import { describe, expect, it } from '@jest/globals';
import { Keywords, NodeKind, Parser, Tokenizer, TokenType, UnexpectedTokenException, visualize } from './index';

describe('Tokenizer', () => {
  it('recognizes literals, punctuation, identifiers and unknown characters', () => {
    const tokenizer = new Tokenizer('1e-2 2.5 0xFF 0b10 0o77 12 true false trueValue café ,{}[]()= @');
    const tokens = tokenizer.peekAhead(30);
    expect(tokens.map((token) => [token.type, token.value])).toEqual([
      [TokenType.LITERAL_NUMBER_EXPONENT, '1e-2'],
      [TokenType.LITERAL_NUMBER_FLOAT, '2.5'],
      [TokenType.LITERAL_NUMBER_HEXADECIMAL, '0xFF'],
      [TokenType.LITERAL_NUMBER_BINARY, '0b10'],
      [TokenType.LITERAL_NUMBER_OCTAL, '0o77'],
      [TokenType.LITERAL_NUMBER_INTEGER, '12'],
      [TokenType.LITERAL_BOOLEAN, 'true'],
      [TokenType.LITERAL_BOOLEAN, 'false'],
      [TokenType.IDENTIFIER, 'trueValue'],
      [TokenType.IDENTIFIER, 'café'],
      [TokenType.SEPARATOR_COMMA, ','],
      [TokenType.BLOCK_OPEN, '{'],
      [TokenType.BLOCK_CLOSE, '}'],
      [TokenType.LIST_OPEN, '['],
      [TokenType.LIST_CLOSE, ']'],
      [TokenType.PAREN_OPEN, '('],
      [TokenType.PAREN_CLOSE, ')'],
      [TokenType.OPERATOR_ASSIGN, '='],
      [TokenType.UNKNOWN, '@'],
      [TokenType.NULL, null],
    ]);
    expect(tokenizer.getNextToken()).toEqual(tokens[0]);
  });

  it('tracks positions across comments and all newline styles', () => {
    const tokenizer = new Tokenizer(' \t/*a\r\nb\rc\n*/name//x\r\nnext');
    expect(tokenizer.getNextToken()).toMatchObject({
      type: TokenType.IDENTIFIER,
      value: 'name',
      line: 3,
      cursor: 2,
    });
    expect(tokenizer.getNextToken()).toMatchObject({
      type: TokenType.NEW_LINE,
      line: 3,
      cursor: 9,
    });
    expect(tokenizer.getNextToken()).toMatchObject({
      value: 'next',
      line: 4,
      cursor: 0,
    });
    expect(tokenizer.getNextToken().type).toBe(TokenType.NULL);
    expect(tokenizer.isEOF()).toBe(true);
  });

  it('preserves escaped string contents and reports unterminated strings', () => {
    const tokenizer = new Tokenizer('"a\\"b"');
    expect(tokenizer.getNextToken().value).toBe('"a\\"b"');
    const invalid = new Tokenizer(' \r\n  "broken\n');
    expect(invalid.getNextToken().type).toBe(TokenType.NEW_LINE);
    try {
      invalid.getNextToken();
      throw new Error('Expected an exception');
    } catch (error) {
      expect(error).toBeInstanceOf(UnexpectedTokenException);
      if (!(error instanceof UnexpectedTokenException)) {
        throw error;
      }
      expect(error.message).toContain('Unterminated string literal: broken at line 2, position 3');
      expect(error.getSnippet()).toBe('\n  "broken\n  ^');
      expect(error.getToken().value).toBe('"broken');
    }
  });

  it('restores lookahead position after an error', () => {
    const tokenizer = new Tokenizer('first "broken');
    expect(() => tokenizer.peekAhead(2)).toThrow(UnexpectedTokenException);
    expect(tokenizer.getNextToken().value).toBe('first');
  });
});

describe('Parser', () => {
  it('visualizes tokens, attributes, and nested instances', () => {
    const result = visualize('Project(root)\n  name = "x"\n  Child');
    expect(result).toContain('=== Token Visualization ===');
    expect(result).toContain('Token: type=IDENTIFIER, value=Project');
    expect(result).toContain('=== AST Visualization ===\nTotal nodes: 1');
    expect(result).toContain('INSTANCE: Project(root)');
    expect(result).toContain('name = "x"');
    expect(result).toContain('INSTANCE: Child');
    expect(() => visualize('Project {')).toThrow(UnexpectedTokenException);
  });

  it('visualizes blocks, imports and the new value kinds', () => {
    const result = visualize(`Project
  a = %env(A)%
  b = %secret(B)%
  c = {{ config.c }}
  d = @my-id
  e = ["x", 1]
  f
    g-h = 2
  Items
    import "./a.tess"`);
    expect(result).toContain('a = %env(A)%');
    expect(result).toContain('b = %secret(B)%');
    expect(result).toContain('c = {{ config.c }}');
    expect(result).toContain('d = @my-id');
    expect(result).toContain('e = ["x", 1]');
    expect(result).toContain('f = { g-h = 2 }');
    // The parser reads a collection as a block: whether Items is one, the DSL
    // learns from the manifests (DSL-043).
    expect(result).toContain('INSTANCE: Items');
    expect(result).toContain('IMPORT: ./a.tess');
  });

  it('retains the keyword helpers', () => {
    expect(Keywords.isKeyword('import')).toBe(true);
    expect(Keywords.isKeyword('Import')).toBe(false);
    expect(Keywords.fromString('import')).toBe(Keywords.IMPORT);
    expect(Keywords.fromString('unknown')).toBeNull();
  });

  it('parses nested instances and literals', () => {
    const parser = new Parser(`Project(root)
  title = 'hello'
  count = 0x10
  enabled = true
  Child(first)
    Child
      x = 1.5e2
`);
    const nodes = parser.parse();
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      kind: NodeKind.Instance,
      name: 'Project',
      id: 'root',
      attributes: [
        { name: 'title', value: "'hello'" },
        { name: 'count', value: '0x10' },
        { name: 'enabled', value: 'true' },
      ],
      children: [
        {
          name: 'Child',
          id: 'first',
          children: [
            {
              name: 'Child',
              id: null,
              attributes: [{ name: 'x', value: '1.5e2' }],
            },
          ],
        },
      ],
    });
    expect(parser.parse()).toEqual(nodes);
  });

  it.each([
    'Project\n  value = [1, 2',
    'Project\n  value = "unterminated',
    'Project {',
    'Project\n  Child(id) {',
    'type Person { name string }',
    'Project\n  target = A.',
    'Project\n   a = 1',
    'Project\n\ta = 1',
    'Project\n  a = 1\n    b = 2',
    'Project\n  Child\n      a = 1',
  ])('reports malformed or unsupported input: %s', (source) => {
    expect(() => new Parser(source).parse()).toThrow(UnexpectedTokenException);
  });
});
