/**
 * Releases what the Version Packages pull request versioned: it publishes to npm each version that
 * isn't published yet, tags each, and creates the GitHub release. CI's `release` job runs it after
 * that pull request is merged. See "Releasing" in CONTRIBUTING.md.
 *
 * Usage:
 *   npm run release [-- --dry-run] [-- <npm-publish-option> ...]
 *   npm run release -- --publish-only [<npm-publish-option> ...]
 *   npm run release -- --pending
 *   npm run release -- --deprecate <package>@<version> ... "<message>" [--dry-run]
 *   npm run release -- --protect [--dry-run]
 *   npm run release -- --trust [<package> ...] [--dry-run]
 *
 * It releases the public packages. A package's version is released once it is tagged, as
 * `<name>@<version>`. It does nothing for those, and for the others:
 *
 * 1. It asks the registry which of their versions are published already, cleans and builds the rest,
 *    and publishes them, those a package depends on first, with npm's lifecycle scripts off, as
 *    `npm run pack` packs them. It publishes each distribution, the Standard Distribution,
 *    `@tessere/tessere`, and the CLI Distribution, `@tessere/tessere-cli`, after the packages it
 *    depends on, with an `npm-shrinkwrap.json` of the versions it installs, every package it gets
 *    through its dependencies included, which it writes from the registry once they are published
 *    there, and deletes afterwards. A failure stops it; running it again goes on where it stopped.
 * 2. Once every version is published, it tags them on the commit it runs on, and pushes the tags.
 * 3. It creates one GitHub release, "Tessere <version>", on the Standard Distribution's tag, with the
 *    new section of the changelog of each package tagged on the commit, or, when the Standard
 *    Distribution isn't among them, a GitHub release on each one's tag. It skips a GitHub release
 *    that exists, and needs `gh`, with a GH_TOKEN.
 *
 * The VS Code extension, `tessere`, which the Marketplace gets rather than npm, is versioned with
 * the packages, but not tagged until CI publishes it to the Marketplace, so that its first tag
 * marks its first release there. Its tag will be `vscode@<version>`, which `TAGGED_EXTENSION`
 * turns on.
 *
 * In GitHub Actions, it gives the step's outputs `distribution` and `cli-distribution`, the versions
 * of the Standard Distribution and the CLI Distribution that are tagged on the commit, from which
 * CI tags their images.
 *
 * `--dry-run` says what it would publish, tag and release, and packs what it would publish with
 * `npm publish --dry-run`, changing nothing. `--publish-only` publishes, and leaves the tags and the
 * GitHub release to CI, as the first release does: a maintainer publishes it by hand (CONTRIBUTING.md,
 * "Setting up releases"). `--pending` says whether anything isn't tagged yet, and how many pending
 * changesets release something, leaving out empty ones, as the outputs `release` and `changesets`,
 * from which CI decides whether to release, and whether to version.
 * `--deprecate` deprecates each version it names on npm with the message, as a faulty release is
 * (no version is ever unpublished). Other options are passed to `npm publish`, such as `--otp`.
 *
 * Two options set up npm for CI's releases, with a maintainer's login (CONTRIBUTING.md, "Setting up
 * releases"). `--protect` makes publishing each public package require two-factor authentication,
 * and refuse tokens: CI publishes through trusted publishing, which this doesn't affect.
 * `--trust` gives each package it names, or by default each public package whose version isn't
 * published yet, as on the branch of a Version Packages pull request, a trusted publisher: this
 * repository's `ci.yml`, in the environment `npm`, allowed to publish directly. npm sets one up only
 * for a package that exists, and it expires unless it publishes within 2 days, so it is set up
 * just before the first release that CI publishes of the package. Both go on past a package npm
 * refuses, such as one that has a trusted publisher already, and name those at the end.
 *
 * Except for `--dry-run`, `--pending`, `--deprecate`, `--protect` and `--trust`, it needs a working tree without changes, and
 * it publishes with the credentials npm has: CI's trusted publishing, or a maintainer's login. Run
 * it through npm, whose npm it uses.
 */
import { execFile, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { build, changesets, clean, packages, root } from './workspace.mjs';

const DISTRIBUTION = '@tessere/tessere';
// The distributions, each published with its shrinkwrap, whose images CI builds from the version
// that is tagged, the output named here gives (DIST-013).
const DISTRIBUTIONS = new Map([
  [DISTRIBUTION, 'distribution'],
  ['@tessere/tessere-cli', 'cli-distribution'],
]);
const EXTENSION = 'tessere';
// Whether the extension is released, and tagged, with the packages: once CI publishes it to the
// Marketplace (the release proposal, section 9).
const TAGGED_EXTENSION = false;
const SHRINKWRAP = 'npm-shrinkwrap.json';
const INSTALLED = ['dependencies', 'optionalDependencies', 'peerDependencies'];
// The trusted publisher of every package: the workflow that publishes, and its environment.
const WORKFLOW = 'ci.yml';
const ENVIRONMENT = 'npm';
// npm's advice, between calls that change a package's settings, against its rate limit.
const SETTINGS_PAUSE = 2_000;

const USAGE = `Usage:
  npm run release [-- --dry-run] [-- <npm-publish-option> ...]
  npm run release -- --publish-only [<npm-publish-option> ...]
  npm run release -- --pending
  npm run release -- --deprecate <package>@<version> ... "<message>" [--dry-run]
  npm run release -- --protect [--dry-run]
  npm run release -- --trust [<package> ...] [--dry-run]`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function say(message) {
  process.stderr.write(`${message}\n`);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function git(args, { quiet = false } = {}) {
  const { status, stdout, stderr } = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (status !== 0) {
    if (quiet) {
      return undefined;
    }
    fail(`git ${args.join(' ')} failed: ${stderr.trim()}`);
  }
  return stdout;
}

function lines(text) {
  return text.split('\n').filter((line) => line !== '');
}

// The npm that runs the script, as `runNpm` of workspace.mjs uses it, with its output shown.
function npm(args, options = {}) {
  if (!process.env.npm_execpath) {
    fail('Run this command through npm: npm run release.');
  }
  return spawnSync(process.execPath, [process.env.npm_execpath, ...args], { cwd: root, stdio: 'inherit', ...options });
}

function output(values) {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
    );
  }
}

// The arguments.
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const publishOnly = args.includes('--publish-only');
const pending = args.includes('--pending');
const deprecateIndex = args.indexOf('--deprecate');
const protect = args.includes('--protect');
const trustIndex = args.indexOf('--trust');
if (
  [publishOnly, pending, deprecateIndex !== -1, protect, trustIndex !== -1].filter(Boolean).length > 1 ||
  (pending && dryRun)
) {
  fail(USAGE);
}

const released = packages
  .filter((pkg) => !pkg.private || (TAGGED_EXTENSION && pkg.name === EXTENSION))
  .map((pkg) => {
    const metadata = readJson(join(root, pkg.path, 'package.json'));
    const tag = `${pkg.name === EXTENSION ? 'vscode' : pkg.name}@${metadata.version}`;
    return { ...pkg, metadata, version: metadata.version, tag };
  });
const byName = new Map(released.map((pkg) => [pkg.name, pkg]));

// --deprecate: each version it names, with one message.
if (deprecateIndex !== -1) {
  const rest = args.filter((arg, index) => index > deprecateIndex && arg !== '--dry-run');
  const message = rest.at(-1);
  const specs = rest.slice(0, -1);
  if (specs.length === 0 || message.startsWith('-')) {
    fail(USAGE);
  }
  for (const spec of specs) {
    const match = /^(@?[^@]+)@(\d+\.\d+\.\d+\S*)$/.exec(spec);
    if (match === null || !byName.has(match[1]) || byName.get(match[1]).private) {
      fail(`${spec} isn't a version of a package this repository publishes: give <package>@<version>.`);
    }
  }
  for (const spec of specs) {
    if (dryRun) {
      say(`Would deprecate ${spec}: ${message}`);
    } else if (npm(['deprecate', spec, message]).status !== 0) {
      fail(`Deprecating ${spec} failed. Those before it are deprecated; run it again for the rest.`);
    }
  }
  process.exit(0);
}

// Runs an npm command that changes a package's settings for each package, pausing between them, and
// names those npm refused.
async function settings(list, describe, npmArgs) {
  const refused = [];
  for (const [index, pkg] of list.entries()) {
    if (dryRun) {
      say(`Would ${describe(pkg)}.`);
      continue;
    }
    if (index > 0) {
      await sleep(SETTINGS_PAUSE);
    }
    if (npm(npmArgs(pkg)).status !== 0) {
      refused.push(pkg.name);
    }
  }
  if (refused.length > 0) {
    fail(`npm refused it for ${refused.join(', ')}: see its errors above. The others are done.`);
  }
  const count = `${list.length} package${list.length === 1 ? '' : 's'}`;
  say(dryRun ? `${count}.` : `Done for ${count}.`);
  process.exit(0);
}

// --protect: two-factor authentication, and no tokens, to publish each public package.
if (protect) {
  if (args.some((arg) => arg !== '--protect' && arg !== '--dry-run')) {
    fail(USAGE);
  }
  await settings(
    released.filter((pkg) => !pkg.private),
    (pkg) => `make publishing ${pkg.name} require two-factor authentication, and refuse tokens`,
    (pkg) => ['access', 'set', 'mfa=publish', pkg.name],
  );
}

// --trust: a trusted publisher for each package it names, or for each whose version isn't published.
if (trustIndex !== -1) {
  const names = args.filter((arg) => !arg.startsWith('-'));
  if (args.some((arg) => arg.startsWith('-') && arg !== '--trust' && arg !== '--dry-run')) {
    fail(USAGE);
  }
  for (const name of names) {
    if (!byName.has(name) || byName.get(name).private) {
      fail(`${name} isn't a package this repository publishes.`);
    }
  }
  const repository = /github\.com[/:]([^/]+\/[^/#]+?)(?:\.git)?(?:[/#]|$)/i.exec(
    (({ repository: value }) => (typeof value === 'string' ? value : value?.url))(
      readJson(join(root, 'packages/distro/package.json')),
    ) ?? '',
  )?.[1];
  if (repository === undefined) {
    fail("The packages' repository isn't on GitHub, so there is no workflow to trust.");
  }
  const list =
    names.length > 0
      ? names.map((name) => byName.get(name))
      : await unpublished(released.filter((pkg) => !pkg.private));
  if (list.length === 0) {
    fail(
      "Every version here is published, so it can't tell which packages to trust. Run it on the branch of the Version Packages pull request, whose versions aren't published yet, or name the packages: npm run release -- --trust <package> ...",
    );
  }
  await settings(
    list,
    (pkg) => `trust ${repository}'s ${WORKFLOW}, in the environment ${ENVIRONMENT}, to publish ${pkg.name}`,
    (pkg) => [
      'trust',
      'github',
      pkg.name,
      '--file',
      WORKFLOW,
      '--repository',
      repository,
      '--environment',
      ENVIRONMENT,
      '--allow-publish',
      '--yes',
    ],
  );
}

const known = new Set(['--dry-run', '--publish-only', '--pending']);
const publishOptions = args.filter((arg) => !known.has(arg));
if (publishOptions.length > 0 && !publishOptions[0].startsWith('-')) {
  fail(`${USAGE}\nIt releases every package whose version isn't released, so it takes no packages.`);
}

// What isn't tagged: on CI, the checkout has every tag; elsewhere, the tags of origin are fetched.
if (!process.env.CI && git(['remote'], { quiet: true })?.includes('origin')) {
  if (git(['fetch', '--quiet', '--tags', 'origin'], { quiet: true }) === undefined) {
    if (!dryRun && !pending) {
      fail("Can't fetch the tags of origin, so can't tell what is released.");
    }
    say("Can't fetch the tags of origin: what follows goes by the local tags.");
  }
}
const tags = new Set(lines(git(['tag', '--list'])));
const untagged = released.filter(({ tag }) => !tags.has(tag));

if (pending) {
  // The changesets that release something: an empty one names no package, and the next release's
  // versioning deletes it with the others.
  const count = changesets().filter((file) => {
    const front = /^---\r?\n([\s\S]*?)^---/m.exec(readFileSync(join(root, file), 'utf8'));
    return front === null || front[1].trim() !== '';
  }).length;
  say(
    untagged.length === 0
      ? 'Every version is released.'
      : `${untagged.length} ${untagged.length === 1 ? 'version is' : 'versions are'} to be released: ${untagged.map(({ tag }) => tag).join(', ')}.`,
  );
  say(
    `${count} ${count === 1 ? 'changeset that releases something is' : 'changesets that release something are'} pending.`,
  );
  output({ release: untagged.length > 0, changesets: count });
  process.exit(0);
}

if (!dryRun && git(['status', '--porcelain', '--untracked-files=no']).trim() !== '') {
  fail('The working tree has changes: release from a clean checkout of main.');
}

// Whether a version is on the registry: `npm view` gives nothing for a version that isn't, or E404.
function published({ name, version }) {
  if (!process.env.npm_execpath) {
    fail('Run this command through npm: npm run release.');
  }
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [process.env.npm_execpath, 'view', `${name}@${version}`, 'version', '--json'],
      { cwd: root },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout.trim() !== '');
        } else if (/"code":\s*"E404"/.test(stdout)) {
          resolve(false);
        } else {
          fail(`npm view ${name}@${version} failed:\n${stderr.trim()}`);
        }
      },
    );
  });
}

async function unpublished(list) {
  const result = [];
  for (let index = 0; index < list.length; index += 8) {
    const batch = list.slice(index, index + 8);
    const answers = await Promise.all(batch.map((pkg) => published(pkg)));
    result.push(...batch.filter((_, position) => !answers[position]));
  }
  return result;
}

// The packages, each after those of the list it depends on.
function ordered(list) {
  const names = new Set(list.map(({ name }) => name));
  const done = new Set();
  const result = [];
  const visit = (pkg) => {
    if (done.has(pkg.name)) {
      return;
    }
    done.add(pkg.name);
    for (const field of INSTALLED) {
      for (const dependency of Object.keys(pkg.metadata[field] ?? {})) {
        if (names.has(dependency)) {
          visit(byName.get(dependency));
        }
      }
    }
    result.push(pkg);
  };
  list.forEach(visit);
  return result;
}

const toPublish = ordered(await unpublished(untagged.filter((pkg) => !pkg.private)));
const toTag = untagged;

say(
  toPublish.length === 0
    ? 'Every version is published.'
    : `To publish: ${toPublish.map(({ name, version }) => `${name}@${version}`).join(', ')}.`,
);
if (!publishOnly) {
  say(toTag.length === 0 ? 'Every version is tagged.' : `To tag: ${toTag.map(({ tag }) => tag).join(', ')}.`);
}

// How long the shrinkwrap waits for the registry to give the versions just published: npm processes
// a new version for minutes before it serves it, and a new package for longer.
const REGISTRY_WAIT = 30 * 60_000;
const REGISTRY_RETRY = 20_000;

// Resolves a project's dependencies as the registry gives them, as `npm install` does, and returns
// the lockfile once `stale` finds nothing in it to wait for. Until then, it tries again, with npm's
// output shown only if it gives up; `why` says what can't be done without them.
async function resolveFromRegistry(metadata, stale, why) {
  const directory = mkdtempSync(join(tmpdir(), 'tessere-registry-'));
  try {
    writeFileSync(join(directory, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`);
    const deadline = Date.now() + REGISTRY_WAIT;
    for (;;) {
      // Each attempt resolves afresh: npm keeps a lockfile whose versions are in range, so one an
      // earlier attempt wrote, with a version from before the release, would never move.
      rmSync(join(directory, 'package-lock.json'), { force: true });
      const { status, stdout, stderr } = npm(
        [
          'install',
          '--package-lock-only',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--prefer-online',
          '--prefix',
          directory,
        ],
        { cwd: directory, stdio: 'pipe', encoding: 'utf8' },
      );
      const lock = status === 0 ? readJson(join(directory, 'package-lock.json')) : undefined;
      const waitingFor = lock ? stale(lock) : [];
      if (lock && waitingFor.length === 0) {
        return lock;
      }
      // npm names the first package it can't resolve.
      const waiting =
        waitingFor.length > 0
          ? waitingFor.join(', ')
          : (/(?:No matching version found for |resource ')(@?[^@\s']+)/.exec(stderr)?.[1] ?? 'some of them');
      if (Date.now() > deadline) {
        process.stderr.write(`${stdout}${stderr}`);
        fail(
          `The registry still doesn't give every version just published (${waiting}), so ${why}. Once npm serves them, run it again: it publishes only what isn't published yet.`,
        );
      }
      say(`Waiting for the registry to give the versions just published (${waiting})...`);
      await sleep(REGISTRY_RETRY);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// A distribution's shrinkwrap: the lockfile of a project that is the distribution, as the
// registry resolves it once it gives the versions just published.
async function writeShrinkwrap(pkg) {
  // What it installs: the package.json without what installs nothing for its users.
  const metadata = Object.fromEntries(
    Object.entries(pkg.metadata).filter(([field]) => field !== 'devDependencies' && field !== 'scripts'),
  );
  const lock = await resolveFromRegistry(
    metadata,
    (resolved) =>
      Object.entries(resolved.packages)
        .map(([path, entry]) => [/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path)?.[1], entry.version])
        .filter(([name, version]) => byName.has(name) && byName.get(name).version !== version)
        .map(([name, version]) => `${name}@${version}`),
    "the shrinkwrap can't be written",
  );
  writeFileSync(join(root, pkg.path, SHRINKWRAP), `${JSON.stringify(lock, null, 2)}\n`);
}

// 1. Publishing.
if (toPublish.length > 0) {
  clean(toPublish);
  build(toPublish);
  for (const pkg of toPublish) {
    const shrinkwrap = join(root, pkg.path, SHRINKWRAP);
    if (DISTRIBUTIONS.has(pkg.name)) {
      if (dryRun && toPublish.length > 1) {
        say(`${pkg.name} would get its ${SHRINKWRAP} once the packages above are published.`);
      } else {
        await writeShrinkwrap(pkg);
      }
    }
    let status;
    try {
      status = npm([
        'publish',
        '--workspace',
        pkg.name,
        '--ignore-scripts',
        ...(dryRun ? ['--dry-run'] : []),
        ...publishOptions,
      ]).status;
    } finally {
      rmSync(shrinkwrap, { force: true });
    }
    if (status !== 0) {
      fail(
        `Publishing ${pkg.name}@${pkg.version} failed. Those before it are published; run it again for the rest. If npm refused it as published already, the registry is still processing it, as it does a new version for some minutes: run it again once \`npm view ${pkg.name}@${pkg.version}\` shows it.`,
      );
    }
  }
}

// Once npm serves the distributions that are about to be tagged, with what they install: CI builds
// their images from the registry right after, and npm serves a new version only some minutes after
// it is published.
const toServe = toTag.filter(({ name }) => DISTRIBUTIONS.has(name));
if (toServe.length > 0 && !dryRun) {
  await resolveFromRegistry(
    { private: true, dependencies: Object.fromEntries(toServe.map(({ name, version }) => [name, version])) },
    () => [],
    "their images can't be built",
  );
}

if (publishOnly) {
  say(
    dryRun
      ? 'Would leave the tags and the GitHub release to CI.'
      : 'Published. CI tags them, and creates the GitHub release.',
  );
  process.exit(0);
}

// 2. The tags, on this commit.
if (toTag.length > 0) {
  if (dryRun) {
    say(`Would tag ${git(['rev-parse', '--short', 'HEAD']).trim()} and push the tags.`);
  } else {
    for (const { tag } of toTag) {
      git(['tag', tag, 'HEAD']);
    }
    git(['push', '--quiet', '--atomic', 'origin', ...toTag.map(({ tag }) => `refs/tags/${tag}`)]);
    say(`Tagged ${toTag.length} ${toTag.length === 1 ? 'version' : 'versions'}.`);
  }
}

// 3. The GitHub releases, of what is tagged on this commit.
// A dry run tags nothing, so it counts what it would tag.
const atHead = new Set([...lines(git(['tag', '--points-at', 'HEAD'])), ...(dryRun ? toTag.map(({ tag }) => tag) : [])]);
const here = released.filter(({ tag }) => atHead.has(tag));

function section({ path, version }) {
  const file = join(root, path, 'CHANGELOG.md');
  if (!existsSync(file)) {
    return '';
  }
  const text = readFileSync(file, 'utf8').replace(/\r/g, '').split('\n');
  const start = text.findIndex((line) => line.trim() === `## ${version}`);
  if (start === -1) {
    return '';
  }
  const end = text.findIndex((line, index) => index > start && /^## /.test(line));
  return text
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim();
}

// A section for each package whose changelog has one for its version, then a list of the others, such
// as each package of the first release, which has no changelog yet.
function notes(list) {
  const sections = [];
  const others = [];
  for (const pkg of list) {
    const body = section(pkg);
    if (body === '') {
      others.push(`- \`${pkg.name}\` ${pkg.version}`);
    } else {
      sections.push(`## \`${pkg.name}\` ${pkg.version}\n\n${body}`);
    }
  }
  if (others.length > 0) {
    sections.push(`${sections.length > 0 ? '## Also released\n\n' : ''}${others.join('\n')}`);
  }
  return sections.join('\n\n');
}

function createRelease(tag, title, body, latest) {
  if (dryRun) {
    say(`Would create the GitHub release "${title}", on ${tag}.`);
    return;
  }
  if (spawnSync('gh', ['release', 'view', tag], { cwd: root, stdio: 'ignore' }).status === 0) {
    say(`The GitHub release on ${tag} exists.`);
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'tessere-release-'));
  try {
    const file = join(directory, 'notes.md');
    writeFileSync(file, `${body}\n`);
    const { status, error } = spawnSync(
      'gh',
      ['release', 'create', tag, '--verify-tag', '--title', title, '--notes-file', file, `--latest=${latest}`],
      { cwd: root, stdio: 'inherit' },
    );
    if (error?.code === 'ENOENT') {
      fail("gh isn't installed, or isn't on the PATH: it creates the GitHub release.");
    }
    if (status !== 0) {
      fail(`Creating the GitHub release on ${tag} failed. Run it again to create it.`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const distribution = here.find(({ name }) => name === DISTRIBUTION);
if (distribution) {
  // The distributions, the Standard Distribution first, then the extension, then the rest by name.
  const ranks = [...DISTRIBUTIONS.keys(), EXTENSION];
  const rank = (pkg) => (ranks.includes(pkg.name) ? ranks.indexOf(pkg.name) : ranks.length);
  const list = here.toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  createRelease(distribution.tag, `Tessere ${distribution.version}`, notes(list), true);
} else {
  for (const pkg of here) {
    createRelease(pkg.tag, `${pkg.name} ${pkg.version}`, notes([pkg]), false);
  }
}
if (here.length === 0) {
  say('Nothing is tagged on this commit, so there is no GitHub release to create.');
}
// The version of each distribution tagged on this commit, whose image CI builds.
if (!dryRun) {
  output(
    Object.fromEntries(
      here.filter(({ name }) => DISTRIBUTIONS.has(name)).map(({ name, version }) => [DISTRIBUTIONS.get(name), version]),
    ),
  );
}
