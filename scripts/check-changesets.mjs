/**
 * Checks the changesets in `.changeset/`, and, with `--branch`, that a branch has a changeset for
 * each package whose published files it changes. See "Changesets" in CONTRIBUTING.md.
 *
 * Usage:
 *   npm run lint [changesets]
 *   npm run changeset:check [-- --base <ref>]
 *   node scripts/check-changesets.mjs [--branch [--base <ref>]]
 *
 * Without arguments, as the `changesets` step of `npm run lint`, it checks each changeset: that it
 * names only packages that are released, the public ones and the VS Code extension, `tessere`; that
 * it gives each a level of `patch` or `minor`, since a major moves every package at once and none
 * is being prepared; and that a changeset that names packages has a text, their changelogs' line.
 * An empty changeset names no package. It also checks that each range on another package of the
 * repository admits every release of its major from a minimum (VER-004): within major 0, `^0` or
 * `>=0.y.z <1.0.0`, since npm reads `^0.y.z` as `0.y.x` only, as `npm install` writes it.
 *
 * With `--branch`, as `npm run changeset:check`, it then compares the working tree, committed or
 * not, with the commit where the branch left `<base>`: by default `origin/main`, or `main` where
 * there is no `origin`. Each released package whose published files changed must be named by a
 * changeset that the branch adds or changes, unless the branch adds an empty changeset. A package's
 * published files are those its `files` field gives, with its package.json, README and LICENSE,
 * and the `src/` that its `dist/` is built from, tests aside; the extension's are those its .vsix
 * holds, or bundles, as it bundles `src/`. A package.json in
 * which only `version` changed, as the Version Packages pull request changes it, isn't a change.
 * CI runs it on pull requests; the pre-commit hook doesn't, so that the first commits of a piece of
 * work aren't held up.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, matchesGlob } from 'node:path';
import { parse } from 'yaml';
import { changesets as pending, packages, root } from './workspace.mjs';

// The VS Code extension's package, which is private on npm but released to the Marketplace.
const EXTENSION = 'tessere';

// What the extension's .vsix holds, as its .vscodeignore says, and src/, which it bundles.
const EXTENSION_FILES = ['src', 'syntaxes', 'images', 'language-configuration.json', '!src/**/*.test.ts'];

// The sources a package's dist/ is built from, which it doesn't publish, but which change what it
// publishes.
const SOURCES = ['src', '!src/**/*.test.ts'];

const LEVELS = ['patch', 'minor'];

const released = new Map(
  packages.filter((pkg) => !pkg.private || pkg.name === EXTENSION).map((pkg) => [pkg.name, pkg]),
);
const known = new Set(packages.map((pkg) => pkg.name));

const args = process.argv.slice(2);
const branch = args.includes('--branch');
const baseIndex = args.indexOf('--base');
const unknown = args.filter((arg, index) => arg !== '--branch' && arg !== '--base' && index !== baseIndex + 1);
if (unknown.length > 0 || (baseIndex !== -1 && (!branch || args[baseIndex + 1] === undefined))) {
  console.error('Usage: node scripts/check-changesets.mjs [--branch [--base <ref>]]');
  process.exit(1);
}

function git(gitArgs) {
  const { status, stdout, stderr } = spawnSync('git', gitArgs, { cwd: root, encoding: 'utf8' });
  if (status !== 0) {
    console.error(`git ${gitArgs.join(' ')} failed: ${stderr.trim()}`);
    process.exit(1);
  }
  return stdout;
}

function lines(text) {
  return text.split('\n').filter((line) => line !== '');
}

// A changeset's packages and levels, and its text, or the reason it can't be read.
function readChangeset(file) {
  const text = readFileSync(join(root, file), 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  if (match === null) {
    return { file, problems: ['has no front matter between two lines of ---'] };
  }
  let releases;
  try {
    releases = parse(match[1]) ?? {};
  } catch (error) {
    return { file, problems: [`has front matter that isn't YAML: ${error.message.split('\n')[0]}`] };
  }
  if (typeof releases !== 'object' || Array.isArray(releases)) {
    return { file, problems: ['has front matter that maps no package to its level'] };
  }
  return { file, releases, summary: (match[2] ?? '').trim(), problems: [] };
}

// Why a changeset can't be released, if it can't.
function check(changeset) {
  const { releases, summary, problems } = changeset;
  for (const [name, level] of Object.entries(releases ?? {})) {
    if (!known.has(name)) {
      problems.push(`names ${name}, which is no package of this repository`);
    } else if (!released.has(name)) {
      problems.push(`names ${name}, which is private and never released`);
    } else if (level === 'major') {
      problems.push(
        `gives ${name} a major release, which moves every package to the next major at once, and none is being prepared`,
      );
    } else if (!LEVELS.includes(level)) {
      problems.push(`gives ${name} the level ${String(level)}: a changeset gives patch or minor`);
    }
  }
  if (Object.keys(releases ?? {}).length > 0 && summary === '') {
    problems.push('has no text for the changelogs of the packages it names');
  }
  return changeset;
}

const changesets = pending().map((file) => check(readChangeset(file)));

const invalid = changesets.filter(({ problems }) => problems.length > 0);
if (invalid.length > 0) {
  console.error('These changesets can\'t be released (see "Changesets" in CONTRIBUTING.md):');
  for (const { file, problems } of invalid) {
    for (const problem of problems) {
      console.error(`  ${file} ${problem}`);
    }
  }
  process.exit(1);
}

// The ranges between packages, which admit every release of the major from a minimum (VER-004):
// `^0`, or `>=0.y.z <1.0.0`, within major 0, where npm reads `^0.y.z` as `0.y.x` only; `^x` or
// `^x.y.z` from 1.0.
const versions = new Map(
  packages.map(({ name, path }) => [name, JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')).version]),
);
const narrow = [];
for (const { name, path } of packages) {
  const metadata = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [dependency, range] of Object.entries(metadata[field] ?? {})) {
      if (!versions.has(dependency)) {
        continue;
      }
      const major = Number(versions.get(dependency).split('.')[0]);
      const admitted =
        major === 0
          ? range === '^0' || /^>=0\.\d+\.\d+ <1\.0\.0$/.test(range)
          : new RegExp(`^\\^${major}(?:\\.\\d+\\.\\d+)?$`).test(range);
      if (!admitted) {
        narrow.push(`  ${name} ${field} ${dependency}: ${range}`);
      }
    }
  }
}
if (narrow.length > 0) {
  console.error(
    'These ranges between packages don\'t admit every release of the major: within major 0, give ^0, or >=0.y.z <1.0.0 for a minimum, since npm reads ^0.y.z as 0.y.x only (see "Versioning" in CONTRIBUTING.md):',
  );
  console.error(narrow.join('\n'));
  process.exit(1);
}

if (!branch) {
  const named = new Set(changesets.flatMap(({ releases }) => Object.keys(releases)));
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  process.stderr.write(
    changesets.length === 0
      ? 'No changesets are pending.\n'
      : `${count(changesets.length, 'changeset')} pending, naming ${count(named.size, 'package')}.\n`,
  );
  process.exit(0);
}

// The branch: the files it changes since it left the base, in the working tree, and those it adds.
const base =
  baseIndex !== -1
    ? args[baseIndex + 1]
    : spawnSync('git', ['rev-parse', '--verify', '--quiet', 'origin/main'], { cwd: root }).status === 0
      ? 'origin/main'
      : 'main';
const fork = git(['merge-base', base, 'HEAD']).trim();
const changed = new Set([
  ...lines(git(['diff', '--name-only', '--no-renames', fork])),
  ...lines(git(['ls-files', '--others', '--exclude-standard'])),
]);

// A package.json changes what a package publishes, unless only its version changed.
function packageJsonChanged(file) {
  if (!existsSync(join(root, file))) {
    return true;
  }
  const { status, stdout } = spawnSync('git', ['show', `${fork}:${file}`], { cwd: root, encoding: 'utf8' });
  if (status !== 0) {
    return true;
  }
  const before = JSON.parse(stdout);
  const after = JSON.parse(readFileSync(join(root, file), 'utf8'));
  delete before.version;
  delete after.version;
  return JSON.stringify(before) !== JSON.stringify(after);
}

function published(relative, files) {
  if (/^(?:README|LICENSE)[^/]*$/i.test(relative)) {
    return true;
  }
  const included = files.filter((entry) => !entry.startsWith('!'));
  const excluded = files.filter((entry) => entry.startsWith('!')).map((entry) => entry.slice(1));
  return (
    included.some((entry) => relative === entry || relative.startsWith(`${entry}/`) || matchesGlob(relative, entry)) &&
    !excluded.some((entry) => matchesGlob(relative, entry))
  );
}

const touched = [];
for (const pkg of released.values()) {
  const metadata = JSON.parse(readFileSync(join(root, pkg.path, 'package.json'), 'utf8'));
  const files = pkg.name === EXTENSION ? EXTENSION_FILES : [...(metadata.files ?? []), ...SOURCES];
  const prefix = `${pkg.path}/`;
  const changes = [...changed].filter((file) => file.startsWith(prefix));
  if (
    changes.some((file) => {
      const relative = file.slice(prefix.length);
      return relative === 'package.json' ? packageJsonChanged(file) : published(relative, files);
    })
  ) {
    touched.push(pkg.name);
  }
}

const ours = changesets.filter(({ file }) => changed.has(file));
const empty = ours.find(({ releases }) => Object.keys(releases).length === 0);
const named = new Set(ours.flatMap(({ releases }) => Object.keys(releases)));
const missing = touched.filter((name) => !named.has(name));

if (touched.length === 0) {
  process.stderr.write(`This branch changes no package's published files since ${base}.\n`);
} else if (missing.length === 0) {
  process.stderr.write(
    `The changesets of this branch name ${touched.length === 1 ? 'the package' : `the ${touched.length} packages`} it changes.\n`,
  );
} else if (empty !== undefined) {
  process.stderr.write(
    `This branch adds an empty changeset, ${empty.file}, so it releases none of what no changeset names: ${missing.join(', ')}.\n`,
  );
} else {
  console.error(
    `This branch changes what these packages publish, but no changeset of the branch names them: ${missing.join(', ')}.`,
  );
  console.error(
    'Add one with npm run changeset, or, when the change shouldn\'t release them, an empty one with npm run changeset -- --empty. See "Changesets" in CONTRIBUTING.md.',
  );
  process.exit(1);
}
