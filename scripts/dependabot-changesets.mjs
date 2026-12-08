/**
 * Writes the changesets of a Dependabot pull request, which Dependabot can't write itself. See
 * "Changesets" in CONTRIBUTING.md.
 *
 * Usage:
 *   node scripts/dependabot-changesets.mjs <base> <name>
 *
 * It compares the package.json of each released package, the public ones and the VS Code
 * extension, `tessere`, in the working tree with the one at `<base>`, the commit where the pull
 * request left main. For each package whose dependencies changed, those that its users install, it
 * writes `.changeset/<name>-<folder>.md`, a `patch` that lists what changed. When an update changes
 * a released package's package.json otherwise, as its devDependencies, it writes
 * `.changeset/<name>.md`, an empty changeset, which `npm run changeset:check` accepts for what
 * releases nothing. An update that changes no released package, as one of the root's
 * devDependencies, of the lockfile alone or of a GitHub Action, needs no changeset, and gets none:
 * a push to Dependabot's pull request would stop Dependabot from rebasing it. A maintainer raises a
 * level before merging when a new major of a dependency changes what users see. It writes nothing
 * when the changesets of `<name>` exist already.
 *
 * It imports nothing but Node's modules, so that the workflow that runs it, in
 * `.github/workflows/dependabot-changesets.yml`, needs no `npm ci`.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const FOLDER = join(root, '.changeset');
const EXTENSION = 'tessere';

// The dependencies that a package's users install with it.
const INSTALLED = ['dependencies', 'optionalDependencies', 'peerDependencies'];

const [base, name, ...rest] = process.argv.slice(2);
if (base === undefined || name === undefined || rest.length > 0 || !/^[\w-]+$/.test(name)) {
  console.error('Usage: node scripts/dependabot-changesets.mjs <base> <name>, a name of letters, digits, - and _');
  process.exit(1);
}

if (
  readdirSync(FOLDER).some((file) => file === `${name}.md` || (file.startsWith(`${name}-`) && file.endsWith('.md')))
) {
  process.stderr.write(`The changesets of ${name} are there already.\n`);
  process.exit(0);
}

// The packages, in the order of the root tsconfig.json's references, as scripts/workspace.mjs finds them.
const paths = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')).references.map(({ path }) => path);

function metadataAt(path) {
  const { status, stdout } = spawnSync('git', ['show', `${base}:${path}/package.json`], {
    cwd: root,
    encoding: 'utf8',
  });
  return status === 0 ? JSON.parse(stdout) : {};
}

// A package.json without its version and the dependencies its users install.
function otherFields(metadata) {
  return JSON.stringify(
    Object.entries(metadata).filter(([field]) => field !== 'version' && !INSTALLED.includes(field)),
  );
}

let written = 0;
let otherwise = false;
for (const path of paths) {
  const after = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'));
  if (after.private === true && after.name !== EXTENSION) {
    continue;
  }
  const before = metadataAt(path);
  otherwise ||= otherFields(before) !== otherFields(after);
  const updates = [];
  const removed = [];
  for (const field of INSTALLED) {
    const was = before[field] ?? {};
    const is = after[field] ?? {};
    updates.push(
      ...Object.entries(is)
        .filter(([dependency, range]) => was[dependency] !== range)
        .map(([dependency, range]) => `\`${dependency}\` to \`${range}\``),
    );
    removed.push(
      ...Object.keys(was)
        .filter((dependency) => !(dependency in is))
        .map((dependency) => `\`${dependency}\``),
    );
  }
  if (updates.length === 0 && removed.length === 0) {
    continue;
  }
  const text = [
    updates.length > 0 ? `Updates ${updates.join(', ')}.` : '',
    removed.length > 0 ? `Removes ${removed.join(', ')}.` : '',
  ]
    .filter((sentence) => sentence !== '')
    .join(' ');
  writeFileSync(join(FOLDER, `${name}-${basename(path)}.md`), `---\n'${after.name}': patch\n---\n\n${text}\n`);
  written += 1;
}

if (written > 0) {
  process.stderr.write(`Wrote ${written === 1 ? 'a changeset' : `${written} changesets`}, .changeset/${name}-*.md.\n`);
}
if (otherwise) {
  writeFileSync(join(FOLDER, `${name}.md`), '---\n---\n');
  process.stderr.write(`Wrote the empty changeset .changeset/${name}.md, for what releases nothing.\n`);
} else if (written === 0) {
  process.stderr.write('The update changes no released package, so it needs no changeset.\n');
}
