// A type's documentation in a terminal: the Markdown that the DSL's language
// service writes, as `tessere export components --type` prints it (CLI-003),
// with its bold words highlighted, its code as it is written, and its tables
// as aligned columns.

// What separates the summary of a type's documentation from its tables, and
// its tables from each other, each of which may have a title and text above
// it.
const SECTION = /\n\n---\n\n(?:&nbsp;\n\n)?/;

// Inline Markdown as text: bold, highlighted where it may be, and code
// without its backticks. Code spans are set aside before the bold is
// replaced, so that a `**` in one, such as that of `inbox/**/*.csv`, is text.
function inline(text: string, highlight: boolean): string {
  const spans: string[] = [];
  return text
    .replace(/`([^`]*)`/g, (_, code: string) => `\uE000${spans.push(code) - 1}\uE001`)
    .replace(/\*\*([^*]+)\*\*/g, highlight ? '<highlight>$1</highlight>' : '$1')
    .replace(/\uE000(\d+)\uE001/g, (_, index: string) => spans[Number(index)] ?? '')
    .replace(/\\\|/g, '|');
}

// The cells of a row of a Markdown table, split at the bars that aren't
// escaped.
function cellsOf(row: string): string[] {
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < row.length; i += 1) {
    const char = row.charAt(i);
    if (char === '\\' && row.charAt(i + 1) === '|') {
      current += '\\|';
      i += 1;
    } else if (char === '|') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  return cells.slice(1).map((cell) => inline(cell.trim(), false));
}

// A Markdown table as aligned columns, its heading highlighted, and its
// rows indented below it.
function table(lines: readonly string[]): string[] {
  const [heading = [], , ...rows] = lines.map(cellsOf);
  const widths = heading.map((_, column) => Math.max(...[heading, ...rows].map((row) => (row[column] ?? '').length)));
  const format = (row: readonly string[]): string =>
    row
      .map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0)))
      .join('  ')
      .trimEnd();
  return [`<highlight>${format(heading)}</highlight>`, ...rows.map((row) => `  ${format(row)}`)];
}

/** A type's documentation, in the Markdown `LanguageService.document` writes, as text for a terminal. */
export function terminalText(markdown: string): string {
  const lines: string[] = [];
  for (const block of markdown.split(SECTION).flatMap((section) => section.split('\n\n'))) {
    if (block.startsWith('|')) {
      lines.push(...table(block.split('\n').filter((line) => line.startsWith('|'))));
    } else {
      lines.push(inline(block, true));
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}
