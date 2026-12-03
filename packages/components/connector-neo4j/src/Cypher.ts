// Reads the text of Cypher a script gives: finds its parameters, `$name`,
// outside strings, names in backticks and comments, and refuses what the
// connector doesn't run: positional parameters, labels and relationship
// types taken from a value, LOAD CSV, CALL { ... } IN TRANSACTIONS, and more
// than one query.

/** A text of Cypher, read. */
export type Cypher = {
  /** The text as the script gave it. */
  readonly source: string;
  /** The query as it is sent: the source, trimmed, without a last `;`. */
  readonly text: string;
  /** Where `text` starts in `source`, from 0. */
  readonly offset: number;
  /** Every parameter it uses, in the order they first appear. */
  readonly names: readonly string[];
  /** Its first word, upper-cased, such as MATCH: the operation telemetry names. */
  readonly operation: string;
};

/** A text of Cypher that can't be read, or that the connector doesn't run, with where it is in the text. */
export class CypherError extends Error {
  constructor(
    message: string,
    /** Where in the text, from 0. */
    readonly index: number,
  ) {
    super(message);
    this.name = 'CypherError';
  }
}

const NAME_START = /[A-Za-z_]/;
const NAME_PART = /[A-Za-z0-9_]/;

/** Line and column, from 1, of a place in a text. */
export function lineAndColumn(source: string, index: number): { line: number; column: number } {
  const lines = source.slice(0, Math.max(0, index)).split('\n');
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

// The index just past a quoted part that starts at `from`. In a string a
// backslash escapes the next character; in a name in backticks, a backtick
// written twice stands for itself.
function skipQuoted(source: string, from: number, quote: string, what: string): number {
  let index = from + 1;
  while (index < source.length) {
    const char = source[index];
    if (quote !== '`' && char === '\\') {
      index += 2;
      continue;
    }
    if (char === quote) {
      if (quote === '`' && source[index + 1] === '`') {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  throw new CypherError(`${what} is not closed`, from);
}

// The words that would make a query do what the connector doesn't run,
// looked for in the code alone, with strings, names in backticks and
// comments blanked out.
const REFUSED: readonly { pattern: RegExp; message: string }[] = [
  {
    pattern: /\bLOAD\s+CSV\b/i,
    message: 'It uses LOAD CSV, which reads a file of the server or a URL: the connector does not run it',
  },
  {
    pattern: /\bIN\s+(?:\S+\s+CONCURRENT\s+)?TRANSACTIONS\b/i,
    message:
      'It uses CALL { ... } IN TRANSACTIONS, which commits as it goes, so that a step that fails would have changed part of the graph: the connector does not run it',
  },
];

/**
 * Reads a text of Cypher: its parameters, and the query to send.
 *
 * @throws CypherError if the text holds no query, or more than one; uses a
 *   positional parameter, such as `$0`, a parameter whose name is in
 *   backticks, or a label or relationship type taken from a value, `$(...)`;
 *   uses LOAD CSV or CALL { ... } IN TRANSACTIONS; or has a string, a name in
 *   backticks or a comment that is not closed.
 */
export function parseCypher(source: string): Cypher {
  const names: string[] = [];
  // The text with what isn't code blanked out, of the same length, so that a
  // place in it is the same place in the source.
  let code = '';
  // Where a `;` ends the query, if one does.
  let end: number | undefined;
  let index = 0;

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (end !== undefined && !/\s/.test(char) && !(char === '/' && (next === '/' || next === '*'))) {
      throw new CypherError(
        'It holds more than one query: a step runs one, which may have as many clauses as it needs',
        end,
      );
    }
    if (char === '/' && next === '/') {
      const newline = source.indexOf('\n', index);
      const to = newline === -1 ? source.length : newline;
      code += ' '.repeat(to - index);
      index = to;
    } else if (char === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);
      if (close === -1) {
        throw new CypherError('A comment is not closed', index);
      }
      code += ' '.repeat(close + 2 - index);
      index = close + 2;
    } else if (char === "'" || char === '"') {
      const to = skipQuoted(source, index, char, 'A string');
      code += ' '.repeat(to - index);
      index = to;
    } else if (char === '`') {
      const to = skipQuoted(source, index, '`', 'A name in backticks');
      code += ' '.repeat(to - index);
      index = to;
    } else if (char === ';') {
      end = index;
      code += ' ';
      index += 1;
    } else if (char === '$') {
      if (NAME_START.test(next)) {
        let to = index + 1;
        while (to < source.length && NAME_PART.test(source[to] ?? '')) {
          to += 1;
        }
        const name = source.slice(index + 1, to);
        // $any( and $all( take labels from a value, as $( does.
        if (/^(?:any|all)$/i.test(name) && /^\s*\(/.test(source.slice(to))) {
          throw new CypherError(
            `It takes labels or relationship types from a value, with $${name}(...): write them in the query, so that data can't choose them`,
            index,
          );
        }
        if (!names.includes(name)) {
          names.push(name);
        }
        code += source.slice(index, to);
        index = to;
      } else if (/[0-9]/.test(next)) {
        const written = /^\$[0-9]+/.exec(source.slice(index))?.[0] ?? '$0';
        throw new CypherError(`It uses ${written}: write each parameter by name, as $id`, index);
      } else if (next === '(') {
        throw new CypherError(
          "It takes a label or relationship type from a value, with $(...): write it in the query, so that data can't choose it",
          index,
        );
      } else if (next === '`') {
        throw new CypherError(
          'It names a parameter in backticks: write its name with letters, digits and _, as $id',
          index,
        );
      } else {
        code += char;
        index += 1;
      }
    } else {
      code += char;
      index += 1;
    }
  }

  for (const { pattern, message } of REFUSED) {
    const found = pattern.exec(code);
    if (found !== null) {
      throw new CypherError(message, found.index);
    }
  }
  const body = source.slice(0, end ?? source.length);
  const offset = body.length - body.trimStart().length;
  const text = body.trim();
  const first = /^[A-Za-z]+/.exec(code.slice(offset).trimStart());
  if (text === '' || code.slice(0, end ?? code.length).trim() === '') {
    throw new CypherError('It holds no query', 0);
  }
  return { source, text, offset, names, operation: first?.[0]?.toUpperCase() ?? 'QUERY' };
}
