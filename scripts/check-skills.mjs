/**
 * Checks the chapters that packages give the agent skill of a distribution, the skill's base, and
 * the skills that `tessere export skills` makes of them.
 *
 * Usage:
 *   npm run lint [skills]
 *   node scripts/check-skills.mjs
 *
 * `npm run lint` runs this as its `skills` step, after the build; run directly, it needs the
 * packages built. It accepts no arguments.
 *
 * A chapter is the file that a component, an expression engine or a distribution names as
 * `"tessere": { "skill": "skill/chapter.markdown" }` in its package.json, and the base is
 * `packages/distro/skill/base.markdown`. Nothing but a check notices when one goes stale or doesn't
 * fit the distributions it ends up in, so this fails:
 *
 * - for a chapter that isn't there or that `files` doesn't publish, and for a `skill/` folder whose
 *   package names no chapter;
 * - for a chapter whose frontmatter isn't a `description` of at most 300 characters alone, or that
 *   doesn't start with its title, its only `# ` heading. The base has neither, and starts with a
 *   `## ` heading, since it becomes a part of SKILL.md;
 * - for a code fence that isn't closed or has none of `LABELS`, and for a `tess` fence that isn't an
 *   excerpt of one of the `.tess` files beside it, which the `examples` step validates and tests, or
 *   one of a contract, such as `proto`, that isn't an excerpt of such a file, which a script reads;
 * - for a block, in a fence or in inline code, that no manifest has, or that a distribution with the
 *   chapter may not have: one of another package than the chapter's own and `ALWAYS`. A
 *   distribution's own chapter may name each block that it wires. And for `util` in a `tess` fence
 *   of any other chapter, since its helpers are the distribution's choice, apart from `util.std`,
 *   Tessere's own, which every distribution has (CORE-053);
 * - for a link that isn't absolute, since a chapter is exported without the files around it, and for
 *   one to this repository whose file or heading doesn't exist.
 *
 * Then it runs `export skills` of each distribution's command, into a folder under `.tmp/` that it
 * removes again, and fails for a skill that doesn't have the Agent Skills format
 * (https://agentskills.io), whose SKILL.md is longer than `MAX_LINES` or names not every type of
 * the distribution, whose relative links break, or that isn't the same when it is exported again.
 *
 * A renamed attribute in inline code is left to review. Markdown is read as Prettier writes it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { completeManifest } from '@tessere/manifest';
import { parse } from 'yaml';
import { packages, root } from './workspace.mjs';

if (process.argv.length > 2) {
  console.error(`Unknown arguments: ${process.argv.slice(2).join(' ')}. The check takes none.`);
  process.exit(1);
}

// Where a package of this repository has its chapter, and where the base is.
const CHAPTER = 'skill/chapter.markdown';
const BASE = 'skill/base.markdown';
const BASE_PACKAGE = '@tessere/distro';

// The packages whose blocks every distribution starts with, as `tessere distro init` makes it.
const ALWAYS = ['config', 'workflow', 'logger', 'sink-console', 'test'].map((name) => `@tessere/${name}`);

// The fences that are excerpts of the files beside the chapter, each with the files' extensions and
// the line that stands for lines left out.
const EXCERPTS = {
  tess: { extensions: ['tess'], gap: '// ...' },
  proto: { extensions: ['proto'], gap: '// ...' },
  graphql: { extensions: ['graphql'], gap: '# ...' },
  xml: { extensions: ['wsdl', 'xsd'], gap: '<!-- ... -->' },
};
// Tessere code is `tess`: under a label that isn't of `EXCERPTS`, it wouldn't be checked.
const LABELS = [...Object.keys(EXCERPTS), 'bash', 'json', 'yaml', 'console'];

const MAX_CHAPTER_DESCRIPTION = 300;
// The format's own limit.
const MAX_SKILL_DESCRIPTION = 1024;
// An agent reads all of SKILL.md each time it uses the skill.
const MAX_LINES = 300;

// The capitalized names in inline code that aren't a manifest's: those of the schema language, which
// the DSL has itself, and JavaScript's own. Add one here that is the name of something else, such as
// an HTTP header.
const OTHER_NAMES = new Set([
  'Rule',
  'Rules',
  'Schema',
  'Values',
  ...runInNewContext('Object.getOwnPropertyNames(globalThis)'),
]);

const GITHUB = 'https://github.com/TessereHQ/tessere/blob/main/';
const GITHUB_URL =
  /https:\/\/(?:github\.com\/TessereHQ\/tessere\/(?:blob|tree|raw)|raw\.githubusercontent\.com\/TessereHQ\/tessere)\/main\/([^\s()<>"'`]+)/g;

const failures = [];
function report(where, message) {
  failures.push(`${where}: ${message}`);
}

const read = (file) => readFileSync(file, 'utf8');
const listOf = (names) => new Intl.ListFormat('en').format(names);

// The code fences of a Markdown file, and its other lines, each with its number. The lines of its
// frontmatter are apart from the prose: those between two lines `---` at its start.
function parseMarkdown(file) {
  const lines = read(file)
    .split('\n')
    .map((text, index) => ({ number: index + 1, text }));
  const end = lines[0].text === '---' ? lines.findIndex(({ text }, index) => index > 0 && text === '---') : -1;
  const fences = [];
  const prose = [];
  let open;
  for (const line of lines.slice(end + 1)) {
    const [, marker, label] = /^ *(```+)(\S*)/.exec(line.text) ?? [];
    if (open !== undefined && label === '' && marker.length >= open.marker.length) {
      open.closed = true;
      open = undefined;
    } else if (open !== undefined) {
      open.lines.push(line);
    } else if (marker !== undefined) {
      open = { number: line.number, marker, label, lines: [], closed: false };
      fences.push(open);
    } else {
      prose.push(line);
    }
  }
  return { frontmatter: end === -1 ? undefined : lines.slice(1, end), fences, prose };
}

// The frontmatter's fields, or undefined, reported, when it has none.
function fieldsOf(where, frontmatter, wanted) {
  let fields;
  try {
    // After an empty line, for the first `---`, so that the parser's errors count lines as the file does.
    fields = parse(['', ...(frontmatter ?? []).map(({ text }) => text)].join('\n'));
  } catch (error) {
    report(where, `the frontmatter isn't valid YAML: ${error.message}`);
    return undefined;
  }
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
    report(`${where}:1`, `it must start with frontmatter, ${wanted} between two lines "---".`);
    return undefined;
  }
  return fields;
}

// Prose by paragraph, since inline code and links may run over the end of a line.
function paragraphsOf(prose) {
  const paragraphs = [];
  for (const { number, text } of prose) {
    const last = paragraphs.at(-1);
    if (text.trim() === '') {
      continue;
    }
    if (last !== undefined && last.number + last.lines.length === number) {
      last.lines.push(text);
    } else {
      paragraphs.push({ number, lines: [text] });
    }
  }
  return paragraphs.map(({ number, lines }) => {
    const text = lines.join('\n');
    return { text, numberAt: (index) => number + text.slice(0, index).split('\n').length - 1 };
  });
}

const INLINE_CODE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/gs;

// The targets of the links in prose, outside inline code, each with its line.
function linksOf(prose) {
  return paragraphsOf(prose).flatMap(({ text, numberAt }) =>
    [
      ...text
        .replace(INLINE_CODE, (code) => code.replace(/[^\n]/g, ' '))
        .matchAll(/\]\(\s*<?([^)\s>]+)|^ *\[[^\]\n]+\]: *<?([^\s>]+)/gm),
    ].map(({ index, 1: inline, 2: definition }) => ({ number: numberAt(index), target: inline ?? definition })),
  );
}

// The anchors GitHub gives a file's headings: in lower case, without punctuation, with hyphens for
// spaces, and a number after one that is there already.
function anchorsOf(file) {
  const counts = new Map();
  const anchors = new Set();
  for (const { text } of parseMarkdown(file).prose) {
    const heading = /^#{1,6} (.+)$/.exec(text)?.[1];
    if (heading !== undefined) {
      const anchor = heading
        .trim()
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_\- ]/gu, '')
        .replaceAll(' ', '-');
      const count = counts.get(anchor) ?? 0;
      counts.set(anchor, count + 1);
      anchors.add(count === 0 ? anchor : `${anchor}-${count}`);
    }
  }
  return anchors;
}

// Reports a link whose file, or whose heading in it, doesn't exist, with what to do about it.
// `shown` names the file.
function checkTarget(where, path, anchor, shown, hint) {
  if (!existsSync(path)) {
    report(where, `a link is broken: ${shown} doesn't exist. ${hint}`);
  } else if (anchor !== undefined && /\.(?:md|markdown)$/.test(path) && !anchorsOf(path).has(anchor)) {
    report(where, `a link is broken: ${shown} has no heading for #${anchor}. ${hint}`);
  }
}

function checkLinks(file, prose) {
  const where = relative(root, file);
  for (const { number, target } of linksOf(prose)) {
    if (!/^[a-z][a-z+.-]*:/i.test(target)) {
      report(
        `${where}:${number}`,
        `the link ${target} is relative, and a chapter is exported without the files around it: write a URL, ${GITHUB}<path>#<heading>, or leave the link out.`,
      );
    }
  }
  // In fences and inline code too.
  for (const [index, text] of read(file).split('\n').entries()) {
    for (const [, target] of text.matchAll(GITHUB_URL)) {
      const [path, anchor] = target.replace(/[.,;:]+$/, '').split('#');
      checkTarget(`${where}:${index + 1}`, join(root, path), anchor, path, 'Link to where its text is now.');
    }
  }
}

// A line of code, with its indentation apart from its text.
function codeLine(line) {
  const text = line.trim();
  return { text, indent: text === '' ? 0 : line.indexOf(text) };
}

// Whether a script holds a fence's excerpts, in their order. The fence may be indented otherwise
// than the script, but by the same number of spaces on every line: indentation is the syntax.
function holds(script, excerpts) {
  return script.some((line, start) => {
    const shift = line.indent - excerpts[0][0].indent;
    const isAt = (excerpt, at) =>
      excerpt.every(({ text, indent }, index) => {
        const other = script[at + index];
        return other?.text === text && (text === '' || other.indent === indent + shift);
      });
    if (!isAt(excerpts[0], start)) {
      return false;
    }
    let end = start + excerpts[0].length;
    return excerpts.slice(1).every((excerpt) => {
      const at = script.findIndex((_, index) => index >= end && isAt(excerpt, index));
      end = at + excerpt.length;
      return at !== -1;
    });
  });
}

function checkExcerpt(where, label, lines, dir) {
  const { extensions, gap } = EXCERPTS[label];
  const scripts = globSync(
    extensions.map((extension) => `**/*.${extension}`),
    { cwd: dir },
  ).map((path) => read(join(dir, path)).split('\n').map(codeLine));
  // The line for lines left out parts two excerpts.
  const excerpts = lines
    .map(({ text }) => (text.trim() === gap ? gap : text))
    .join('\n')
    .split(new RegExp(`^${RegExp.escape(gap)}$`, 'm'))
    .map((excerpt) => excerpt.replace(/^(?: *\n)+/, '').trimEnd())
    .filter((excerpt) => excerpt !== '')
    .map((excerpt) => excerpt.split('\n').map(codeLine));
  if (excerpts.length > 0 && scripts.some((script) => holds(script, excerpts))) {
    return;
  }
  const known = new Set(['', gap, ...scripts.flat().map(({ text }) => text)]);
  const unknown = lines.find(({ text }) => !known.has(text.trim()));
  const reason =
    unknown === undefined
      ? 'They have its lines, but none has them in this order and with this indentation.'
      : `None has its line ${unknown.number}: ${unknown.text.trim()}`;
  report(
    where,
    `the ${label} fence isn't an excerpt of one of the ${extensions.map((extension) => `.${extension}`).join(' or ')} files beside it: copy the code from the file, with a line "${gap}" in place of lines left out. ${reason}`,
  );
}

// The names of the blocks that a manifest gives scripts: its types, those nested in them, and the
// entries that a schema calls by a capitalized name, such as the `Params` of a Workflow.
function blocksOf(manifest) {
  const names = new Set();
  const visit = (value) => {
    if (typeof value !== 'object' || value === null) {
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'types' || key === 'properties') {
        for (const name of Object.keys(child).filter((each) => /^[A-Z]/.test(each))) {
          names.add(name);
        }
      }
      visit(child);
    }
  };
  visit(manifest);
  return names;
}

// The name of a block in inline code: not a part of `Content-Type`, the id `@Foo`, or a word all in
// capitals, such as `GET`.
const NAME = /(?<![\w@-])[A-Z]\w*[a-z]\w*(?![\w-])/g;

// The capitalized names in a chapter's inline code, each with its line.
function namesInProse(prose) {
  return paragraphsOf(prose).flatMap(({ text, numberAt }) =>
    [...text.matchAll(INLINE_CODE)].flatMap(({ index, 2: code }) => {
      // Left out: strings, and the words of paths and file names.
      const rest = code
        .replace(/"[^"]*"|'[^']*'/g, '""')
        .replace(/\S*(?:\/|\.(?:md|markdown|tess|json|yaml|[jt]s)\b)\S*/g, '');
      // A block's name is never followed by another word: this is text, such as an error message.
      if (/\b[A-Z]\w* \w/.test(rest)) {
        return [];
      }
      return (rest.match(NAME) ?? []).map((name) => ({ number: numberAt(index), name }));
    }),
  );
}

// The names of blocks in a fence, each with its line. In Tessere code, a block starts its line, and
// nothing follows but its id, a type or a comment. Other code, such as a command, may name a type,
// but a contract's names are its own.
function namesInFence({ label, lines }, types) {
  if (label !== 'tess' && label in EXCERPTS) {
    return [];
  }
  return lines.flatMap(({ number, text }) => {
    const names =
      label === 'tess'
        ? (/^ *(?:- )?([A-Z]\w*)(?:\(|:| *$| +\/\/)/.exec(text)?.slice(1) ?? [])
        : (text.match(NAME) ?? []).filter((name) => types.has(name));
    return names.map((name) => ({ number, name, isTess: label === 'tess' }));
  });
}

// What a chapter may name: `allowed`, the names of blocks; `scope`, which says whose they are; and
// `util`, whether its code may use that.
function checkText(file, { fences, prose, frontmatter = [] }, { allowed, scope, util }, { owners, types }) {
  const where = relative(root, file);
  checkLinks(file, [...frontmatter, ...prose]);
  for (const fence of fences) {
    const { number, label, lines, closed } = fence;
    if (!closed) {
      report(`${where}:${number}`, 'the code fence isn\'t closed: end it with a line "```".');
    } else if (!LABELS.includes(label)) {
      report(
        `${where}:${number}`,
        `the code fence ${label === '' ? 'has no label' : `has the label "${label}"`}: give it one of ${LABELS.join(', ')}. Tessere code is tess.`,
      );
    } else if (label in EXCERPTS) {
      checkExcerpt(`${where}:${number}`, label, lines, dirname(file));
      // `util.std` is Tessere's own, in every distribution (CORE-053).
      const helper = lines.find(({ text }) =>
        /(?<![\w.$-])util\b(?!\s*\.\s*std\b)/.test(text.replace(/(?:^|\s)\/\/.*$/, '')),
      );
      if (label === 'tess' && !util && helper !== undefined) {
        report(
          `${where}:${helper.number}`,
          'the code uses util, whose helpers, apart from util.std, are the choice of each distribution: write it without them, or leave the line out with "// ...".',
        );
      }
    }
  }
  const named = [
    ...namesInProse([...frontmatter, ...prose]),
    // An unknown name in a fence isn't a block: the `examples` step validates what it is taken from.
    ...fences.flatMap((fence) => namesInFence(fence, types)).filter(({ name }) => owners.has(name)),
  ];
  for (const { number, name, isTess } of named.sort((a, b) => a.number - b.number)) {
    if (allowed.has(name) || OTHER_NAMES.has(name)) {
      continue;
    }
    report(
      `${where}:${number}`,
      owners.has(name)
        ? `${name} is a block of ${listOf(owners.get(name))}, which a distribution with this text may not have. Name only blocks of ${scope}${isTess === true ? ', and put "// ..." in place of the lines of others' : ''}.`
        : `${name} is in no manifest.yaml: correct it, or, if it isn't a block, add it to OTHER_NAMES in scripts/check-skills.mjs.`,
    );
  }
}

function checkChapter(file, scope, blocks) {
  const where = relative(root, file);
  const markdown = parseMarkdown(file);
  const fields = fieldsOf(where, markdown.frontmatter, 'a description');
  if (fields !== undefined) {
    const { description, ...others } = fields;
    // As the command writes it, in one line.
    const line = typeof description === 'string' ? description.trim().replace(/\s+/g, ' ') : '';
    if (line === '') {
      report(`${where}:1`, 'the frontmatter needs a description, a text that says when to open the chapter.');
    } else if (line.length > MAX_CHAPTER_DESCRIPTION) {
      report(
        `${where}:1`,
        `the description has ${line.length} characters, and each skill with the chapter has it in SKILL.md: shorten it to at most ${MAX_CHAPTER_DESCRIPTION}.`,
      );
    }
    if (Object.keys(others).length > 0) {
      report(`${where}:1`, `the frontmatter has only a description: remove ${listOf(Object.keys(others))}.`);
    }
  }
  const [first, ...rest] = markdown.prose.filter(({ text }) => text.trim() !== '');
  const isTitle = ({ text }) => /^# \S/.test(text);
  if (first === undefined || !isTitle(first)) {
    report(`${where}:${first?.number ?? 1}`, 'the text must start with the chapter\'s title, such as "# Workflows".');
  }
  for (const { number } of rest.filter(isTitle)) {
    report(`${where}:${number}`, 'a chapter has one "# " heading, its title at the start: make this one "## ".');
  }
  checkText(file, markdown, scope, blocks);
}

function checkBase(file, scope, blocks) {
  const where = relative(root, file);
  const markdown = parseMarkdown(file);
  if (markdown.frontmatter !== undefined) {
    report(`${where}:1`, 'the base has no frontmatter: the export writes that of SKILL.md.');
  }
  const first = markdown.prose.find(({ text }) => text.trim() !== '');
  if (first === undefined || !/^## \S/.test(first.text)) {
    report(
      `${where}:${first?.number ?? 1}`,
      'the base must start with a "## " heading: the export writes what comes before it.',
    );
  }
  for (const { number } of markdown.prose.filter(({ text }) => /^# /.test(text))) {
    report(
      `${where}:${number}`,
      'the base has no "# " heading, since the export writes the title: make this one "## ".',
    );
  }
  checkText(file, markdown, scope, blocks);
}

// The text that a package gives the skill, or undefined, with what is wrong with how it gives it.
function textOf({ name, path, metadata }) {
  const where = `${path}/package.json`;
  const named = metadata.tessere?.skill;
  const isBase = name === BASE_PACKAGE;
  if (named === undefined && !isBase) {
    if (existsSync(join(root, path, 'skill'))) {
      report(
        `${path}/skill`,
        `the package doesn't name its chapter, so no skill has it: give its package.json "tessere": { "skill": "${CHAPTER}" }, or remove the folder.`,
      );
    }
    return undefined;
  }
  const expected = isBase ? BASE : CHAPTER;
  if (named !== undefined && (isBase || named !== CHAPTER)) {
    report(
      where,
      isBase
        ? `the package has the base of every skill, ${BASE}, and no chapter: remove "skill" from its "tessere".`
        : `the chapter is ${named}: put it at ${CHAPTER}, as every package of this repository does. The images delete *.md.`,
    );
  } else if (!isBase && metadata.tessere.manifest === undefined && !existsSync(join(root, path, 'services.yaml'))) {
    report(
      where,
      'only a component, an expression engine or a distribution has a chapter: no skill would have this one.',
    );
  }
  const published = (metadata.files ?? []).filter((file) => /^(?:\.\/)?skill(?:\/|$)/.test(file));
  if (published.length !== 1 || published[0] !== expected) {
    report(
      where,
      `"files" must name "${expected}" and nothing else of skill/, so that the package has the text, but not its scripts.`,
    );
  }
  const file = join(root, path, expected);
  if (!existsSync(file)) {
    report(where, `${expected} doesn't exist: write it, as the existing chapters are.`);
    return undefined;
  }
  return file;
}

// Runs a distribution's command, and gives its exit status and what it wrote.
function command({ path, bins }, args) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [join(root, path, bins[0]), ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: Infinity,
  });
  if (error !== undefined) {
    throw error;
  }
  return { status, stdout, stderr };
}

// The files below a folder, with what they hold, by their paths from it.
function contentsOf(folder) {
  const files = readdirSync(folder, { recursive: true }).filter((path) => statSync(join(folder, path)).isFile());
  return new Map(files.sort().map((path) => [path, read(join(folder, path))]));
}

// Exports a distribution's skill into a folder, and checks it.
function checkSkill(distribution, types, target) {
  const { path } = distribution;
  const where = `The skill of ${path}`;
  const run = () => {
    const { status, stdout, stderr } = command(distribution, ['export', 'skills', '--target', target]);
    if (status !== 0 || !existsSync(join(target, 'SKILL.md'))) {
      report(
        where,
        `export skills exited with ${status}, and wrote ${status === 0 ? 'no SKILL.md' : 'this'}:\n${stdout}${stderr}`.trimEnd(),
      );
      return undefined;
    }
    return contentsOf(target);
  };
  const files = run();
  if (files === undefined) {
    return;
  }

  const skill = files.get('SKILL.md');
  const fields = fieldsOf(
    `${where}, SKILL.md`,
    parseMarkdown(join(target, 'SKILL.md')).frontmatter,
    'a name and a description',
  );
  if (fields !== undefined) {
    const { name, description } = fields;
    if (name !== basename(target)) {
      report(
        `${where}, SKILL.md:1`,
        `the name is ${name}, but the folder is ${basename(target)}: the command must name it so.`,
      );
    }
    if (typeof description !== 'string' || description === '' || description.length > MAX_SKILL_DESCRIPTION) {
      report(
        `${where}, SKILL.md:1`,
        `the description has ${String(description ?? '').length} characters: the command must write one of 1 to ${MAX_SKILL_DESCRIPTION}.`,
      );
    }
  }
  const count = skill.trimEnd().split('\n').length;
  if (count > MAX_LINES) {
    report(
      `${where}, SKILL.md`,
      `it has ${count} lines, more than ${MAX_LINES}, and an agent reads them all each time: shorten packages/distro/${BASE}, or what the command writes around it.`,
    );
  }
  const words = new Set(skill.match(/\w+/g));
  const missing = types.filter((type) => !words.has(type));
  if (missing.length > 0) {
    report(
      `${where}, SKILL.md`,
      `it doesn't name ${listOf(missing)}, which the distribution's export components lists: export skills must list every type.`,
    );
  }
  for (const file of files.keys()) {
    if (file.endsWith('.md')) {
      for (const { number, target: link } of linksOf(parseMarkdown(join(target, file)).prose)) {
        if (!/^[a-z][a-z+.-]*:/i.test(link)) {
          const [linked, anchor] = link.split('#');
          const to = linked === '' ? join(target, file) : resolve(target, dirname(file), linked);
          checkTarget(
            `${where}, ${file}:${number}`,
            to,
            anchor,
            linked || file,
            'The command must write what it links to.',
          );
        }
      }
    }
  }

  const again = run();
  if (again === undefined) {
    return;
  }
  for (const file of new Set([...files.keys(), ...again.keys()])) {
    const [before, after] = [files, again].map((each) => each.get(file)?.split('\n'));
    if (before === undefined || after === undefined) {
      report(
        `${where}, ${file}`,
        `only the ${before === undefined ? 'second' : 'first'} of two exports has the file: exporting again must give the same files.`,
      );
    } else if (files.get(file) !== again.get(file)) {
      const line = before.findIndex((text, index) => text !== after[index]);
      report(
        `${where}, ${file}:${line === -1 ? before.length + 1 : line + 1}`,
        'the line differs when the skill is exported again, which must give the same files.',
      );
    }
  }
}

const workspace = packages.map((pkg) => ({ ...pkg, metadata: JSON.parse(read(join(root, pkg.path, 'package.json'))) }));

// Each distribution with a command, and what `export components --json` says that it has.
const distributions = workspace
  .filter(({ path, bins }) => bins.length > 0 && existsSync(join(root, path, 'services.yaml')))
  .map((distribution) => {
    const { status, stdout, stderr } = command(distribution, ['export', 'components', '--json']);
    if (status !== 0) {
      console.error(`The command of ${distribution.path} can't list its components:\n${stderr}`);
      process.exit(1);
    }
    return { ...distribution, components: JSON.parse(stdout).components };
  });

// The blocks of each package, the packages that have each block, and the names of all types. Each
// manifest is completed as a distribution reads it, so that its types marked `span` take `Telemetry`
// (CORE-056).
const manifests = new Map(
  workspace
    .filter(({ path }) => existsSync(join(root, path, 'manifest.yaml')))
    .map(({ name, path }) => [name, completeManifest(parse(read(join(root, path, 'manifest.yaml'))), name)]),
);
const blocks = new Map([...manifests].map(([name, manifest]) => [name, blocksOf(manifest)]));
const owners = new Map();
for (const [name, names] of blocks) {
  for (const block of names) {
    owners.set(block, [...(owners.get(block) ?? []), name]);
  }
}
const types = new Set([...manifests.values()].flatMap((manifest) => Object.keys(manifest.types ?? {})));

// What the text of a package may name.
function scopeOf({ name }) {
  const distribution = distributions.find((each) => each.name === name);
  if (distribution !== undefined) {
    const allowed = new Set(distribution.components.flatMap(({ manifest }) => [...blocksOf(manifest)]));
    return { allowed, scope: 'the packages its services.yaml wires', util: true };
  }
  const own = blocks.get(name)?.size > 0 && !ALWAYS.includes(name);
  const allowed = new Set([...(own ? [name] : []), ...ALWAYS].flatMap((each) => [...blocks.get(each)]));
  const always = `the packages that every distribution starts with, ${listOf(ALWAYS)}`;
  const scope = own ? `its own package and of ${always}` : always;
  return { allowed, scope, util: false };
}

let texts = 0;
for (const pkg of workspace) {
  const file = textOf(pkg);
  if (file !== undefined) {
    texts += 1;
    (pkg.name === BASE_PACKAGE ? checkBase : checkChapter)(file, scopeOf(pkg), { owners, types });
  }
}

// Only once the texts are right: what is wrong with one would show again in each skill that has it.
if (failures.length === 0) {
  mkdirSync(join(root, '.tmp'), { recursive: true });
  const temporary = mkdtempSync(join(root, '.tmp', 'skill-check-'));
  try {
    for (const distribution of distributions) {
      const all = distribution.components.flatMap(({ manifest }) => Object.keys(manifest.types));
      checkSkill(distribution, all, join(temporary, basename(distribution.path)));
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  console.error(
    `${failures.length} ${failures.length === 1 ? 'problem' : 'problems'} with the agent skill. The rules, and why they are so, are at the top of scripts/check-skills.mjs.`,
  );
  process.exit(1);
}
process.stderr.write(
  `The agent skill's base and its ${texts - 1} chapters are valid, and so are the skills of ${listOf(distributions.map(({ path }) => path))}.\n`,
);
