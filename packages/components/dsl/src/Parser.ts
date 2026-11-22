import type { ExpressionEngines } from '@tessere/core';
import {
  Attribute,
  EnvPlaceholder,
  FilePlaceholder,
  Expression,
  IdReference,
  ListValue,
  Node,
  ObjectValue,
  SecretPlaceholder,
  Template,
} from './Node';
import type { AttributeValue, FileSource, SourceLocation, SourceOrigin } from './Node';
import { InvalidExpressionException, Token, Tokenizer, TokenType, UnexpectedTokenException } from './Tokenizer';
import { unquote } from './Values';

// The offset of the first `{{` in a quoted string that is not written `\{{`,
// or -1 if there is none.
function unescapedExpressionStart(raw: string): number {
  for (let i = 1; i < raw.length - 1; i++) {
    if (raw.charAt(i) === '\\') {
      i++;
    } else if (raw.startsWith('{{', i)) {
      return i;
    }
  }
  return -1;
}

export const Keywords = {
  IMPORT: 'import',
  isKeyword(value: string): boolean {
    return value === 'import';
  },
  fromString(value: string): 'import' | null {
    return value === 'import' ? value : null;
  },
} as const;

// Each construct separates its entries in one way only:
// - 'newline': files, block bodies, collections and objects.
// - 'comma': lists. Only a comma separates items; newlines are just whitespace.
type Separator = 'newline' | 'comma';

export class Parser {
  private tokenizer: Tokenizer;
  private currentToken: Token;

  /**
   * @param engines When given, each expression is checked by its engine, and
   * a selector must name one of them.
   * @param origin The file being parsed, recorded in every source location.
   */
  constructor(
    private readonly source: string,
    private readonly engines?: ExpressionEngines,
    private readonly origin: SourceOrigin = { file: null, importChain: [] },
  ) {
    this.tokenizer = new Tokenizer(source, engines);
    this.currentToken = new Token(TokenType.NULL, null, 0, 0);
  }

  parse(): Node[] {
    const nodes: Node[] = [];
    this.tokenizer = new Tokenizer(this.source, this.engines);
    this.advance();
    this.parseEntries(TokenType.NULL, 'newline', () => {
      this.expect(TokenType.IDENTIFIER);
      const start = this.location();
      const name = this.value();
      this.advance();
      nodes.push(this.parseInstance(name, start));
    });
    return nodes;
  }

  private location(): SourceLocation {
    return {
      ...this.origin,
      line: this.currentToken.line,
      column: this.currentToken.cursor,
    };
  }

  private is(type: TokenType): boolean {
    return this.currentToken.type === type;
  }

  private expect(type: TokenType): void {
    if (!this.is(type)) {
      throw new UnexpectedTokenException(this.currentToken, this.source);
    }
  }

  private value(): string {
    if (this.currentToken.value === null) {
      throw new UnexpectedTokenException(this.currentToken, this.source);
    }
    return this.currentToken.value;
  }

  private advance(): void {
    this.currentToken = this.tokenizer.getNextToken();
  }

  private skipNewlines(): void {
    while (this.is(TokenType.NEW_LINE) || this.is(TokenType.WHITE_SPACE)) {
      this.advance();
    }
  }

  // Parses entries up to and including `close`.
  private parseEntries(close: TokenType, separator: Separator, parseEntry: () => void): void {
    this.skipNewlines();
    while (!this.is(close) && !this.is(TokenType.NULL)) {
      parseEntry();
      this.parseSeparator(close, separator);
    }
    this.expect(close);
    this.advance();
  }

  private parseSeparator(close: TokenType, separator: Separator): void {
    if (separator === 'comma') {
      this.parseCommaSeparator(close);
      return;
    }
    if (this.is(TokenType.SEPARATOR_COMMA)) {
      throw new UnexpectedTokenException(
        this.currentToken,
        this.source,
        "Unexpected ',': put each entry on its own line",
      );
    }
    const hadNewline = this.is(TokenType.NEW_LINE);
    this.skipNewlines();
    if (this.is(close) || this.is(TokenType.NULL)) {
      return;
    }
    if (!hadNewline) {
      throw new UnexpectedTokenException(this.currentToken, this.source);
    }
  }

  private parseCommaSeparator(close: TokenType): void {
    this.skipNewlines();
    if (this.is(close) || this.is(TokenType.NULL)) {
      return;
    }
    this.expect(TokenType.SEPARATOR_COMMA);
    const comma = this.currentToken;
    this.advance();
    this.skipNewlines();
    // A comma must be followed by another item: no trailing commas.
    if (this.is(close) || this.is(TokenType.NULL)) {
      throw new UnexpectedTokenException(comma, this.source);
    }
  }

  // Ids and object keys share a form: unlike other names, they may be hyphenated.
  private parseId(): string {
    if (!this.is(TokenType.IDENTIFIER) && !this.is(TokenType.IDENTIFIER_HYPHENATED)) {
      throw new UnexpectedTokenException(this.currentToken, this.source);
    }
    const id = this.value();
    this.advance();
    return id;
  }

  // An object key: a name in the form of an id, or any text quoted (DSL-036).
  private parseKey(): string {
    if (!this.is(TokenType.LITERAL_STRING)) {
      return this.parseId();
    }
    const raw = this.value();
    const offset = unescapedExpressionStart(raw);
    if (offset !== -1) {
      const { line, column } = this.positionAt(raw, offset);
      throw new UnexpectedTokenException(
        new Token(TokenType.LITERAL_STRING, raw, line, column),
        this.source,
        'A key cannot contain an expression: write \\{{ for a literal {{',
      );
    }
    this.advance();
    return unquote(raw);
  }

  // A block: its type, an id or a reference in parentheses, and a body. A
  // block whose id is a reference may leave out its body (DSL-105).
  private parseInstance(typeName: string, start: SourceLocation): Node {
    let id: string | null = null;
    let reference = false;
    if (this.is(TokenType.PAREN_OPEN)) {
      this.advance();
      if (this.is(TokenType.ID_REFERENCE)) {
        id = this.value().slice(1);
        reference = true;
        this.advance();
      } else {
        id = this.parseId();
      }
      this.expect(TokenType.PAREN_CLOSE);
      this.advance();
    }
    const node = Node.createInstance(typeName, id);
    node.location = start;
    node.reference = reference;
    if (reference && !this.is(TokenType.BLOCK_OPEN)) {
      node.hasBody = false;
      return node;
    }
    this.expect(TokenType.BLOCK_OPEN);
    this.advance();
    this.parseEntries(TokenType.BLOCK_CLOSE, 'newline', () => {
      this.parseBodyEntry(node);
    });
    return node;
  }

  private parseBodyEntry(node: Node): void {
    this.expect(TokenType.IDENTIFIER);
    const start = this.location();
    const name = this.value();
    this.advance();
    if (name === Keywords.IMPORT) {
      node.addChild(this.parseImport());
    } else if (this.is(TokenType.OPERATOR_ASSIGN)) {
      this.advance();
      this.skipNewlines();
      node.addAttribute(new Attribute(name, this.parseValue(), start));
    } else if (this.is(TokenType.LIST_OPEN)) {
      node.addChild(this.parseCollection(name, start));
    } else if (this.is(TokenType.PAREN_OPEN) || this.is(TokenType.BLOCK_OPEN)) {
      node.addChild(this.parseInstance(name, start));
    } else {
      throw new UnexpectedTokenException(this.currentToken, this.source);
    }
  }

  private parseCollection(name: string, start: SourceLocation): Node {
    this.advance();
    const node = Node.createCollection(name);
    node.location = start;
    this.parseEntries(TokenType.LIST_CLOSE, 'newline', () => {
      this.expect(TokenType.IDENTIFIER);
      const start = this.location();
      const entry = this.value();
      this.advance();
      node.addChild(entry === Keywords.IMPORT ? this.parseImport() : this.parseInstance(entry, start));
    });
    return node;
  }

  private parseImport(): Node {
    this.expect(TokenType.LITERAL_STRING);
    const path = this.value().slice(1, -1);
    this.advance();
    return Node.createImport(path);
  }

  private parseValue(): AttributeValue {
    if (this.is(TokenType.LITERAL_EXPRESSION)) {
      return this.parseExpression();
    }
    if (this.is(TokenType.LITERAL_STRING)) {
      return this.parseString();
    }
    if (this.is(TokenType.PLACEHOLDER_ENV)) {
      const start = this.location();
      const { name, defaultValue } = this.parsePlaceholder();
      return new EnvPlaceholder(name, defaultValue, start);
    }
    if (this.is(TokenType.PLACEHOLDER_SECRET)) {
      const start = this.location();
      return new SecretPlaceholder(this.parsePlaceholder().name, start);
    }
    if (this.is(TokenType.PLACEHOLDER_FILE)) {
      const start = this.location();
      const { source, path } = this.parseFilePlaceholder();
      return new FilePlaceholder(path, start, source);
    }
    if (this.is(TokenType.ID_REFERENCE)) {
      const reference = new IdReference(this.value().slice(1), this.location());
      this.advance();
      return reference;
    }
    if (this.is(TokenType.LIST_OPEN)) {
      return this.parseList();
    }
    if (this.is(TokenType.BLOCK_OPEN)) {
      return this.parseObject();
    }
    if (this.is(TokenType.LITERAL_NUMBER_INVALID)) {
      const raw = this.value();
      const hint = raw.includes('_') ? ': an underscore can only separate two digits, as in 30_000' : '';
      throw new UnexpectedTokenException(this.currentToken, this.source, `Invalid number '${raw}'${hint}`);
    }
    if (
      [
        TokenType.LITERAL_NUMBER_INTEGER,
        TokenType.LITERAL_NUMBER_FLOAT,
        TokenType.LITERAL_NUMBER_EXPONENT,
        TokenType.LITERAL_NUMBER_HEXADECIMAL,
        TokenType.LITERAL_NUMBER_BINARY,
        TokenType.LITERAL_NUMBER_OCTAL,
        TokenType.LITERAL_BOOLEAN,
        TokenType.LITERAL_NULL,
      ].includes(this.currentToken.type)
    ) {
      const value = this.value();
      this.advance();
      return value;
    }
    throw new UnexpectedTokenException(this.currentToken, this.source);
  }

  private parseExpression(): Expression {
    const raw = this.value();
    const open = raw.indexOf('{{');
    const engine = open === 0 ? null : raw.slice(1, open - 1);
    const expression = this.buildExpression(raw, engine, 0, open, raw.length);
    this.advance();
    return expression;
  }

  // `start` is where the expression begins, including any selector, `open`
  // where its `{{` is, and `end` where its `}}` ends.
  private buildExpression(raw: string, engine: string | null, start: number, open: number, end: number): Expression {
    const inner = raw.slice(open + 2, end - 2);
    const source = inner.trim();
    const offset = open + 2 + inner.length - inner.trimStart().length;
    this.checkExpression(raw, engine, source, offset);
    return new Expression(source, engine, {
      ...this.origin,
      ...this.positionAt(raw, start),
    });
  }

  private parseString(): string | Template {
    const raw = this.value();
    const parts = this.parseTemplateParts(raw);
    this.advance();
    return parts.length === 0 ? raw : new Template(raw, parts);
  }

  // Empty when the string holds no expressions. Only an unescaped `{{` starts
  // one, and any selector before it is just text (DSL-098).
  private parseTemplateParts(raw: string): (string | Expression)[] {
    const parts: (string | Expression)[] = [];
    const end = raw.length - 1;
    let text = 1;
    let i = 1;

    while (i < end) {
      if (raw.startsWith('\\{{', i)) {
        i += 3;
      } else if (raw.charAt(i) === '\\') {
        i += 2;
      } else if (raw.startsWith('{{', i)) {
        const length = this.tokenizer.measureExpression(raw.slice(i, end));
        if (length === null) {
          throw this.unterminatedTemplate(raw, i);
        }
        if (i > text) {
          parts.push(raw.slice(text, i));
        }
        parts.push(this.buildExpression(raw, null, i, i, i + length));
        i += length;
        text = i;
      } else {
        i++;
      }
    }

    if (parts.length > 0 && text < end) {
      parts.push(raw.slice(text, end));
    }
    return parts;
  }

  private unterminatedTemplate(raw: string, offset: number): UnexpectedTokenException {
    const { line, column } = this.positionAt(raw, offset);
    return new UnexpectedTokenException(
      new Token(TokenType.LITERAL_STRING, raw, line, column),
      this.source,
      'Unterminated expression in a string: write \\{{ for a literal {{',
    );
  }

  // Where `offset` in the current token's text falls in the script.
  private positionAt(raw: string, offset: number): { line: number; column: number } {
    const before = raw.slice(0, offset).split(/\r\n|\r|\n/);
    return {
      line: this.currentToken.line + before.length - 1,
      column: before.length === 1 ? this.currentToken.cursor + offset : (before.at(-1)?.length ?? 0),
    };
  }

  private checkExpression(raw: string, selector: string | null, source: string, offset: number): void {
    if (this.engines === undefined) {
      return;
    }
    const name = selector ?? this.engines.default;
    const engine = this.engines.engines[name];
    if (engine === undefined) {
      const available = Object.keys(this.engines.engines).join(', ');
      throw new InvalidExpressionException(
        this.currentToken,
        this.source,
        `Unknown expression engine '${name}'. Available: ${available}`,
      );
    }
    const [error] = engine.check(source).errors;
    if (error === undefined) {
      return;
    }

    // The engine's position is relative to the expression's source.
    const { line, column } = this.positionAt(raw, offset);
    throw new InvalidExpressionException(
      new Token(
        TokenType.LITERAL_EXPRESSION,
        raw,
        line + error.line,
        error.line === 0 ? column + error.column : error.column,
      ),
      this.source,
      `Invalid expression: ${error.message}`,
    );
  }

  // A placeholder's name and, for `%env(...)%`, its default (DSL-052). The
  // default is literal text: it cannot hold an expression, and a secret
  // cannot have one, since the default would put the secret in the script.
  private parsePlaceholder(): { name: string; defaultValue?: string } {
    const raw = this.value();
    const match = /^%[a-z]+\(([^\s,)]+)\s*(?:,\s*([\s\S]*?))?\s*\)%$/.exec(raw);
    const name = match?.[1] ?? '';
    const quoted = match?.[2];
    if (quoted === undefined) {
      this.advance();
      return { name };
    }

    const offset = raw.indexOf(quoted, name.length);
    const fail = (at: number, message: string) => {
      const { line, column } = this.positionAt(raw, at);
      return new UnexpectedTokenException(new Token(this.currentToken.type, raw, line, column), this.source, message);
    };
    if (this.is(TokenType.PLACEHOLDER_SECRET)) {
      throw fail(offset, 'A secret cannot have a default: the default would put the secret in the script');
    }
    const expression = unescapedExpressionStart(quoted);
    if (expression !== -1) {
      throw fail(offset + expression, 'A default cannot contain an expression: write \\{{ for a literal {{');
    }
    this.advance();
    return { name, defaultValue: unquote(quoted) };
  }

  // How a file placeholder reads its file, and its path: literal text, which
  // cannot hold an expression.
  private parseFilePlaceholder(): { source: FileSource; path: string } {
    const raw = this.value();
    const match = /^%(file|json|yaml)\(\s*([\s\S]*?)\s*\)%$/.exec(raw);
    const source = (match?.[1] ?? 'file') as FileSource;
    const quoted = match?.[2] ?? '""';
    const expression = unescapedExpressionStart(quoted);
    if (expression !== -1) {
      const { line, column } = this.positionAt(raw, raw.indexOf(quoted) + expression);
      throw new UnexpectedTokenException(
        new Token(this.currentToken.type, raw, line, column),
        this.source,
        'The path of a file cannot contain an expression: write \\{{ for a literal {{',
      );
    }
    this.advance();
    return { source, path: unquote(quoted) };
  }

  private parseList(): ListValue {
    this.advance();
    const items: AttributeValue[] = [];
    this.parseEntries(TokenType.LIST_CLOSE, 'comma', () => {
      items.push(this.parseValue());
    });
    return new ListValue(items);
  }

  private parseObject(): ObjectValue {
    this.advance();
    const entries: Attribute[] = [];
    this.parseEntries(TokenType.BLOCK_CLOSE, 'newline', () => {
      const start = this.location();
      const key = this.parseKey();
      this.expect(TokenType.OPERATOR_ASSIGN);
      this.advance();
      this.skipNewlines();
      entries.push(new Attribute(key, this.parseValue(), start));
    });
    return new ObjectValue(entries);
  }
}
