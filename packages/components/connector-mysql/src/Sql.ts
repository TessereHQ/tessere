// Reads the text of SQL a script gives, as MySQL writes it: finds its named
// parameters, `:name`, and its statements, separated by `;`, outside strings,
// quoted names and comments, which are copied as they are. MySQL, unlike
// Postgres, prepares statements that change tables and commit on their own,
// so the kinds of statement it takes are read here.

/** One statement of a text, as it is sent to MySQL. */
export type Statement = {
  /** The statement with `?` in place of each parameter. */
  readonly text: string;
  /** The name of each `?`, in order. A name used twice is given twice. */
  readonly names: readonly string[];
  /** Where each character of `text` was in the text the script gave. */
  readonly origins: readonly number[];
};

/** A text of SQL, read. */
export type Sql = {
  readonly source: string;
  readonly statements: readonly Statement[];
  /** Every name any statement uses, in the order they first appear. */
  readonly names: readonly string[];
};

/** A text of SQL that can't be read, with where it went wrong in it. */
export class SqlError extends Error {
  constructor(
    message: string,
    /** Where in the text, from 0. */
    readonly index: number,
  ) {
    super(message);
    this.name = 'SqlError';
  }
}

/** The statements the connector runs: those that read and write rows. */
export const STATEMENTS: readonly string[] = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'REPLACE',
  'WITH',
  'VALUES',
  'TABLE',
];

const NAME_START = /[A-Za-z_]/;
const NAME_PART = /[A-Za-z0-9_]/;
// A character that may be part of a name or keyword, after which `:`
// starts nothing, as in `a:b`.
const WORD_PART = /[A-Za-z0-9_$]/;

/** Line and column, from 1, of a place in a text. */
export function lineAndColumn(source: string, index: number): { line: number; column: number } {
  const lines = source.slice(0, Math.max(0, index)).split('\n');
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

/**
 * Where a place in a statement's text, from 0, was in the text the script
 * gave.
 */
export function originOf(statement: Statement, index: number): number {
  const { origins } = statement;
  return origins[Math.min(Math.max(0, index), origins.length - 1)] ?? 0;
}

// MySQL starts a comment at `--` only before a space, a control character
// or the end, so that `1--1` is 1 - -1.
function isCommentSpace(char: string | undefined): boolean {
  return char === undefined || char.charCodeAt(0) <= 32;
}

// The index just past a quoted part that starts at `from`, with `quote`, in
// which the quote written twice stands for itself, and, in a string, a
// backslash escapes the next character, as MySQL reads strings by default.
function skipQuoted(source: string, from: number, quote: string, backslashes: boolean, what: string): number {
  let index = from + 1;
  while (index < source.length) {
    const char = source[index];
    if (backslashes && char === '\\') {
      index += 2;
      continue;
    }
    if (char === quote) {
      if (source[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  throw new SqlError(`${what} is not closed`, from);
}

// Builds one statement: what it copies, its parameters, each written as ?,
// and its words outside quotes and comments, keeping where each character
// came from.
class StatementBuilder {
  private text = '';
  private readonly origins: number[] = [];
  private readonly names: string[] = [];
  private word = '';
  private wordAt = 0;
  readonly words: { word: string; at: number }[] = [];

  copy(source: string, from: number, to: number): void {
    this.endWord();
    for (let index = from; index < to; index += 1) {
      this.text += source[index] ?? '';
      this.origins.push(index);
    }
  }

  char(source: string, index: number): void {
    const char = source[index] ?? '';
    if (NAME_PART.test(char)) {
      if (this.word === '') {
        this.wordAt = index;
      }
      this.word += char;
    } else {
      this.endWord();
    }
    this.text += char;
    this.origins.push(index);
  }

  parameter(name: string, at: number): void {
    this.endWord();
    this.names.push(name);
    this.text += '?';
    this.origins.push(at);
  }

  // Marks a part that isn't a word, such as a comment, so that the words
  // either side of it stay apart.
  gap(): void {
    this.endWord();
  }

  finish(): Statement | undefined {
    this.endWord();
    if (this.words.length === 0 && this.names.length === 0) {
      return undefined;
    }
    const lead = this.text.length - this.text.trimStart().length;
    const text = this.text.trim();
    return { text, names: this.names, origins: this.origins.slice(lead, lead + text.length) };
  }

  private endWord(): void {
    if (this.word !== '') {
      this.words.push({ word: this.word.toUpperCase(), at: this.wordAt });
      this.word = '';
    }
  }
}

// Refuses a statement of a kind the connector doesn't run, and one that
// writes a file on the database's host.
function checkKind(builder: StatementBuilder, start: number): void {
  const [first] = builder.words;
  if (first === undefined) {
    throw new SqlError('It has a parameter, but no statement', start);
  }
  if (!STATEMENTS.includes(first.word)) {
    throw new SqlError(
      `It is not a statement the connector runs, which is a ${STATEMENTS.slice(0, -1).join(', ')} or ${STATEMENTS.at(-1) ?? ''}`,
      first.at,
    );
  }
  for (const [index, { word, at }] of builder.words.entries()) {
    const next = builder.words[index + 1]?.word;
    if (word === 'INTO' && (next === 'OUTFILE' || next === 'DUMPFILE')) {
      throw new SqlError(`It writes a file on the database's host, with INTO ${next}`, at);
    }
  }
}

/**
 * Reads a text of SQL into its statements, with `?` in place of each named
 * parameter.
 *
 * @throws SqlError if the text holds no statement, or one the connector
 *   doesn't run, uses a positional `?`, or has a string, quoted name or
 *   comment that is not closed, or a comment MySQL would run, `/*! ... *\/`.
 */
export function parseSql(source: string): Sql {
  const statements: Statement[] = [];
  let builder = new StatementBuilder();
  let start = 0;
  let index = 0;
  const end = (): void => {
    const before = builder;
    const statement = before.finish();
    if (statement !== undefined) {
      checkKind(before, start);
      statements.push(statement);
    }
    builder = new StatementBuilder();
  };

  while (index < source.length) {
    const char = source[index] ?? '';
    const previous = source[index - 1] ?? '';
    const next = source[index + 1] ?? '';

    if (char === ';') {
      end();
      index += 1;
      start = index;
    } else if (char === '#' || (char === '-' && next === '-' && isCommentSpace(source[index + 2]))) {
      const newline = source.indexOf('\n', index);
      const to = newline === -1 ? source.length : newline;
      builder.copy(source, index, to);
      builder.gap();
      index = to;
    } else if (char === '/' && next === '*') {
      if (source[index + 2] === '!') {
        throw new SqlError('It has a comment MySQL runs, /*! ... */: write its SQL as SQL', index);
      }
      const close = source.indexOf('*/', index + 2);
      if (close === -1) {
        throw new SqlError('A comment is not closed', index);
      }
      builder.copy(source, index, close + 2);
      builder.gap();
      index = close + 2;
    } else if (char === "'" || char === '"') {
      const to = skipQuoted(source, index, char, true, 'A string');
      builder.copy(source, index, to);
      index = to;
    } else if (char === '`') {
      const to = skipQuoted(source, index, '`', false, 'A quoted name');
      builder.copy(source, index, to);
      index = to;
    } else if (char === '?') {
      throw new SqlError('It uses ?: write each parameter by name, as :id', index);
    } else if (char === ':' && NAME_START.test(next) && !WORD_PART.test(previous)) {
      let to = index + 1;
      while (to < source.length && NAME_PART.test(source[to] ?? '')) {
        to += 1;
      }
      builder.parameter(source.slice(index + 1, to), index);
      index = to;
    } else {
      builder.char(source, index);
      index += 1;
    }
  }
  end();

  if (statements.length === 0) {
    throw new SqlError('It holds no statement', 0);
  }
  const names: string[] = [];
  for (const statement of statements) {
    for (const name of statement.names) {
      if (!names.includes(name)) {
        names.push(name);
      }
    }
  }
  return { source, statements, names };
}
