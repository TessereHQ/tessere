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
import type { AttributeValue, FileSource, SourceLocation, SourceOrigin, TypeExpression } from './Node';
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

/** The spaces of one level of indentation (DSL-032). */
export const INDENT = 2;

const NAMES = [TokenType.IDENTIFIER, TokenType.IDENTIFIER_HYPHENATED];
const LITERALS = [
  TokenType.LITERAL_STRING,
  TokenType.LITERAL_NUMBER_INTEGER,
  TokenType.LITERAL_NUMBER_FLOAT,
  TokenType.LITERAL_NUMBER_EXPONENT,
  TokenType.LITERAL_NUMBER_HEXADECIMAL,
  TokenType.LITERAL_NUMBER_BINARY,
  TokenType.LITERAL_NUMBER_OCTAL,
  TokenType.LITERAL_BOOLEAN,
  TokenType.LITERAL_NULL,
];

// What a brace written in a script means today: nothing, since structure is
// written by indentation (DSL-032).
const NO_BRACES =
  'Blocks and objects are written by indentation, without braces: write the name alone on its line, with its entries indented by 2 spaces below it';

/**
 * Parses a script file into its blocks. A file's structure is its
 * indentation (DSL-032): an entry's contents are the lines below it,
 * indented by two more spaces. The parser knows no manifest, so it reads the
 * blocks, attributes, objects, lists, declarations (`name: type`) and items
 * (`- ...`) as they are written, and leaves it to the DSL's later steps to
 * tell a collection from a child, and to read declarations as a schema.
 */
export class Parser {
  private tokenizer: Tokenizer;
  private currentToken: Token;
  private readonly lines: string[];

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
    this.lines = source.split(/\r\n|\n|\r/);
  }

  parse(): Node[] {
    const nodes: Node[] = [];
    this.tokenizer = new Tokenizer(this.source, this.engines);
    this.advance();
    this.parseBody(0, 'the file', () => {
      if (!this.is(TokenType.IDENTIFIER) || !/^[A-Z]/.test(this.value())) {
        throw this.error('A file holds blocks, each starting with its type, such as Project or Workflow(greet)');
      }
      const start = this.location();
      const name = this.value();
      this.advance();
      nodes.push(this.parseBlock(name, start, 0));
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
      throw this.unexpected();
    }
  }

  private value(): string {
    if (this.currentToken.value === null) {
      throw this.unexpected();
    }
    return this.currentToken.value;
  }

  private advance(): void {
    this.currentToken = this.tokenizer.getNextToken();
  }

  private error(message: string, token: Token = this.currentToken): UnexpectedTokenException {
    return new UnexpectedTokenException(token, this.source, message);
  }

  // An error for the current token, saying what a brace means today.
  private unexpected(): UnexpectedTokenException {
    if (this.is(TokenType.BLOCK_OPEN) || this.is(TokenType.BLOCK_CLOSE)) {
      return this.error(NO_BRACES);
    }
    return new UnexpectedTokenException(this.currentToken, this.source);
  }

  private skipNewlines(): void {
    while (this.is(TokenType.NEW_LINE) || this.is(TokenType.WHITE_SPACE)) {
      this.advance();
    }
  }

  // Ends an entry's line, and moves to the first token of the next line that
  // isn't blank or a comment.
  private finishLine(): void {
    if (!this.is(TokenType.NEW_LINE) && !this.is(TokenType.NULL)) {
      if (this.is(TokenType.BLOCK_OPEN) || this.is(TokenType.BLOCK_CLOSE)) {
        throw this.error(NO_BRACES);
      }
      throw this.error(`Unexpected '${this.currentToken.value ?? ''}': each entry is on a line of its own`);
    }
    this.skipNewlines();
  }

  // The column the current token starts at. A token that starts its line is
  // that line's indentation, which must be a multiple of 2 spaces, without
  // tabs (DSL-032). The first entry of an item starts after its dash.
  private column(): number {
    const token = this.currentToken;
    const before = (this.lines[token.line] ?? '').slice(0, token.cursor);
    if (before.trim() !== '' && !before.trimEnd().endsWith('-')) {
      return token.cursor;
    }
    if (before.includes('\t')) {
      throw this.error('Indent with spaces, not tabs: each level of indentation is 2 spaces');
    }
    if (token.cursor % INDENT !== 0) {
      throw this.error(`This line is indented by ${token.cursor} spaces: each level of indentation is 2 spaces`);
    }
    return token.cursor;
  }

  // Parses the entries at `indent`, each with `parseEntry`, up to the first
  // line indented less, which is left for the body around it. A line indented
  // more than the body's entries is an error.
  private parseBody(indent: number, owner: string, parseEntry: () => void): void {
    for (;;) {
      this.skipNewlines();
      if (this.is(TokenType.NULL)) {
        return;
      }
      const column = this.column();
      if (column < indent) {
        return;
      }
      if (column > indent) {
        throw this.error(
          indent === 0
            ? `This line is indented by ${column} spaces, but the entries of ${owner} start at column 1`
            : `This line is indented by ${column} spaces, but the entries of ${owner} are indented by ${indent}`,
        );
      }
      parseEntry();
    }
  }

  // Parses what is indented below an entry at `indent`, one level deeper, and
  // says whether there was anything. Called at the first token of the line
  // after the entry.
  private parseNested(indent: number, owner: string, parseEntry: () => void): boolean {
    if (this.is(TokenType.NULL) || this.column() <= indent) {
      return false;
    }
    if (this.column() !== indent + INDENT) {
      throw this.error(
        `This line is indented by ${this.column()} spaces, but the entries of ${owner} are indented by ${indent + INDENT}`,
      );
    }
    this.parseBody(indent + INDENT, owner, parseEntry);
    return true;
  }

  // After a value written on its line, nothing may be indented below it.
  private expectNothingBelow(indent: number, name: string): void {
    if (!this.is(TokenType.NULL) && this.column() > indent) {
      throw this.error(
        `A value written after = has nothing below it: write ${name} alone on its line, with its entries below it, or leave out what is below it`,
      );
    }
  }

  // The first token after the current one that isn't a line ending.
  private peekPastNewlines(): Token {
    for (let count = 2; ; count *= 2) {
      const tokens = this.tokenizer.peekAhead(count);
      const found = tokens.find(({ type }) => type !== TokenType.NEW_LINE);
      if (found !== undefined || tokens.length < count) {
        return found ?? new Token(TokenType.NULL, null, this.currentToken.line, 0);
      }
    }
  }

  private peekNext(): Token {
    return this.tokenizer.peekAhead(1)[0] ?? new Token(TokenType.NULL, null, this.currentToken.line, 0);
  }

  // A block: its header, `Type`, `Type(id)` or `Type(@id)`, optionally with
  // a type after a colon, as a schema block's `Params: string`, and its
  // entries below it. A block whose id is a reference may have no entries
  // (DSL-105).
  private parseBlock(typeName: string, start: SourceLocation, indent: number): Node {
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
    if (this.is(TokenType.COLON)) {
      this.advance();
      node.declaration = { optional: false, type: this.parseType(), defaultValue: undefined };
    }
    this.finishLine();
    const label = id === null ? typeName : `${typeName}(${reference ? '@' : ''}${id})`;
    const entries = this.parseNested(indent, label, () => {
      this.parseEntry(node, indent + INDENT);
    });
    node.hasBody = entries || !reference;
    return node;
  }

  // Ids and object keys share a form: unlike other names, they may be hyphenated.
  private parseId(): string {
    if (!NAMES.includes(this.currentToken.type)) {
      throw this.unexpected();
    }
    const id = this.value();
    this.advance();
    return id;
  }

  // An object key, or the name of a property: a name in the form of an id, or
  // any text quoted (DSL-036).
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

  // One entry of a block's body, at `indent`: an attribute, `name = value`;
  // an object or a list, a lower-case name alone on its line; a block, an
  // upper-case name; a declaration, `name: type`; an item, `- ...`; or an
  // import.
  private parseEntry(node: Node, indent: number): void {
    const start = this.location();
    if (this.is(TokenType.ITEM)) {
      node.addChild(this.parseSchemaItem(indent));
      return;
    }
    if (this.is(TokenType.LITERAL_STRING)) {
      const key = this.parseKey();
      if (!this.is(TokenType.COLON) && !this.is(TokenType.QUESTION)) {
        throw this.error('A quoted name is the name of a property, as in "@type": string, or a key in an object');
      }
      node.addChild(this.parseDeclaration(key, start, indent));
      return;
    }
    if (!NAMES.includes(this.currentToken.type)) {
      throw this.unexpected();
    }
    const name = this.value();
    const hyphenated = this.is(TokenType.IDENTIFIER_HYPHENATED);
    this.advance();
    if (hyphenated && !this.is(TokenType.COLON) && !this.is(TokenType.QUESTION)) {
      throw this.error(
        `'${name}' can't be a name here: a hyphen is only part of an id, a key of an object, or the name of a property (DSL-033)`,
        new Token(TokenType.IDENTIFIER_HYPHENATED, name, start.line, start.column),
      );
    }
    if (name === Keywords.IMPORT) {
      if (!this.is(TokenType.LITERAL_STRING)) {
        throw this.error('An import names the file it brings in, as in import "./checkout.workflow.tess"');
      }
      node.addChild(this.parseImport());
      this.finishLine();
      this.expectNothingBelow(indent, 'an import');
    } else if (this.is(TokenType.COLON) || this.is(TokenType.QUESTION)) {
      node.addChild(this.parseDeclaration(name, start, indent));
    } else if (this.is(TokenType.OPERATOR_ASSIGN)) {
      this.advance();
      const value = this.parseValue();
      node.addAttribute(new Attribute(name, value, start));
      this.finishLine();
      this.expectNothingBelow(indent, name);
    } else if (this.is(TokenType.PAREN_OPEN)) {
      node.addChild(this.parseBlock(name, start, indent));
    } else if (this.is(TokenType.NEW_LINE) || this.is(TokenType.NULL)) {
      if (/^[A-Z]/.test(name)) {
        node.addChild(this.parseBlock(name, start, indent));
      } else {
        this.finishLine();
        node.addAttribute(new Attribute(name, this.parseNestedValue(indent, name), start));
      }
    } else if (this.is(TokenType.BLOCK_OPEN) || this.is(TokenType.LIST_OPEN)) {
      throw this.error(NO_BRACES);
    } else {
      throw this.unexpected();
    }
  }

  // A declaration: a property's name, `?` if it may be left out, a colon, its
  // type, and `= value` for a default (DSL-116), with its keywords and
  // properties below it. Its type may be left out where the lines below give
  // it. The DSL reads it into a schema's blocks once it knows where it is.
  private parseDeclaration(key: string, start: SourceLocation, indent: number): Node {
    let optional = false;
    if (this.is(TokenType.QUESTION)) {
      optional = true;
      this.advance();
    }
    if (!this.is(TokenType.COLON)) {
      throw this.error(`Expected ':' after ${key}${optional ? '?' : ''}, as in ${key}${optional ? '?' : ''}: string`);
    }
    this.advance();
    const type =
      this.is(TokenType.NEW_LINE) || this.is(TokenType.NULL) || this.is(TokenType.OPERATOR_ASSIGN)
        ? undefined
        : this.parseType();
    let defaultValue: AttributeValue | undefined;
    if (this.is(TokenType.OPERATOR_ASSIGN)) {
      this.advance();
      defaultValue = this.parseValue();
    }
    this.finishLine();
    const node = Node.createInstance(key);
    node.location = start;
    node.declaration = { optional, type, defaultValue };
    this.parseNested(indent, key, () => {
      this.parseEntry(node, indent + INDENT);
    });
    return node;
  }

  // An item of a list's schema, `- ...`: a type, with its keywords below it,
  // as in `- integer`, or the properties of an object, the first after the
  // dash, as in `- id: integer`.
  private parseSchemaItem(indent: number): Node {
    const node = Node.createInstance('-');
    node.location = this.location();
    node.item = true;
    this.startItem(indent);
    const next = this.peekNext();
    const declares =
      (NAMES.includes(this.currentToken.type) || this.is(TokenType.LITERAL_STRING)) &&
      (next.type === TokenType.COLON || next.type === TokenType.QUESTION || next.type === TokenType.OPERATOR_ASSIGN);
    if (declares) {
      this.parseBody(indent + INDENT, 'the item', () => {
        this.parseEntry(node, indent + INDENT);
      });
      return node;
    }
    node.declaration = { optional: false, type: this.parseType(), defaultValue: undefined };
    this.finishLine();
    this.parseNested(indent, 'the item', () => {
      this.parseEntry(node, indent + INDENT);
    });
    return node;
  }

  // Moves past an item's dash, which is followed by one space and the item.
  private startItem(indent: number): void {
    const dash = this.currentToken;
    this.advance();
    if (this.currentToken.line !== dash.line || this.currentToken.cursor !== indent + INDENT) {
      throw this.error('Write an item on the line of its dash, after one space, as in - name = "Ada"', dash);
    }
  }

  // What is indented below a lower-case name alone on its line: an object,
  // whose entries are `key = value` or a key alone with its own entries
  // below it; a list, whose entries are `-` items; or, with nothing below it,
  // an empty object.
  private parseNestedValue(indent: number, owner: string): ObjectValue | ListValue {
    if (this.is(TokenType.NULL) || this.column() <= indent) {
      return new ObjectValue([]);
    }
    if (this.is(TokenType.ITEM)) {
      const items: AttributeValue[] = [];
      this.parseNested(indent, owner, () => {
        if (!this.is(TokenType.ITEM)) {
          throw this.error(`${owner} is a list, so each of its entries is an item, starting with -`);
        }
        items.push(this.parseDataItem(indent + INDENT));
      });
      return new ListValue(items);
    }
    const entries: Attribute[] = [];
    this.parseNested(indent, owner, () => {
      if (this.is(TokenType.ITEM)) {
        throw this.error(`${owner} is an object, so its entries are written as key = value, not as - items`);
      }
      entries.push(this.parseMember(indent + INDENT));
    });
    return new ObjectValue(entries);
  }

  // An entry of an object: `key = value`, or a key alone on its line with an
  // object or a list below it.
  private parseMember(indent: number): Attribute {
    const start = this.location();
    const key = this.parseKey();
    if (this.is(TokenType.OPERATOR_ASSIGN)) {
      this.advance();
      const value = this.parseValue();
      this.finishLine();
      this.expectNothingBelow(indent, key);
      return new Attribute(key, value, start);
    }
    if (this.is(TokenType.NEW_LINE) || this.is(TokenType.NULL)) {
      this.finishLine();
      return new Attribute(key, this.parseNestedValue(indent, key), start);
    }
    if (this.is(TokenType.COLON)) {
      throw this.error(`In an object, write ${key} = value: a colon declares a property, which only a schema does`);
    }
    throw this.error(NO_BRACES);
  }

  // An item of a list: a value, as in `- "a"`, or an object whose first entry
  // follows the dash, as in `- name = "Ada"`.
  private parseDataItem(indent: number): AttributeValue {
    this.startItem(indent);
    const keyLike = NAMES.includes(this.currentToken.type) || this.is(TokenType.LITERAL_STRING);
    const next = this.peekNext();
    const nested =
      (next.type === TokenType.NEW_LINE || next.type === TokenType.NULL) &&
      this.peekPastNewlines().cursor > indent + INDENT &&
      this.peekPastNewlines().type !== TokenType.NULL;
    if (keyLike && (next.type === TokenType.OPERATOR_ASSIGN || nested)) {
      const entries: Attribute[] = [];
      this.parseBody(indent + INDENT, 'the item', () => {
        entries.push(this.parseMember(indent + INDENT));
      });
      return new ObjectValue(entries);
    }
    if (NAMES.includes(this.currentToken.type)) {
      throw this.error(`'${this.value()}' is not a value: quote a string, as in "${this.value()}"`);
    }
    const value = this.parseValue();
    this.finishLine();
    this.expectNothingBelow(indent, 'the item');
    return value;
  }

  // A type after a colon (DSL-116): a word, a named schema, a list of a type,
  // a map of one, or literal values joined by `|`, the values of an enum.
  private parseType(): TypeExpression {
    const location = this.location();
    const first = this.parseTypeAtom();
    if (!this.is(TokenType.PIPE)) {
      return first;
    }
    const values: string[] = [];
    let atom = first;
    for (;;) {
      if (atom.kind !== 'enum') {
        throw this.error(
          `'|' lists the values a property may take, such as "NL" | "DE": a type can't be one of them, since a value has exactly one type (SCH-003)`,
          this.tokenAt(atom.location),
        );
      }
      values.push(...atom.values);
      if (!this.is(TokenType.PIPE)) {
        return { kind: 'enum', values, location };
      }
      this.advance();
      this.skipNewlines();
      atom = this.parseTypeAtom();
    }
  }

  private tokenAt(location: SourceLocation | null): Token {
    return new Token(this.currentToken.type, '', location?.line ?? 0, location?.column ?? 0);
  }

  private parseTypeAtom(): TypeExpression {
    const location = this.location();
    if (NAMES.includes(this.currentToken.type)) {
      const name = this.value();
      this.advance();
      if (name === 'map' && this.is(TokenType.PAREN_OPEN)) {
        this.advance();
        const values = this.parseType();
        this.expect(TokenType.PAREN_CLOSE);
        this.advance();
        return { kind: 'map', values, location };
      }
      return { kind: 'word', name, location };
    }
    if (this.is(TokenType.ID_REFERENCE)) {
      const reference = new IdReference(this.value().slice(1), location);
      this.advance();
      return { kind: 'reference', reference, location };
    }
    if (this.is(TokenType.LIST_OPEN)) {
      this.advance();
      const items = this.parseType();
      this.expect(TokenType.LIST_CLOSE);
      this.advance();
      return { kind: 'list', items, location };
    }
    if (LITERALS.includes(this.currentToken.type)) {
      const raw = this.value();
      if (this.is(TokenType.LITERAL_STRING) && unescapedExpressionStart(raw) !== -1) {
        throw this.error('A value of an enum cannot contain an expression');
      }
      this.advance();
      return { kind: 'enum', values: [raw], location };
    }
    throw this.error('Expected a type, such as string, email, @address, [string] or "NL" | "DE"');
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
      throw this.error(NO_BRACES);
    }
    if (this.is(TokenType.NEW_LINE) || this.is(TokenType.NULL)) {
      throw this.error(
        'Expected a value after =: write it on the same line, or write the name alone, with its entries below it',
      );
    }
    if (this.is(TokenType.LITERAL_NUMBER_INVALID)) {
      const raw = this.value();
      const hint = raw.includes('_') ? ': an underscore can only separate two digits, as in 30_000' : '';
      throw new UnexpectedTokenException(this.currentToken, this.source, `Invalid number '${raw}'${hint}`);
    }
    if (LITERALS.includes(this.currentToken.type)) {
      const value = this.value();
      this.advance();
      return value;
    }
    if (NAMES.includes(this.currentToken.type)) {
      throw this.error(`'${this.value()}' is not a value: quote a string, as in "${this.value()}"`);
    }
    throw this.unexpected();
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

  // A list of values on one line, `[a, b]`, whose items are separated by
  // commas. Newlines inside it don't count, so a long list can span lines. A
  // list of objects is written with `-` items instead.
  private parseList(): ListValue {
    this.advance();
    const items: AttributeValue[] = [];
    this.skipNewlines();
    while (!this.is(TokenType.LIST_CLOSE) && !this.is(TokenType.NULL)) {
      if (this.is(TokenType.BLOCK_OPEN)) {
        throw this.error(
          'A list of objects is written with - items: write its name alone on its line, with an item below it for each object',
        );
      }
      items.push(this.parseValue());
      this.skipNewlines();
      if (this.is(TokenType.LIST_CLOSE) || this.is(TokenType.NULL)) {
        break;
      }
      this.expect(TokenType.SEPARATOR_COMMA);
      const comma = this.currentToken;
      this.advance();
      this.skipNewlines();
      // A comma must be followed by another item: no trailing commas.
      if (this.is(TokenType.LIST_CLOSE) || this.is(TokenType.NULL)) {
        throw new UnexpectedTokenException(comma, this.source);
      }
    }
    this.expect(TokenType.LIST_CLOSE);
    this.advance();
    return new ListValue(items);
  }
}
