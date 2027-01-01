/**
 * Keeps the README of the Standard Distribution, which npm shows for `@tessere/tessere`, the same
 * as the root's, which is the only one that people edit.
 *
 * Usage:
 *   npm run format
 *   npm run lint [readme]
 *   node scripts/sync-readme.mjs [--check]
 *
 * Without arguments, it copies the root's README.md over packages/tessere/README.md, and writes it
 * only when the two differ; `npm run format` runs this before Prettier. With `--check`, which is the
 * `readme` step of `npm run lint`, it writes nothing, and fails:
 *
 * - when packages/tessere/README.md is missing or isn't the same as the root's;
 * - for a relative link or image in the root's README, which would break on npm, where the README
 *   is read away from the repository: in Markdown links and images, reference definitions, and the
 *   `src`, `href` and `srcset` attributes of HTML, outside code. In-page `#anchors` are left alone,
 *   as is `LICENSE`, which the package has its own copy of.
 *
 * It needs no build, and accepts no other argument.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './workspace.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
  console.error(`Unknown arguments: ${args.join(' ')}. The only one is --check.`);
  process.exit(1);
}
const check = args.length === 1;

const source = 'README.md';
const copy = 'packages/tessere/README.md';
const text = readFileSync(join(root, source), 'utf8');
const same = existsSync(join(root, copy)) && readFileSync(join(root, copy), 'utf8') === text;

if (!check) {
  if (!same) {
    writeFileSync(join(root, copy), text);
    process.stderr.write(`Copied ${source} to ${copy}.\n`);
  }
  process.exit(0);
}

// The markers of the blockquotes and list items that a line may be in, before what it holds.
const CONTAINERS = String.raw`(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t])))*[ \t]*`;
// The start of a fenced code block. What follows a fence of backticks can't have one, or the line
// starts with inline code.
const FENCE = new RegExp(`^(${CONTAINERS})(\`{3,}(?![^\`]*\`)|~{3,})`);
const REFERENCE = new RegExp(String.raw`^(?=[ \t]{0,3}\S)${CONTAINERS}\[(?!\^)[^\]\n]+\]:[ \t]*(<[^>\n]*>|\S+)`, 'gm');

// The text with its code blanked, its line breaks kept, so that what is found has its line.
function withoutCode(markdown) {
  const blank = (code) => code.replace(/[^\n]/g, ' ');
  // The fence that is open, and the number of blockquotes it is in.
  let fence;
  const lines = markdown.split('\n').map((line) => {
    if (fence !== undefined) {
      const quoted = new RegExp(`^(?:[ \\t]*>){${fence.depth}}`).exec(line);
      if (quoted !== null) {
        const rest = line.slice(quoted[0].length).trim();
        if (rest.startsWith(fence.marker) && rest === rest[0].repeat(rest.length)) {
          fence = undefined;
        }
        return blank(line);
      }
      // The blockquote has ended, and the fence with it.
      fence = undefined;
    }
    const [, containers, marker] = FENCE.exec(line) ?? [];
    if (marker === undefined) {
      return line;
    }
    fence = { marker, depth: containers.split('>').length - 1 };
    return blank(line);
  });
  // Inline code, which may wrap onto the next line but not past a blank one.
  return lines.join('\n').replace(/(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\1(?!`)/g, blank);
}

// Every link and image of the text, with the index where it is.
function linksOf(markdown) {
  const links = [];
  const add = (index, target) => links.push({ index, target: target.replace(/^<|>$/g, '') });
  // Inline links and images, `](target "title")`, and reference definitions, `[name]: target`.
  for (const match of markdown.matchAll(/\]\(\s*(<[^>\n]*>|(?:[^()\s]|\([^()\s]*\))+)/g)) {
    add(match.index, match[1]);
  }
  for (const match of markdown.matchAll(REFERENCE)) {
    add(match.index, match[1]);
  }
  // The attributes of HTML tags, which may span lines, and whose quoted values may hold `<` and `>`.
  for (const tag of markdown.matchAll(/<[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    for (const match of tag[0].matchAll(/\s(src|href|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
      const value = match[2] ?? match[3] ?? match[4];
      const targets = match[1].toLowerCase() === 'srcset' ? value.split(',') : [value];
      for (const target of targets) {
        add(tag.index + match.index, target.trim().split(/\s+/)[0]);
      }
    }
  }
  return links.sort((a, b) => a.index - b.index);
}

const failures = [];
if (!same) {
  failures.push(`${copy} isn't the same as the root's ${source}. Edit the root's, and run \`npm run format\`.`);
}
const markdown = withoutCode(text);
for (const { index, target } of linksOf(markdown)) {
  if (target !== 'LICENSE' && !target.startsWith('#') && !/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    const line = markdown.slice(0, index).split('\n').length;
    failures.push(`${source}:${line} has the relative link ${target}, which breaks on npm: use an absolute URL.`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(failure);
  }
  process.exit(1);
}
process.stderr.write(`${copy} is the same as the root's ${source}, whose links are absolute.\n`);
