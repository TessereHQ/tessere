import CoffeeScript from 'coffeescript';
import type { CodeFragment, LocationData, Token } from 'coffeescript';
import type { ExpressionDiagnostic } from '@tessere/core';

type Position = Pick<ExpressionDiagnostic, 'line' | 'column'>;

/** CoffeeScript compiled to JavaScript, or why it could not be. */
export type Translation =
  | {
      javascript: string;
      /** Where a position in the JavaScript was written in the CoffeeScript. */
      original: (position: Position) => Position;
    }
  | { error: ExpressionDiagnostic };

// Tokens of what the engine refuses before compiling (EXCS-002, EXCS-003),
// with why.
const REFUSED_TOKENS: Readonly<Record<string, (text: string) => string>> = {
  JS: () => 'Embedded JavaScript is not allowed in an expression',
  WHILE: (text) => `'${text}' loops are not allowed in an expression: use 'for'`,
  UNTIL: (text) => `'${text}' loops are not allowed in an expression: use 'for'`,
  LOOP: (text) => `'${text}' loops are not allowed in an expression: use 'for'`,
};

// How the lines of a multi-line expression are read: its text, and how far
// the lines after the first were unindented for it.
type Reading = { text: string; indent: number };

// The tags of the tokens that end a line whose block follows it.
const BLOCK_OPENERS: ReadonlySet<string> = new Set(['->', '=>', 'TRY']);

// Whether the lines after `line` must be its block: it opens one, or cannot
// stand on its own, as `switch params.kind` cannot.
function opensBlock(line: string): boolean {
  try {
    const tokens = CoffeeScript.tokens(line);
    const last = tokens.findLast((token) => token.generated !== true && token[0] !== 'TERMINATOR');
    if (last !== undefined && BLOCK_OPENERS.has(last[0])) {
      return true;
    }
    CoffeeScript.nodes(tokens).compileToFragments({ bare: true, locals: [], referencedVars: [] });
    return false;
  } catch {
    return true;
  }
}

// A multi-line expression starts right after `{{`, so its first line has lost
// its indentation, while the lines after it keep the script's (EXCS-004).
// They are either beside the first line, and unindented by the indentation
// they share, or its block, and kept as they are. The likelier comes first.
function readings(source: string): [Reading, Reading?] {
  const [first = '', ...rest] = source.split(/\r\n|\r|\n/);
  const indentOf = (line: string): number => /^[ \t]*/.exec(line)?.[0].length ?? 0;
  const indents = rest.filter((line) => line.trim() !== '').map(indentOf);
  const indent = indents.length === 0 ? 0 : Math.min(...indents);
  const within: Reading = { text: [first, ...rest].join('\n'), indent: 0 };
  if (indent === 0) {
    return [within];
  }
  const beside: Reading = {
    text: [first, ...rest.map((line) => line.slice(Math.min(indent, indentOf(line))))].join('\n'),
    indent,
  };
  return opensBlock(first) ? [within, beside] : [beside, within];
}

// A position in the JavaScript, and where the code there was written.
type Mapping = { generated: Position; original: Position };

function isBefore(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.column <= b.column);
}

// Records where each fragment of the JavaScript comes from, as the compiler
// itself does for a source map.
function mappings(fragments: readonly CodeFragment[]): { javascript: string; mappings: Mapping[] } {
  const found: Mapping[] = [];
  let javascript = '';
  let line = 0;
  let column = 0;
  for (const { code, locationData } of fragments) {
    if (locationData !== undefined && !/^[;\s]*$/.test(code)) {
      found.push({
        generated: { line, column },
        original: { line: locationData.first_line, column: locationData.first_column },
      });
    }
    const lines = code.split('\n');
    line += lines.length - 1;
    column = lines.length === 1 ? column + code.length : (lines.at(-1)?.length ?? 0);
    javascript += code;
  }
  return { javascript, mappings: found };
}

function errorAt(message: string, location: LocationData | undefined, indent: number): { error: ExpressionDiagnostic } {
  const line = location?.first_line ?? 0;
  const column = location?.first_column ?? 0;
  return { error: { message, line, column: line === 0 ? column : column + indent } };
}

// The compiler holds a comment on a line of its own in an empty JavaScript
// token of its own making, which is not refused.
function refusedToken(tokens: readonly Token[], indent: number): { error: ExpressionDiagnostic } | null {
  for (const token of tokens) {
    const [tag, text, location] = token;
    const refusal = REFUSED_TOKENS[tag];
    if (refusal !== undefined && token.generated !== true) {
      return errorAt(refusal(text), location, indent);
    }
  }
  return null;
}

function translateReading({ text, indent }: Reading, given: readonly string[]): Translation {
  let fragments: CodeFragment[];
  try {
    const tokens = CoffeeScript.tokens(text);
    const refused = refusedToken(tokens, indent);
    if (refused !== null) {
      return refused;
    }
    const root = CoffeeScript.nodes(tokens);
    root.body.makeReturn();
    fragments = root.compileToFragments({
      bare: true,
      locals: given,
      referencedVars: tokens.filter(([tag]) => tag === 'IDENTIFIER').map(([, name]) => name),
    });
  } catch (error) {
    const { message, location } = error as Error & { location?: LocationData };
    return errorAt(message, location, indent);
  }

  const { javascript, mappings: found } = mappings(fragments);
  return {
    javascript,
    original: (position) => {
      const { line, column } = found.findLast(({ generated }) => isBefore(generated, position))?.original ?? {
        line: 0,
        column: 0,
      };
      return { line, column: line === 0 ? column : column + indent };
    },
  };
}

/**
 * Compiles CoffeeScript to the body of a JavaScript function that returns
 * the value of its last expression (EXCS-001). `given` are the names the
 * expression is given, which it must not declare as its own.
 */
export function translate(source: string, given: readonly string[]): Translation {
  const [likeliest, other] = readings(source);
  const translation = translateReading(likeliest, given);
  if (!('error' in translation) || other === undefined) {
    return translation;
  }
  // When neither reading compiles, the likelier one explains it best.
  const alternative = translateReading(other, given);
  return 'error' in alternative ? translation : alternative;
}
