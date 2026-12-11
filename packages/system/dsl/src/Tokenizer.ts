import type { ExpressionScan } from '@tessere/core';
import type { FileSource } from './Node';

/**
 * How the expressions of each engine are scanned for their end (DSL-090),
 * by selector, and the selector of the default engine: all that reading a
 * script needs of its engines. The engines themselves give it.
 */
export type ExpressionScans = {
  readonly default: string;
  readonly engines: Readonly<Record<string, { readonly scan: ExpressionScan }>>;
};

export enum TokenType {
  NEW_LINE,
  WHITE_SPACE,
  SEPARATOR_COMMA,
  COMMENT_LINE,
  COMMENT_BLOCK,
  BLOCK_OPEN,
  BLOCK_CLOSE,
  LIST_OPEN,
  LIST_CLOSE,
  PAREN_OPEN,
  PAREN_CLOSE,
  OPERATOR_ASSIGN,
  // `:` after a property's name or a schema block's header, `?` after the
  // name of a property that may be left out, and `|` between the values of
  // an enum (DSL-116).
  COLON,
  QUESTION,
  PIPE,
  // `- ` at the start of a list's item (DSL-032).
  ITEM,
  LITERAL_STRING,
  LITERAL_NUMBER_EXPONENT,
  LITERAL_NUMBER_FLOAT,
  LITERAL_NUMBER_INTEGER,
  LITERAL_NUMBER_HEXADECIMAL,
  LITERAL_NUMBER_BINARY,
  LITERAL_NUMBER_OCTAL,
  LITERAL_NUMBER_INVALID,
  LITERAL_BOOLEAN,
  LITERAL_NULL,
  LITERAL_EXPRESSION,
  PLACEHOLDER_ENV,
  PLACEHOLDER_SECRET,
  PLACEHOLDER_FILE,
  ID_REFERENCE,
  IDENTIFIER,
  IDENTIFIER_HYPHENATED,
  UNKNOWN,
  NULL,
}

export class Token {
  constructor(
    public type: TokenType,
    public value: string | null,
    public line: number,
    public cursor: number,
  ) {}

  toString(): string {
    return `Token: type=${TokenType[this.type]}, value=${this.value}, line=${this.line + 1}, cursor=${this.cursor + 1}`;
  }
}

export class UnexpectedTokenException extends Error {
  /** What is wrong, without the position or the script's text. */
  public readonly reason: string;
  private readonly snippet: string;

  constructor(
    private readonly token: Token,
    source?: string,
    customMessage?: string,
  ) {
    const reason = customMessage ?? `Unexpected token: '${token.value}'`;
    let snippet = '';
    if (source !== undefined && token.line >= 0) {
      const lines = source.replace(/\r\n|\r/g, '\n').split('\n');
      const errorLine = lines[token.line] ?? '';
      const pointer = errorLine.length > 0 ? `${' '.repeat(token.cursor)}^` : '';
      snippet = `\n${errorLine}\n${pointer}`;
    }
    super(`${reason} at line ${token.line + 1}, position ${token.cursor + 1}${snippet}`);
    this.name = 'UnexpectedTokenException';
    this.reason = reason;
    this.snippet = snippet;
  }

  getToken(): Token {
    return this.token;
  }

  getSnippet(): string {
    return this.snippet;
  }
}

export class SpecRule {
  constructor(
    public regexp: RegExp,
    public type: TokenType,
  ) {}

  toString(): string {
    return `SpecRule(${this.regexp}, ${TokenType[this.type]})`;
  }
}

// Names support UTF-8 / Unicode letters, with digits after the first character.
const NAME_START = '_A-Za-z\\u00C0-\\uFFFF';
const NAME_PART = '_A-Za-z0-9\\u00C0-\\uFFFF';
// Ids may also contain hyphens.
const ID = `[${NAME_START}][-${NAME_PART}]*`;

// Number literals follow JavaScript (DSL-104): digits may be grouped with an
// underscore, which must stand between two digits, and not after a leading 0.
const DIGITS = '\\d(?:_?\\d)*';
const INTEGER_PART = `-?(?!0_)${DIGITS}`;
const HEX_DIGITS = '[0-9a-fA-F](?:_?[0-9a-fA-F])*';
// A number must not run into a name or another dot, so that `30__000` or
// `1.5.2` is one invalid number rather than a number and something else.
const NUMBER_END = `(?![${NAME_PART}.])`;

// Spec rules are ordered by precedence!
const spec: SpecRule[] = [
  // Line endings: treat CRLF as one newline, while also supporting LF and CR
  new SpecRule(/^(\r\n|\n|\r)/, TokenType.NEW_LINE),

  // Whitespace (spaces and tabs only, not newlines)
  new SpecRule(/^[ \t]+/, TokenType.WHITE_SPACE),

  // Separator
  new SpecRule(/^,/, TokenType.SEPARATOR_COMMA),

  // Comments
  new SpecRule(/^\/\/[^\n\r]*/, TokenType.COMMENT_LINE),
  new SpecRule(/^\/\*[\s\S]*?\*\//, TokenType.COMMENT_BLOCK),

  // Expression, with an optional engine selector: must precede BLOCK_OPEN and
  // PAREN_OPEN
  new SpecRule(new RegExp(`^(\\(${ID}\\))?\\{\\{`), TokenType.LITERAL_EXPRESSION),

  // Placeholders, such as %env(NAME)% and %env(NAME, "default")%. The rule
  // matches up to the name; the tokenizer reads the rest (DSL-052).
  new SpecRule(new RegExp(`^%env\\(${ID}`), TokenType.PLACEHOLDER_ENV),
  new SpecRule(new RegExp(`^%secret\\(${ID}`), TokenType.PLACEHOLDER_SECRET),
  // %file("path"), %json("path") and %yaml("path"): the rule matches up to
  // the parenthesis; the tokenizer reads the path, a string, and the closing )%.
  new SpecRule(/^%(?:file|json|yaml)\(/, TokenType.PLACEHOLDER_FILE),

  // Reference to an id
  new SpecRule(new RegExp(`^@${ID}`), TokenType.ID_REFERENCE),

  // Block / List / Parentheses
  new SpecRule(/^\{/, TokenType.BLOCK_OPEN),
  new SpecRule(/^\}/, TokenType.BLOCK_CLOSE),

  new SpecRule(/^\[/, TokenType.LIST_OPEN),
  new SpecRule(/^\]/, TokenType.LIST_CLOSE),

  new SpecRule(/^\(/, TokenType.PAREN_OPEN),
  new SpecRule(/^\)/, TokenType.PAREN_CLOSE),

  // Assignment
  new SpecRule(/^=/, TokenType.OPERATOR_ASSIGN),

  // The notation of schemas, and items of lists. An item's dash is followed
  // by a space, so that it is never the sign of a number.
  new SpecRule(/^:/, TokenType.COLON),
  new SpecRule(/^\?/, TokenType.QUESTION),
  new SpecRule(/^\|/, TokenType.PIPE),
  new SpecRule(/^-(?= )/, TokenType.ITEM),

  // Strings
  new SpecRule(/^["']/, TokenType.LITERAL_STRING),

  // Number with exponent (e.g., 1.23e-4, 2E10, 1e1_0)
  new SpecRule(
    new RegExp(`^${INTEGER_PART}(\\.${DIGITS})?[eE][+-]?${DIGITS}${NUMBER_END}`),
    TokenType.LITERAL_NUMBER_EXPONENT,
  ),

  // Float: must have a decimal point (e.g., 1.5, 1_000.25)
  new SpecRule(new RegExp(`^${INTEGER_PART}\\.${DIGITS}${NUMBER_END}`), TokenType.LITERAL_NUMBER_FLOAT),

  // Hexadecimal number (0xFF, 0XFF, 0xFF_FF)
  new SpecRule(new RegExp(`^0[xX]${HEX_DIGITS}${NUMBER_END}`), TokenType.LITERAL_NUMBER_HEXADECIMAL),

  // Binary number (0b1010, 0B1010, 0b1010_0001)
  new SpecRule(new RegExp(`^0[bB][01](?:_?[01])*${NUMBER_END}`), TokenType.LITERAL_NUMBER_BINARY),

  // Octal number (0o77, 0O77, 0o7_7)
  new SpecRule(new RegExp(`^0[oO][0-7](?:_?[0-7])*${NUMBER_END}`), TokenType.LITERAL_NUMBER_OCTAL),

  // Integer: no decimal point (e.g., 42, 30_000)
  new SpecRule(new RegExp(`^${INTEGER_PART}${NUMBER_END}`), TokenType.LITERAL_NUMBER_INTEGER),

  // Anything else that starts as a number, such as 30__000, 30_ or 0x_FF: one
  // token, so that the parser can say the number is invalid.
  new SpecRule(new RegExp(`^-?\\d(?:[eE][+-]|[${NAME_PART}.])*`), TokenType.LITERAL_NUMBER_INVALID),

  // Hyphenated identifier: only valid as an id or object key, which the parser
  // enforces. Must precede LITERAL_BOOLEAN, or "true-x" would match as "true".
  new SpecRule(new RegExp(`^[${NAME_START}][${NAME_PART}]*-[-${NAME_PART}]*`), TokenType.IDENTIFIER_HYPHENATED),

  // Boolean
  new SpecRule(/^(true|false)\b/, TokenType.LITERAL_BOOLEAN),

  // Null
  new SpecRule(/^null\b/, TokenType.LITERAL_NULL),

  // Identifier
  new SpecRule(new RegExp(`^[${NAME_START}][${NAME_PART}]*`), TokenType.IDENTIFIER),
];

// How each file placeholder is written, for the errors that show it.
const FILE_EXAMPLES: Readonly<Record<FileSource, string>> = {
  file: '%file("prompt.md")%',
  json: '%json("rates.json")%',
  yaml: '%yaml("rates.yaml")%',
};

export class Tokenizer {
  private index = 0;
  private cursor = 0;
  private line = 0;
  private readonly source: string;
  private readonly engines: ExpressionScans | undefined;

  constructor(source: string, engines?: ExpressionScans) {
    this.source = source;
    this.engines = engines;
  }

  isEOF(): boolean {
    return this.index === this.source.length;
  }

  hasMoreTokens(): boolean {
    return this.index < this.source.length;
  }

  peek(): Token {
    while (this.hasMoreTokens()) {
      const source = this.source.slice(this.index);
      let skipped = false;

      for (const rule of spec) {
        const match = rule.regexp.exec(source);

        if (match === null) {
          continue;
        }

        let value = match[0];
        if (rule.type === TokenType.LITERAL_STRING) {
          value = this.extractString(source, source.charAt(0));
        } else if (rule.type === TokenType.LITERAL_EXPRESSION) {
          value = this.extractExpression(source, match[0].length);
        } else if (rule.type === TokenType.PLACEHOLDER_ENV || rule.type === TokenType.PLACEHOLDER_SECRET) {
          value = this.extractPlaceholder(source, match[0].length, rule.type);
        } else if (rule.type === TokenType.PLACEHOLDER_FILE) {
          value = this.extractFilePlaceholder(source, match[0].length);
        }

        const token = new Token(rule.type, value, this.line, this.cursor);

        if (
          rule.type === TokenType.WHITE_SPACE ||
          rule.type === TokenType.COMMENT_LINE ||
          rule.type === TokenType.COMMENT_BLOCK
        ) {
          this.advance(token);
          skipped = true;
          break;
        }
        return token;
      }

      if (!skipped) {
        return new Token(TokenType.UNKNOWN, source.charAt(0), this.line, this.cursor);
      }
    }

    return new Token(TokenType.NULL, null, this.line, this.cursor);
  }

  advance(token: Token): void {
    if (token.value === null || token.value.length === 0) {
      throw new Error('Cannot advance a tokenizer by an empty token');
    }

    for (let i = 0; i < token.value.length; i++) {
      const character = token.value.charAt(i);

      if (character === '\r') {
        if (token.value.charAt(i + 1) === '\n') {
          i++;
        }
        this.line++;
        this.cursor = 0;
      } else if (character === '\n') {
        this.line++;
        this.cursor = 0;
      } else {
        this.cursor++;
      }
    }

    this.index += token.value.length;
  }

  /**
   * Moves past the rest of the line it is at, without reading its tokens, as
   * after a token that can't be read, such as a string that isn't closed.
   */
  skipLine(): void {
    const rest = this.source.slice(this.index);
    const end = /\r\n|\n|\r/.exec(rest);
    if (end === null) {
      this.index = this.source.length;
      this.cursor += rest.length;
      return;
    }
    this.index += end.index + end[0].length;
    this.line++;
    this.cursor = 0;
  }

  getNextToken(token: Token = this.peek()): Token {
    if (token.type !== TokenType.NULL) {
      this.advance(token);
    }

    return token;
  }

  peekAhead(numberOfTokens: number): Token[] {
    const tokens: Token[] = [];
    const { index, cursor, line } = this;

    try {
      while (tokens.length < numberOfTokens) {
        const token = this.getNextToken();

        tokens.push(token);

        if (token.type === TokenType.NULL) {
          break;
        }
      }

      return tokens;
    } finally {
      this.index = index;
      this.cursor = cursor;
      this.line = line;
    }
  }

  // The rest of a placeholder after its name: an optional default, which is a
  // string literal after a comma, and the closing `)%`. The whole placeholder
  // stays on one line.
  private extractPlaceholder(source: string, start: number, type: TokenType): string {
    let i = start;
    const skipSpaces = () => {
      while (source.charAt(i) === ' ' || source.charAt(i) === '\t') {
        i++;
      }
    };
    const fail = (message: string) =>
      new UnexpectedTokenException(new Token(type, source.charAt(i), this.line, this.cursor + i), this.source, message);

    skipSpaces();
    if (source.charAt(i) === ',') {
      i++;
      skipSpaces();
      const quote = source.charAt(i);
      if (quote !== '"' && quote !== "'") {
        throw fail('The default of a placeholder must be a string, as in %env(PORT, "8080")%');
      }
      i += this.extractString(source.slice(i), quote).length;
      skipSpaces();
    }
    if (!source.startsWith(')%', i)) {
      throw fail('Expected )% to close the placeholder, as in %env(NAME)% or %env(NAME, "default")%');
    }
    return source.slice(0, i + 2);
  }

  // The rest of a file placeholder after `%file(`, `%json(` or `%yaml(`: its
  // path, a string literal, and the closing `)%`, on one line.
  private extractFilePlaceholder(source: string, start: number): string {
    const example = FILE_EXAMPLES[source.slice(1, start - 1) as FileSource];
    let i = start;
    const skipSpaces = () => {
      while (source.charAt(i) === ' ' || source.charAt(i) === '\t') {
        i++;
      }
    };
    const fail = (message: string) =>
      new UnexpectedTokenException(
        new Token(TokenType.PLACEHOLDER_FILE, source.charAt(i), this.line, this.cursor + i),
        this.source,
        message,
      );

    skipSpaces();
    const quote = source.charAt(i);
    if (quote !== '"' && quote !== "'") {
      throw fail(`The path of a file must be a string, as in ${example}`);
    }
    i += this.extractString(source.slice(i), quote).length;
    skipSpaces();
    if (!source.startsWith(')%', i)) {
      throw fail(`Expected )% to close the placeholder, as in ${example}`);
    }
    return source.slice(0, i + 2);
  }

  private extractString(source: string, delimiter: string): string {
    let i = 1;

    while (i < source.length) {
      const character = source.charAt(i);

      if (character === delimiter) {
        return source.slice(0, i + 1);
      }
      if (character === '\n' || character === '\r') {
        break;
      }
      if (character === '\\' && i + 1 < source.length) {
        i += 2;
      } else {
        i++;
      }
    }

    const value = source.slice(0, i);

    throw new UnexpectedTokenException(
      new Token(TokenType.LITERAL_STRING, value, this.line, this.cursor),
      this.source,
      `Unterminated string literal: ${value.slice(1)}`,
    );
  }

  /**
   * The length of the default-engine expression that starts `text`, up to and
   * including its `}}`, or null if it never closes.
   */
  measureExpression(text: string): number | null {
    try {
      return this.extractExpression(text, 2).length;
    } catch (error) {
      if (error instanceof UnexpectedTokenException) {
        return null;
      }
      throw error;
    }
  }

  // An expression's contents are not tokenized, only scanned for the closing
  // "}}". How depends on the engine selected (DSL-090).
  private extractExpression(source: string, start: number): string {
    const selector = source.slice(1, start - 3);
    const name = start > 2 ? selector : this.engines?.default;
    const scan = name === undefined ? 'code' : this.engines?.engines[name]?.scan;
    return scan === 'text' ? this.extractTextExpression(source, start) : this.extractCodeExpression(source, start);
  }

  // Finds the first "}}" outside any "{{ }}" pair; everything else is text.
  private extractTextExpression(source: string, start: number): string {
    const open: number[] = [];
    let i = start;

    while (i < source.length) {
      if (source.startsWith('{{', i)) {
        const length = source.startsWith('{{{', i) ? 3 : 2;
        open.push(length);
        i += length;
      } else if (source.startsWith('}}', i)) {
        const length = open.pop();
        if (length === undefined) {
          return source.slice(0, i + 2);
        }
        i += source.startsWith('}'.repeat(length), i) ? length : 2;
      } else {
        i++;
      }
    }

    throw this.unterminatedExpression();
  }

  // Finds the first "}}" outside any brace pair, string, template literal or
  // comment the expression opens.
  private extractCodeExpression(source: string, start: number): string {
    let depth = 0;
    let i = start;

    while (i < source.length) {
      const character = source.charAt(i);

      if (character === '"' || character === "'" || character === '`') {
        i = this.skipExpressionString(source, i);
      } else if (source.startsWith('//', i)) {
        const length = source.slice(i).search(/[\r\n]/);
        i = length === -1 ? source.length : i + length;
      } else if (source.startsWith('/*', i)) {
        const end = source.indexOf('*/', i + 2);
        i = end === -1 ? source.length : end + 2;
      } else if (character === '}' && depth === 0 && source.charAt(i + 1) === '}') {
        return source.slice(0, i + 2);
      } else {
        if (character === '{') {
          depth++;
        } else if (character === '}' && depth > 0) {
          depth--;
        }
        i++;
      }
    }

    throw this.unterminatedExpression();
  }

  private skipExpressionString(source: string, start: number): number {
    const delimiter = source.charAt(start);
    let i = start + 1;

    while (i < source.length) {
      const character = source.charAt(i);

      if (character === delimiter) {
        return i + 1;
      }
      if (delimiter !== '`' && (character === '\n' || character === '\r')) {
        break;
      }
      i += character === '\\' ? 2 : 1;
    }

    throw this.unterminatedExpression();
  }

  private unterminatedExpression(): UnexpectedTokenException {
    return new UnexpectedTokenException(
      new Token(TokenType.LITERAL_EXPRESSION, '{{', this.line, this.cursor),
      this.source,
      'Unterminated expression',
    );
  }
}
