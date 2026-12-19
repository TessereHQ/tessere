import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DistributionExport } from '@tessere/dsl';
import { readChapter, readPackage } from '@tessere/manifest';
import type { Chapter, PackageInfo } from '@tessere/manifest';
import type { Distribution } from '@tessere/runtime';
import { Runtime } from '@tessere/runtime';
import { stringify } from 'yaml';

// The skill that `tessere export skills` exports (CLI-014): what a coding
// agent needs to write scripts for this distribution, as https://agentskills.io
// specifies skills, in SKILL.md and a file for each chapter that the
// distribution's packages have (SKILL-002).

/** What a skill is composed of. */
export type SkillParts = {
  distribution: Distribution;
  /** The distribution's export, which says what blocks it has. */
  exported: DistributionExport;
  /** What every distribution's skill says, in Markdown, from a heading of level 2 on. */
  base: string;
  /** The chapters, by the name of their package, the distribution's own among them. */
  chapters: ReadonlyMap<string, Chapter>;
  /** The names of the command's own commands and groups of commands, such as `validate` and `export`. */
  commands: readonly string[];
};

/** The files of a skill: their text, by their path in its folder, written with `/`. */
export type SkillFiles = ReadonlyMap<string, string>;

/** What an export of a skill did. */
export type SkillResult = {
  /** The folder it wrote the skill to, in full. */
  directory: string;
  /** The paths in it of the files it wrote. */
  written: string[];
  /** The paths in it of the files of an earlier export that it removed. */
  removed: string[];
};

const commandOf = ({ command }: Distribution): string => command ?? 'tessere';

// Reading the parts ----------------------------------------------------------

// The part that every distribution's skill has, beside this package's src/
// and dist/.
const BASE = fileURLToPath(new URL('../skill/base.markdown', import.meta.url));

// The distribution's own package, whose package.json is beside its service
// definition. Undefined if there is none, as for a distribution that is no
// package. `readPackage` can't find it: it needs no entry point.
async function ownPackage(services: string): Promise<PackageInfo | undefined> {
  const directory = dirname(resolve(services));
  const file = join(directory, 'package.json');
  if ((await statsOf(file)) === undefined) {
    return undefined;
  }
  return { directory, metadata: JSON.parse(await readFile(file, 'utf8')) as PackageInfo['metadata'] };
}

/**
 * Reads what a distribution's skill is composed of: its export, and the
 * chapters of its own package, of the component packages whose blocks it
 * offers, and of its expression engines. No component's code is loaded.
 *
 * @throws Error if the distribution can't be loaded, or a chapter that a
 *   package.json names can't be read or isn't written as one.
 */
export async function readParts(distribution: Distribution, commands: readonly string[]): Promise<SkillParts> {
  const exported = await Runtime.export(distribution);
  const chapters = new Map<string, Chapter>();
  const add = async (name: string, info: PackageInfo): Promise<void> => {
    const chapter = await readChapter(info);
    if (chapter !== undefined) {
      chapters.set(name, chapter);
    }
  };
  const own = await ownPackage(distribution.services);
  if (own !== undefined) {
    await add(distribution.name, own);
  }
  for (const name of packagesOf(exported)) {
    if (name !== distribution.name) {
      await add(name, await readPackage(name, resolve(distribution.services)));
    }
  }
  return { distribution, exported, base: await readFile(BASE, 'utf8'), chapters, commands };
}

// The packages whose chapters the skill may have, each once: those that give
// a block that the distribution doesn't exclude, in the order of its service
// definition, and those of its expression engines. An engine that is no
// package has no name.
function packagesOf({ components, expressions }: DistributionExport): string[] {
  return [
    ...new Set([
      ...components.filter(({ manifest }) => Object.keys(manifest.types).length > 0).map((each) => each.package),
      ...Object.values(expressions.engines).map((engine) => engine.package),
    ]),
  ].filter((name) => name !== '');
}

// Composing ------------------------------------------------------------------

// The comment that marks a file as exported, and says from which package. A
// later export finds its own files by it.
const commentOf = (distribution: Distribution): string =>
  `<!-- Exported by ${commandOf(distribution)} export skills from ${distribution.name} ${distribution.version}. Don't edit it: export it again. -->`;

// The comment at the start of an exported file, or after the frontmatter of
// SKILL.md, whatever the command and the version. `export skills` was `skill`
// before it was released, on main and its images, so a folder that `skill`
// wrote is taken for an earlier export too, and replaced: only the new form
// is written.
const COMMENT = /^\s*(?:---\r?\n[\s\S]*?\n---\r?\n)?\s*<!-- Exported by \S+ (?:export skills|skill) from (\S+) /;

// The package that the text of a file was exported from. Undefined for a
// file that wasn't exported.
const exportedFrom = (text: string): string | undefined => COMMENT.exec(text)?.[1];

// What the skill's format allows as its name, which is its folder's.
const NAME = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

// The most characters the skill's format allows its description.
const DESCRIPTION_LENGTH = 1024;

// The file of a package's chapter, such as references/acme/connector-sms.md
// for @acme/connector-sms.
const referenceOf = (name: string): string => `references/${name.replace(/^@/, '')}.md`;

const code = (text: string): string => `\`${text}\``;

// Names as a sentence lists them: a, b and c.
function listOf(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

// A description on one line, which ends as a sentence does.
const sentenceOf = (text: string): string =>
  text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(?<![.!?])$/, '.');

// Text that names the command `tessere`, with the distribution's command in
// its place, wherever it is run: before one of its commands or groups, or an
// option. So neither @tessere/workflow nor ./tessere/run.tess changes.
function withCommand(text: string, { distribution, commands }: SkillParts): string {
  const use = new RegExp(`(?<![\\w@/.-])tessere(?= (?:(?:${commands.join('|')})(?![\\w-])|--?[a-z]))`, 'g');
  return text.replace(use, () => commandOf(distribution));
}

// What the distribution is called, on one line: the name its service
// definition gives it, or else its package's (DIST-011).
const titleOf = ({ title, name }: Distribution): string => (title ?? name).replace(/\s+/g, ' ');

// The same with the package's name, which a distribution without a title is
// called by already.
const fullNameOf = (distribution: Distribution): string =>
  distribution.title === undefined ? distribution.name : `${titleOf(distribution)} (${distribution.name})`;

// Whether the distribution's scripts describe apps, which run once, rather
// than services, which keep running (CLI-002).
const runsApps = ({ components, root }: DistributionExport): boolean =>
  components.some(({ manifest }) => Object.hasOwn(manifest.types, root) && manifest.types[root]?.kind === 'app');

// The names of the distribution's blocks, by their kind, of the packages that
// `accepts` accepts.
function blocksByKind(
  { components }: DistributionExport,
  accepts: (name: string) => boolean = () => true,
): Map<string, string[]> {
  const kinds = new Map<string, string[]>();
  for (const { manifest } of components.filter((component) => accepts(component.package))) {
    for (const [name, { kind }] of Object.entries(manifest.types)) {
      kinds.set(kind, [...(kinds.get(kind) ?? []), name]);
    }
  }
  return kinds;
}

// The skill's description, by which an agent decides whether to open the
// skill, so it says when: for which requests, and for the scripts of which
// distribution, since a project may have the skills of two. It promises only
// what the distribution has: each listener, connector and model by what it
// is for, such as Kafka for KafkaListener. If that is too long, it names
// fewer of each.
function descriptionOf({ distribution, exported }: SkillParts): string {
  const command = commandOf(distribution);
  const kinds = blocksByKind(exported);
  const subjects = ['listener', 'connector', 'model'].flatMap((kind) => {
    const suffix = new RegExp(`(?<=.)${kind}$`, 'i');
    const names = [...new Set((kinds.get(kind) ?? []).map((name) => name.replace(suffix, '')))];
    return names.length === 0 ? [] : [{ kind, names }];
  });
  const apps = runsApps(exported);
  const describe = (count: number): string => {
    const parts = [
      ...(kinds.has('workflow') ? ['workflows'] : []),
      ...(kinds.has('agent') ? ['agents'] : []),
      ...subjects.map(({ kind, names }) => {
        const shown = names.length > count ? [...names.slice(0, count), 'others'] : names;
        return count === 0 ? `${kind}s` : `${kind}s (${shown.join(', ')})`;
      }),
    ];
    return [
      apps
        ? 'Builds, changes, tests and debugs command-line apps written with Tessere, which run once in a terminal:'
        : 'Builds, changes, tests and debugs Tessere services, which run until they are stopped:',
      `.tess files whose root block is ${exported.root}, for the ${command} command of ${fullNameOf(distribution)}.`,
      `Use it whenever the user mentions Tessere${command === 'tessere' ? '' : ` or ${command}`},`,
      `whenever a project holds such files, and for any request to create or edit one${parts.length === 0 ? '' : `, its ${listOf(parts)}`},`,
      `or its tests (.test.tess), or to explain an error of ${command} validate, test or run. Read it before writing`,
      'any .tess code, even for a small change: the language resembles YAML, HCL and JavaScript but is none of them,',
      `and many wrong guesses pass ${command} validate without a word. A script with another root block belongs to`,
      'another distribution.',
    ].join(' ');
  };
  let count = Math.max(0, ...subjects.map(({ names }) => names.length));
  while (count > 0 && describe(count).length > DESCRIPTION_LENGTH) {
    count -= 1;
  }
  return describe(count).slice(0, DESCRIPTION_LENGTH);
}

// A Markdown link to a package's chapter. Its title is Markdown too, so what
// it escapes already stays, and a bracket or a backslash that would change
// where the link's text ends is escaped.
const linkTo = (name: string, { title }: Chapter): string =>
  `[${title.replace(/\\.|[\\[\]]/g, (each) => (each.length > 1 ? each : `\\${each}`))}](${referenceOf(name)})`;

// What SKILL.md starts with: which distribution it is of, how to run its
// command and its scripts, what to read first, and when the skill is out of
// date.
function introductionOf({ distribution, exported, chapters }: SkillParts): string {
  const command = commandOf(distribution);
  const { name, version } = distribution;
  const { root } = exported;
  const apps = runsApps(exported);
  const rootPackage = exported.components.find(({ manifest }) => Object.hasOwn(manifest.types, root))?.package;
  const first = [...new Set([name, rootPackage])].flatMap((each) => {
    const chapter = each === undefined ? undefined : chapters.get(each);
    return each === undefined || chapter === undefined ? [] : [linkTo(each, chapter)];
  });
  return [
    `This skill describes ${code(name)} ${version}, whose command is ${code(command)}. Use the first of these that exists: ${code(`./${command}`)}, ${code(`node_modules/.bin/${command}`)}, ${code(command)} on the ${code('PATH')}. If none does, ask the user how they want to install ${code(name)}, and install nothing globally without asking.`,
    `The root block of its scripts is ${code(root)}: a script with another one belongs to another distribution. ${
      apps
        ? `A script runs once, with what the user would type after ${code('--')}:`
        : 'A script runs until it is stopped, so start it in the background:'
    }`,
    `\`\`\`bash\n${command} run --script src/index.tess ${apps ? '-- <what the user would type>' : '--watch'}\n\`\`\``,
    ...(first.length === 0 ? [] : [`Before you write a script, read ${listOf(first)}.`]),
    `This skill is out of date when ${code(`${command} --version`)} gives another version than ${version}, or ${code(`${command} export components`)} lists a block that this file doesn't name. Then export it again: ${code(`${command} export skills --target <this file's folder>`)}.`,
  ].join('\n\n');
}

// The chapters, each with when to open it and the blocks of its package:
// the distribution's own first, and then in the order of `packagesOf`.
function indexOf(parts: SkillParts): string[] {
  const { distribution, exported, chapters } = parts;
  if (chapters.size === 0) {
    return [];
  }
  const lines = [...new Set([distribution.name, ...packagesOf(exported)])].flatMap((name) => {
    const chapter = chapters.get(name);
    if (chapter === undefined) {
      return [];
    }
    const blocks = [...blocksByKind(exported, (each) => each === name).values()].flat();
    return [
      [
        `- ${linkTo(name, chapter)}: ${sentenceOf(withCommand(chapter.description, parts))}`,
        ...(blocks.length === 0 ? [] : [`Blocks: ${blocks.map(code).join(', ')}.`]),
      ].join(' '),
    ];
  });
  return ['## Chapters', lines.join('\n')];
}

// The blocks that no chapter is about, by kind, as `tessere export components`
// lists them.
function otherBlocksOf({ distribution, exported, chapters }: SkillParts): string[] {
  const kinds = blocksByKind(exported, (name) => !chapters.has(name));
  if (kinds.size === 0) {
    return [];
  }
  const lines = [...kinds.keys()]
    .sort()
    .map((kind) => `- ${kind}: ${[...(kinds.get(kind) ?? [])].sort().map(code).join(', ')}`);
  return [
    chapters.size === 0 ? '## Blocks' : '## Blocks without a chapter',
    `Before you use one, read what ${code(`${commandOf(distribution)} export components --type <Block>`)} says of it.`,
    lines.join('\n'),
  ];
}

// The expression engines, by how an expression chooses each, and the helpers
// on their `util`, said once for the engines that have the same.
function expressionsOf({ exported }: SkillParts): string[] {
  const { default: fallback, engines } = exported.expressions;
  const lines = Object.entries(engines)
    .sort(([a], [b]) => Number(b === fallback) - Number(a === fallback))
    .map(([selector, engine]) => {
      const of = engine.package === '' ? "an engine of the distribution's own" : code(engine.package);
      return selector === fallback
        ? `- ${code('{{ }}')}, or ${code(`(${selector}){{ }}`)}: ${of}, the default`
        : `- ${code(`(${selector}){{ }}`)}: ${of}`;
    });
  // Tessere's own helpers, `util.std`, which every engine that takes helpers
  // has (CORE-053), are said apart from the distribution's.
  const shared = new Map<string, string[]>();
  for (const [selector, { util = {} }] of Object.entries(engines)) {
    const { std, ...own } = util;
    for (const part of [std === undefined ? {} : { std }, own]) {
      if (Object.keys(part).length > 0) {
        const helpers = helpersOf(part);
        shared.set(helpers, [...(shared.get(helpers) ?? []), code(selector)]);
      }
    }
  }
  const said = new Set<string>();
  return [
    '## Expressions',
    lines.join('\n'),
    ...[...shared].flatMap(([helpers, selectors]) => {
      const also = selectors.some((selector) => said.has(selector)) ? ' also' : '';
      selectors.forEach((selector) => said.add(selector));
      return [`${listOf(selectors)}${also} ${selectors.length === 1 ? 'has' : 'have'} these helpers:`, helpers];
    }),
  ];
}

type Util = NonNullable<DistributionExport['expressions']['engines'][string]['util']>;
type UtilMember = Util[string];

// What the distribution says of a helper or a member, as sentences.
function saidOf({ description, varies }: UtilMember): string[] {
  return [
    ...(description === undefined ? [] : [sentenceOf(description)]),
    ...(varies === true ? ["It varies, so a workflow's steps and result can't use it."] : []),
  ];
}

const nameOf = (path: string, { kind }: UtilMember): string => code(`${path}${kind === 'function' ? '()' : ''}`);

// A line for each member of a helper, at any depth, that has a description.
function describedMembersOf(path: string, { members = {} }: UtilMember): string[] {
  return Object.entries(members).flatMap(([name, member]) => [
    ...(member.description === undefined
      ? []
      : [`- ${nameOf(`${path}.${name}`, member)}: ${saidOf(member).join(' ')}`]),
    ...describedMembersOf(`${path}.${name}`, member),
  ]);
}

// The helpers of an engine: those that only have a name on one line, and a
// line for each, or each of its members, that the distribution says
// something of.
function helpersOf(util: Util): string {
  const named: string[] = [];
  const described: string[] = [];
  for (const [name, member] of Object.entries(util)) {
    const said = saidOf(member);
    if (said.length === 0) {
      named.push(nameOf(`util.${name}`, member));
    } else {
      described.push(`- ${nameOf(`util.${name}`, member)}: ${said.join(' ')}`);
    }
    described.push(...describedMembersOf(`util.${name}`, member));
  }
  return [...(named.length === 0 ? [] : [`- ${named.join(', ')}`]), ...described].join('\n');
}

/**
 * Composes the files of a distribution's skill: `SKILL.md`, and one file for
 * each chapter. It reads and writes nothing.
 *
 * @param name The skill's name, its folder's.
 */
export function composeSkill(parts: SkillParts, name: string): SkillFiles {
  const { distribution, chapters } = parts;
  const comment = commentOf(distribution);
  const frontmatter = stringify(
    {
      name,
      description: descriptionOf(parts),
      metadata: { distribution: distribution.name, version: distribution.version },
    },
    // Each value on its line, and as text: 1.0 would be a number.
    { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' },
  );
  const skill = [
    `---\n${frontmatter}---`,
    comment,
    `# ${titleOf(distribution)}`,
    introductionOf(parts),
    withCommand(parts.base, parts).trim(),
    ...indexOf(parts),
    ...otherBlocksOf(parts),
    ...expressionsOf(parts),
  ];
  return new Map([
    ['SKILL.md', `${skill.join('\n\n')}\n`],
    ...[...chapters].map(
      ([each, { text }]) => [referenceOf(each), `${comment}\n\n${withCommand(text, parts).trim()}\n`] as const,
    ),
  ]);
}

// Writing --------------------------------------------------------------------

// What is at a path, without following a link there. Undefined for nothing.
async function statsOf(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

// The paths of the files below a folder of the target, `references` at
// first, that an earlier export of the distribution wrote. A link is no file
// of an export, and what it leads to isn't in the target, so none is
// followed.
async function exportedIn(directory: string, folder: string, name: string): Promise<string[]> {
  if ((await statsOf(join(directory, folder)))?.isDirectory() !== true) {
    return [];
  }
  const files: string[] = [];
  for (const entry of await readdir(join(directory, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...(await exportedIn(directory, path, name)));
    } else if (entry.isFile() && path.endsWith('.md')) {
      if (exportedFrom(await readFile(join(directory, path), 'utf8')) === name) {
        files.push(path);
      }
    }
  }
  return files;
}

// Checks that nothing but a file of an earlier export of the distribution is
// where a file of the skill goes, or where a folder for it goes.
async function checkFree(directory: string, path: string, { name, command = 'tessere' }: Distribution): Promise<void> {
  const advice = 'Choose another --target, or move it first';
  const folders = path.split('/').slice(0, -1);
  for (const [index] of folders.entries()) {
    const folder = join(directory, ...folders.slice(0, index + 1));
    const stats = await statsOf(folder);
    if (stats === undefined) {
      return;
    }
    if (!stats.isDirectory()) {
      throw new Error(`${folder} is in the way of a folder that ${command} export skills writes to. ${advice}`);
    }
  }
  const file = join(directory, path);
  const stats = await statsOf(file);
  if (stats === undefined) {
    return;
  }
  const from = stats.isFile() ? exportedFrom(await readFile(file, 'utf8')) : undefined;
  if (from === undefined) {
    throw new Error(`${file} wasn't exported by ${command} export skills, which doesn't overwrite it. ${advice}`);
  }
  if (from !== name) {
    throw new Error(`${file} is of the skill of another distribution, ${from}, not of ${name}. ${advice}`);
  }
}

// Writes a file whole, or not at all: a part of one would have no comment,
// so that the next export would take it for somebody else's.
async function writeWhole(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = join(dirname(file), `.skill-${randomUUID()}`);
  try {
    await writeFile(temporary, text);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes the files of a distribution's skill to a folder, and removes those
 * that an earlier export wrote there and this one doesn't, with the folders
 * that this leaves empty. What else is in the folder stays.
 *
 * @throws Error if a file that isn't of an earlier export of the same
 *   distribution is in the way. Nothing has changed then.
 */
export async function writeSkill(
  files: SkillFiles,
  directory: string,
  distribution: Distribution,
): Promise<Omit<SkillResult, 'directory'>> {
  for (const path of files.keys()) {
    await checkFree(directory, path, distribution);
  }
  const removed = (await exportedIn(directory, 'references', distribution.name)).filter((path) => !files.has(path));

  for (const [path, text] of files) {
    await writeWhole(join(directory, path), text);
  }
  for (const path of removed) {
    await rm(join(directory, path));
    for (let folder = dirname(path); folder !== '.'; folder = dirname(folder)) {
      if ((await readdir(join(directory, folder))).length > 0) {
        break;
      }
      await rmdir(join(directory, folder));
    }
  }
  return { written: [...files.keys()], removed };
}

/**
 * Exports a distribution's skill to a folder (CLI-014).
 *
 * @param target The folder, whose name becomes the skill's. It is created if
 *   needed.
 * @param commands The names of the command's own commands and groups.
 * @throws Error if the folder's name can't be a skill's, the skill can't be
 *   composed, or a file that isn't the skill's own is in the way. Nothing has
 *   changed then.
 */
export async function exportSkill(
  distribution: Distribution,
  target: string,
  commands: readonly string[],
): Promise<SkillResult> {
  const directory = resolve(target);
  const name = basename(directory);
  if (!NAME.test(name)) {
    throw new Error(
      `'${name}' can't be the name of a skill, which is that of its folder: it must have 1 to 64 characters, of a to z, 0 to 9 and -, with no - at either end and no two in a row, such as --target .claude/skills/${NAME.test(commandOf(distribution)) ? commandOf(distribution) : 'tessere'}`,
    );
  }
  const files = composeSkill(await readParts(distribution, commands), name);
  // The target itself may be a link to the folder the skill is kept in.
  if ((await statsOf(directory)) !== undefined && !(await stat(directory)).isDirectory()) {
    throw new Error(`${directory} is a file, not a folder to write the skill to`);
  }
  return { directory, ...(await writeSkill(files, directory, distribution)) };
}
