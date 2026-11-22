// Reads the text of SQL a script gives: finds its named parameters, `:name`,
// and its statements, separated by `;`, outside strings, quoted names,
// dollar quotes and comments, which are copied as they are.

/** One statement of a text, as it is sent to Postgres. */
export type Statement = {
  /** The statement with `$1`, `$2`, ... in place of its parameters. */
  readonly text: string;
  /** The name of each parameter, `$1` first. A name used twice is one parameter. */
  readonly names: readonly string[];
  /** Where the statement's first word is in `text`, from 0. */
  readonly start: number;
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

const NAME_START = /[A-Za-z_]/;
const NAME_PART = /[A-Za-z0-9_]/;
// A character that may be part of a name or keyword, after which `$` and `:`
// start nothing, as in `a$1` or `arr[1:n]`.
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

// The index just past a quoted part that starts at `from`, with `quote`, in
// which the quote written twice stands for itself, and a backslash escapes
// the next character if `backslashes`.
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

// The index just past a block comment at `from`, which may hold others.
function skipBlockComment(source: string, from: number): number {
  let depth = 0;
  let index = from;
  while (index < source.length) {
    if (source.startsWith('/*', index)) {
      depth += 1;
      index += 2;
    } else if (source.startsWith('*/', index)) {
      depth -= 1;
      index += 2;
      if (depth === 0) {
        return index;
      }
    } else {
      index += 1;
    }
  }
  throw new SqlError('A comment is not closed', from);
}

// The tag of a dollar quote at `from`, such as `$$` or `$body$`, or undefined.
function dollarTag(source: string, from: number): string | undefined {
  return /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(source.slice(from))?.[0];
}

// Builds one statement: what it copies, and its parameters, each written as
// $n, keeping where each character came from.
class StatementBuilder {
  private text = '';
  private readonly origins: number[] = [];
  private readonly names: string[] = [];
  // Where the first word is, or -1 while there is none: a text of only
  // whitespace and comments is no statement.
  private start = -1;

  copy(source: string, from: number, to: number, word: boolean): void {
    if (word && this.start === -1) {
      this.start = this.text.length;
    }
    for (let index = from; index < to; index += 1) {
      this.text += source[index] ?? '';
      this.origins.push(index);
    }
  }

  parameter(name: string, at: number): void {
    if (this.start === -1) {
      this.start = this.text.length;
    }
    let number = this.names.indexOf(name) + 1;
    if (number === 0) {
      this.names.push(name);
      number = this.names.length;
    }
    for (const char of `$${number}`) {
      this.text += char;
      this.origins.push(at);
    }
  }

  finish(): Statement | undefined {
    if (this.start === -1) {
      return undefined;
    }
    const lead = this.text.length - this.text.trimStart().length;
    const text = this.text.trim();
    return {
      text,
      names: this.names,
      start: this.start - lead,
      origins: this.origins.slice(lead, lead + text.length),
    };
  }
}

/**
 * Reads a text of SQL into its statements, with `$1`, `$2`, ... in place of
 * its named parameters.
 *
 * @throws SqlError if the text holds no statement, uses a positional
 *   parameter such as `$1`, or has a string, quoted name or comment that is
 *   not closed.
 */
export function parseSql(source: string): Sql {
  const statements: Statement[] = [];
  let builder = new StatementBuilder();
  let index = 0;

  while (index < source.length) {
    const char = source[index] ?? '';
    const previous = source[index - 1] ?? '';
    const next = source[index + 1] ?? '';

    if (char === ';') {
      const statement = builder.finish();
      if (statement !== undefined) {
        statements.push(statement);
      }
      builder = new StatementBuilder();
      index += 1;
    } else if (char === '-' && next === '-') {
      const newline = source.indexOf('\n', index);
      const to = newline === -1 ? source.length : newline;
      builder.copy(source, index, to, false);
      index = to;
    } else if (char === '/' && next === '*') {
      const to = skipBlockComment(source, index);
      builder.copy(source, index, to, false);
      index = to;
    } else if (char === "'") {
      // E'...' takes backslash escapes; its E is copied as a word before it.
      const escaped = /[eE]/.test(previous) && !WORD_PART.test(source[index - 2] ?? '');
      const to = skipQuoted(source, index, "'", escaped, 'A string');
      builder.copy(source, index, to, true);
      index = to;
    } else if (char === '"') {
      const to = skipQuoted(source, index, '"', false, 'A quoted name');
      builder.copy(source, index, to, true);
      index = to;
    } else if (char === '$' && !WORD_PART.test(previous) && /[0-9]/.test(next)) {
      const written = /^\$[0-9]+/.exec(source.slice(index))?.[0] ?? '$1';
      throw new SqlError(`It uses ${written}: write each parameter by name, as :id`, index);
    } else if (char === '$' && !WORD_PART.test(previous) && dollarTag(source, index) !== undefined) {
      const tag = dollarTag(source, index) ?? '$$';
      const close = source.indexOf(tag, index + tag.length);
      if (close === -1) {
        throw new SqlError(`A string quoted with ${tag} is not closed`, index);
      }
      const to = close + tag.length;
      builder.copy(source, index, to, true);
      index = to;
    } else if (char === ':' && next === ':') {
      // A cast, as in :id::bigint.
      builder.copy(source, index, index + 2, true);
      index += 2;
    } else if (char === ':' && NAME_START.test(next) && !WORD_PART.test(previous)) {
      let to = index + 1;
      while (to < source.length && NAME_PART.test(source[to] ?? '')) {
        to += 1;
      }
      builder.parameter(source.slice(index + 1, to), index);
      index = to;
    } else {
      builder.copy(source, index, index + 1, !/\s/.test(char));
      index += 1;
    }
  }
  const last = builder.finish();
  if (last !== undefined) {
    statements.push(last);
  }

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
