/**
 * Runs repository lint checks for all packages or selected packages.
 *
 * Usage:
 *   npm run lint [<package> ...] [eslint|prettier|circular|specs|examples|distributions|skills|changesets|licenses|readme ...]
 *     [-- --no-eslint]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no package
 * selectors, checks cover the whole repository. With no step names, every step runs: `eslint`
 * performs type-aware linting, `prettier` checks formatting, `circular` uses madge to detect
 * runtime import cycles, `specs` checks that the SPEC.md of each component specifies its debugging
 * (see `check-specs.mjs`), `examples` validates the scripts of `examples/` and `docs/`, and those
 * of the agent skill's chapters, against their distributions (see `check-examples.mjs`), and
 * `distributions` checks that the services.yaml of each distribution in the repository is in step
 * with its package.json (see `check-distributions.mjs`), and `skills` checks those chapters, and
 * the skill that `tessere export skills` makes of them for each distribution (see
 * `check-skills.mjs`), and
 * `changesets` checks the pending changesets of `.changeset/` (see `check-changesets.mjs`), and
 * `licenses` checks that every package is under Apache-2.0 and that what the released ones install
 * is under a license they may use (see `check-licenses.mjs`), and `readme` checks that the README
 * of the Standard Distribution is the same as the root's, whose links are absolute (see
 * `sync-readme.mjs`). `examples`, `distributions`, `skills`, `changesets`, `licenses` and `readme`
 * cover the whole repository, so package selectors skip them unless they are named.
 *
 * `--no-eslint` runs the steps that would otherwise run, without `eslint`: CI's `lint` job uses it,
 * beside an `eslint` job. Unknown arguments fail the command.
 *
 * Examples:
 *   npm run lint
 *   npm run lint core
 *   npm run lint workflow runtime eslint prettier
 *   npm run lint listener-http specs
 *   npm run lint examples distributions
 *   npm run lint -- --no-eslint
 *
 * The script builds before ESLint and the repository's checks, because type-aware rules need
 * current declarations from package dependencies, and the checks run the built packages. Selecting only
 * `prettier`, `circular`, `specs`, `changesets`, `licenses` or `readme` skips the build.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { build, fail, parseArgs, root, run } from './workspace.mjs';

const { selected, rest: args } = parseArgs();
const skipEslint = args.includes('--no-eslint');
const rest = args.filter((arg) => arg !== '--no-eslint');
const paths = selected.map((pkg) => pkg.path);

// ESLint's type-checked rules hold a program of every package's sources and tests, which for the
// whole repository needs a heap of about 3 GB: near Node's default limit on a small machine, where
// a run could fail at random. A limit far above the need only lets the heap grow before it is
// collected.
const ESLINT_HEAP = '--max-old-space-size=4096';

const steps = {
  eslint: () => run('eslint/bin/eslint.js', paths.length ? paths : ['.'], [ESLINT_HEAP]),
  prettier: () => run('prettier/bin/prettier.cjs', ['--check', ...(paths.length ? paths : ['.'])]),
  circular: () =>
    run('madge/bin/cli.js', [
      '--circular',
      '--extensions',
      'ts',
      '--exclude',
      '(^|/)dist/',
      ...(paths.length ? paths : ['packages']),
    ]),
  specs: () => script('scripts/check-specs.mjs', paths),
  // In a process of its own, as the other steps are, so that nothing the runtime leaves open can
  // keep lint running.
  examples: () => script('scripts/check-examples.mjs'),
  distributions: () => script('scripts/check-distributions.mjs'),
  skills: () => script('scripts/check-skills.mjs'),
  changesets: () => script('scripts/check-changesets.mjs'),
  licenses: () => script('scripts/check-licenses.mjs'),
  readme: () => script('scripts/sync-readme.mjs', ['--check']),
};

// The steps that cover the whole repository, which naming packages leaves out.
const repositorySteps = ['examples', 'distributions', 'skills', 'changesets', 'licenses', 'readme'];

// The repository's steps that run the built packages.
const builtSteps = ['examples', 'distributions', 'skills'];

// Runs one of the repository's check scripts, with the arguments given, and exits if it fails.
function script(path, args = []) {
  const { status } = spawnSync(process.execPath, [join(root, path), ...args], { cwd: root, stdio: 'inherit' });
  if (status !== 0) {
    process.exit(status ?? 1);
  }
}

// The steps that run: those named, or else all of them, without the repository's steps when
// packages are named, and without ESLint with --no-eslint.
const selectedSteps = Object.keys(steps)
  .filter((name) => (rest.length > 0 ? rest.includes(name) : !repositorySteps.includes(name) || selected.length === 0))
  .filter((name) => name !== 'eslint' || !skipEslint);

for (const name of rest) {
  if (!(name in steps)) {
    fail(`Unknown package or lint step "${name}". Steps: ${Object.keys(steps).join(', ')}.`);
  }
}

// The examples run on the built runtime and the components their distributions list, the
// distributions are loaded, and their commands export the skills, so they need every package
// built, whichever packages are named.
if (selectedSteps.some((name) => builtSteps.includes(name))) {
  build([]);
} else if (selectedSteps.includes('eslint')) {
  build(selected);
}
for (const name of selectedSteps) {
  steps[name]();
}
