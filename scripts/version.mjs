/**
 * Versions the packages from the pending changesets, which is what the Version Packages pull
 * request changes. See "Changesets" in CONTRIBUTING.md.
 *
 * Usage:
 *   npm run version:packages
 *
 * 1. It adds a changeset for each distribution, the Standard Distribution, `@tessere/tessere`, and
 *    the CLI Distribution, `@tessere/tessere-cli`, when a package it ships is released, at the
 *    highest level among those packages, listing them with their new versions. A package it ships
 *    is one it depends on, directly or through other packages of the repository. It also adds one
 *    for the VS Code extension, `tessere`, whenever the Standard Distribution is released, since the
 *    extension bundles its export, at the distribution's level.
 * 2. It runs `changeset version`, which gives each package that a changeset names its next version,
 *    writes its changelog, and deletes the changesets. The ranges between packages don't change
 *    (`bumpVersionsWithWorkspaceProtocolOnly` in `.changeset/config.json`): a package raises its
 *    range on another only when it needs something newer, as a change of its own (VER-002). The
 *    script fails if they changed.
 * 3. It updates package-lock.json, with npm, which must be the version of package.json's
 *    `packageManager`, and formats what changed with Prettier.
 *
 * It does nothing when no changeset is pending. The changelog lines link GitHub's pull requests
 * when a GITHUB_TOKEN is set, and are the changesets' text otherwise (`scripts/changelog.mjs`).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changesets, packages, root, run, runNpm } from './workspace.mjs';

const FOLDER = join(root, '.changeset');
const DISTRIBUTION = '@tessere/tessere';
// Each distribution, with the file of the changeset this adds for it.
const DISTRIBUTIONS = [
  [DISTRIBUTION, 'standard-distribution.md'],
  ['@tessere/tessere-cli', 'cli-distribution.md'],
];
const EXTENSION = 'tessere';
const LEVELS = ['none', 'patch', 'minor', 'major'];

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

if (changesets().length === 0) {
  process.stderr.write('No changesets are pending, so nothing is versioned.\n');
  process.exit(0);
}

const pinned = readJson(join(root, 'package.json')).packageManager.replace(/^npm@/, '');
const npm = /\bnpm\/(\S+)/.exec(process.env.npm_config_user_agent ?? '')?.[1];
if (npm !== pinned) {
  console.error(
    `This updates package-lock.json, which only npm ${pinned}, the packageManager of package.json, writes as CI reads it, but this is npm ${npm ?? 'of an unknown version'}. Run npx -y npm@${pinned} run version:packages.`,
  );
  process.exit(1);
}

const byName = new Map(
  packages.map((pkg) => [pkg.name, { ...pkg, metadata: readJson(join(root, pkg.path, 'package.json')) }]),
);

// The packages of the repository that a package depends on, directly or through others.
function shippedBy(name, found = new Set()) {
  for (const dependency of Object.keys(byName.get(name).metadata.dependencies ?? {})) {
    if (byName.has(dependency) && !found.has(dependency)) {
      found.add(dependency);
      shippedBy(dependency, found);
    }
  }
  return found;
}

// The ranges each package declares on the others, to check that versioning kept them.
function ranges() {
  const result = {};
  for (const { name, path } of byName.values()) {
    const metadata = readJson(join(root, path, 'package.json'));
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [dependency, range] of Object.entries(metadata[field] ?? {})) {
        if (byName.has(dependency)) {
          result[`${name} ${field} ${dependency}`] = range;
        }
      }
    }
  }
  return result;
}

function highest(levels) {
  return levels.reduce((top, level) => (LEVELS.indexOf(level) > LEVELS.indexOf(top) ? level : top), 'none');
}

function next(version, level) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (match === null) {
    console.error(`${version} is a pre-release, or no version, which this script doesn't version.`);
    process.exit(1);
  }
  const [major, minor, patch] = match.slice(1).map(Number);
  return level === 'major'
    ? `${major + 1}.0.0`
    : level === 'minor'
      ? `${major}.${minor + 1}.0`
      : `${major}.${minor}.${patch + 1}`;
}

function list(releases) {
  return releases
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(({ name, newVersion }) => `- \`${name}\` ${newVersion}`)
    .join('\n');
}

function writeChangeset(file, name, level, text) {
  writeFileSync(join(FOLDER, file), `---\n'${name}': ${level}\n---\n\n${text}\n`);
}

// 1. The release plan of the pending changesets, and the changesets of what follows it.
const directory = mkdtempSync(join(tmpdir(), 'tessere-version-'));
let plan;
try {
  run('@changesets/cli/bin.js', ['status', '--output', join(directory, 'plan.json')]);
  plan = readJson(join(directory, 'plan.json'));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
const releases = plan.releases.filter(({ type }) => type !== 'none');

// The level and next version of a distribution, from the packages it ships that are released, for
// which it gets a changeset of its own.
function release(name, file) {
  const contents = releases.filter((each) => shippedBy(name).has(each.name));
  const own = releases.find((each) => each.name === name);
  const level = highest([...contents, ...(own ? [own] : [])].map(({ type }) => type));
  if (level !== 'none' && contents.length > 0) {
    writeChangeset(file, name, level, `Released with:\n${list(contents)}`);
  }
  return {
    level,
    version: level === 'none' ? undefined : next(own?.oldVersion ?? byName.get(name).metadata.version, level),
  };
}

const distributions = new Map(DISTRIBUTIONS.map(([name, file]) => [name, release(name, file)]));
const { level, version } = distributions.get(DISTRIBUTION);
if (level !== 'none') {
  const bundled = releases.filter(({ name }) => shippedBy(EXTENSION).has(name));
  writeChangeset(
    'vscode-extension.md',
    EXTENSION,
    level,
    `Released with the Standard Distribution ${version}, whose export it bundles${bundled.length > 0 ? `, and with:\n${list(bundled)}` : '.'}`,
  );
}

// 2. The versions and changelogs, with the ranges as they were.
const before = ranges();
run('@changesets/cli/bin.js', ['version']);
const after = ranges();
const moved = Object.keys(before).filter((key) => before[key] !== after[key]);
if (moved.length > 0) {
  console.error('changeset version changed ranges between packages, which it must keep as they are:');
  for (const key of moved) {
    console.error(`  ${key}: ${before[key]} → ${after[key]}`);
  }
  process.exit(1);
}

// 3. The lockfile, and the format of what changed.
runNpm(['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
const versioned = new Set([
  ...releases.map(({ name }) => name),
  ...(level === 'none' ? [] : [DISTRIBUTION, EXTENSION]),
]);
const files = [...versioned]
  .flatMap((name) => ['package.json', 'CHANGELOG.md'].map((file) => join(byName.get(name).path, file)))
  .filter((file) => existsSync(join(root, file)));
run('prettier/bin/prettier.cjs', ['--write', '--log-level', 'warn', ...files]);
process.stderr.write(`Versioned ${versioned.size} packages.\n`);
