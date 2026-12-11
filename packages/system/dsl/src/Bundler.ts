import { dirname, join, normalize, relative, resolve, sep } from 'node:path';
import type { ExpressionEngines } from '@tessere/core';
import { encodeDataUrl, isDataUrl, mediaTypeOf } from './DataUrl';
import type { SourceReader } from './ParserLoader';
import { Keywords } from './Parser';
import { Tokenizer, TokenType } from './Tokenizer';
import type { Token } from './Tokenizer';
import { unquote } from './Values';

/** A script bundled into one file (DSL-125). */
export type Bundle = {
  /** The text of the bundle. */
  source: string;
  /** The absolute paths of the `.tess` files it was bundled from. */
  sources: string[];
};

// A line of output. `verbatim` marks a line that continues an expression
// whose whitespace may be part of its value, which must not be indented.
type Line = { text: string; eol: string; verbatim: boolean };

// What replaces the text of a line from `start` to `end`.
type Edit = { start: number; end: number; lines: Line[] };

const NEWLINE = /\r\n|\n|\r/g;

// The lines of a text, split as the tokenizer counts them.
function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (const match of text.matchAll(NEWLINE)) {
    lines.push({ text: text.slice(start, match.index), eol: match[0], verbatim: false });
    start = match.index + match[0].length;
  }
  lines.push({ text: text.slice(start), eol: '', verbatim: false });
  return lines;
}

function tokensOf(source: string, engines: ExpressionEngines | undefined): Token[] {
  const tokenizer = new Tokenizer(source, engines);
  const tokens: Token[] = [];
  for (let token = tokenizer.getNextToken(); token.type !== TokenType.NULL; token = tokenizer.getNextToken()) {
    tokens.push(token);
  }
  return tokens;
}

// An expression's whitespace may be part of its value if another engine
// than the default reads it, such as Mustache, whose output is text, or if
// it holds a JavaScript template literal.
function keepsWhitespace(expression: string): boolean {
  return expression.startsWith('(') || expression.includes('`');
}

// The text of a script's lines, without blank lines at either end. The last
// line has no line ending, since the line it is spliced into goes on.
function trimLines(lines: Line[]): Line[] {
  let first = 0;
  let last = lines.length - 1;
  while (first <= last && lines[first]?.text.trim() === '') {
    first++;
  }
  while (last >= first && lines[last]?.text.trim() === '') {
    last--;
  }
  const trimmed = lines.slice(first, last + 1);
  const end = trimmed.at(-1);
  if (end !== undefined) {
    trimmed[trimmed.length - 1] = { ...end, text: end.text.trimEnd(), eol: '' };
  }
  return trimmed;
}

// Applies the edits of one line, which are in order and do not overlap.
// Every line an edit brings in after its first is indented as `line` is,
// unless it is verbatim or empty.
function applyEdits(line: Line, edits: Edit[]): Line[] {
  const indentation = /^[ \t]*/.exec(line.text)?.[0] ?? '';
  const output: Line[] = [];
  let current: Line = { ...line, text: '' };
  let position = 0;
  for (const { start, end, lines } of edits) {
    current.text += line.text.slice(position, start);
    lines.forEach((inserted, index) => {
      if (index === 0) {
        current.text += inserted.text;
      } else {
        const indent = inserted.verbatim || inserted.text === '' ? '' : indentation;
        current = { text: indent + inserted.text, eol: '', verbatim: inserted.verbatim };
      }
      if (index < lines.length - 1) {
        output.push({ ...current, eol: inserted.eol });
      }
    });
    position = end;
  }
  current.text += line.text.slice(position);
  output.push({ ...current, eol: line.eol });
  return output;
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

/**
 * Bundles a script into one file (DSL-125). Each `import` is replaced by the
 * text of the file it names, indented to its place, and each file that
 * `%file(...)%`, `%json(...)%` or `%yaml(...)%` reads is embedded as a base64
 * data URL (DSL-124). The text is spliced, rather than printed from the AST,
 * so that comments and formatting stay as written.
 *
 * It expects a script that validates, since validation reports the problems
 * of its imports and files.
 */
export class Bundler {
  /** @param engines Each expression's engine, to find where it ends. */
  constructor(
    private readonly read: SourceReader,
    private readonly engines?: ExpressionEngines,
  ) {}

  /**
   * @param path The script's main file.
   * @param projectRoot The directory the script's files are named relative
   *   to in the bundle's comments (DSL-123).
   * @throws Error if a file cannot be read, or imports lead in a circle.
   */
  async bundle(path: string, projectRoot: string): Promise<Bundle> {
    const file = normalize(path);
    const sources: string[] = [];
    const lines = await this.bundleFile(file, projectRoot, [], sources);
    const header = `// Bundled by tessere bundle from ${this.name(file, projectRoot)}. Edit the sources instead.`;
    const body = lines.map(({ text, eol }) => text + eol).join('');
    return { source: `${header}\n${body}${/[\r\n]$/.test(body) ? '' : '\n'}`, sources };
  }

  // The project-relative name of a file, as the bundle's comments show it.
  private name(file: string, projectRoot: string): string {
    return toPosix(relative(resolve(projectRoot), resolve(file)));
  }

  private async bundleFile(file: string, root: string, chain: readonly string[], sources: string[]): Promise<Line[]> {
    const absolute = resolve(file);
    if (chain.includes(absolute)) {
      throw new Error(`Circular import of ${file}`);
    }
    if (!sources.includes(absolute)) {
      sources.push(absolute);
    }
    const source = await this.read(file);
    const lines = splitLines(source);
    // The line ending this file uses, for the lines the bundle adds to it.
    const newline = /\r\n|\n|\r/.exec(source)?.[0] ?? '\n';
    const tokens = tokensOf(source, this.engines);
    const edits = new Map<number, Edit[]>();
    const edit = (token: Token, end: number, replacement: Line[]): void => {
      const list = edits.get(token.line) ?? [];
      list.push({ start: token.cursor, end, lines: replacement });
      edits.set(token.line, list);
    };

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === undefined) {
        continue;
      }
      const value = token.value ?? '';
      if (token.type === TokenType.LITERAL_EXPRESSION && keepsWhitespace(value)) {
        const spanned = [...value.matchAll(NEWLINE)].length;
        for (let line = token.line + 1; line <= token.line + spanned; line++) {
          const kept = lines[line];
          if (kept !== undefined) {
            kept.verbatim = true;
          }
        }
      } else if (token.type === TokenType.IDENTIFIER && value === Keywords.IMPORT) {
        const target = tokens[i + 1];
        if (target?.type !== TokenType.LITERAL_STRING || target.value === null) {
          continue;
        }
        i++;
        // As the parser reads an import's path.
        const imported = join(dirname(file), target.value.slice(1, -1));
        const content = trimLines(await this.bundleFile(imported, root, [...chain, absolute], sources));
        const comment: Line = { text: `// ${this.name(imported, root)}`, eol: newline, verbatim: false };
        edit(token, target.cursor + target.value.length, [comment, ...content]);
      } else if (token.type === TokenType.PLACEHOLDER_FILE) {
        const match = /^%(file|json|yaml)\(\s*([\s\S]*?)\s*\)%$/.exec(value);
        const kind = match?.[1];
        const quoted = match?.[2];
        if (kind === undefined || quoted === undefined) {
          continue;
        }
        const path = unquote(quoted);
        if (isDataUrl(path)) {
          continue;
        }
        const text = await this.read(join(dirname(file), path));
        const url = encodeDataUrl(text, mediaTypeOf(path));
        edit(token, token.cursor + value.length, [
          { text: `%${kind}(${JSON.stringify(url)})%`, eol: '', verbatim: false },
        ]);
      }
    }

    return lines.flatMap((line, index) => {
      const list = edits.get(index);
      return list === undefined ? [line] : applyEdits(line, list);
    });
  }
}
