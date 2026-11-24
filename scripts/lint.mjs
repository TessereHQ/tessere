/**
 * Runs repository lint checks for all packages or selected packages.
 *
 * Usage:
 *   npm run lint [<package> ...] [eslint|prettier|circular|examples ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no package
 * selectors, checks cover the whole repository. With no step names, every step runs: `eslint`
 * performs type-aware linting, `prettier` checks formatting, `circular` uses madge to detect
 * runtime import cycles, and `examples` validates the scripts of `examples/` and `docs/` against
 * their distributions (see `check-examples.mjs`). `examples` checks no package, so package
 * selectors skip it unless it is named. Unknown arguments fail the command.
 *
 * Examples:
 *   npm run lint
 *   npm run lint core
 *   npm run lint workflow framework eslint prettier
 *   npm run lint examples
 *
 * The script builds before ESLint and the examples check, because type-aware rules need current
 * declarations from package dependencies, and the check runs the built runtime. Selecting only
 * `prettier` or `circular` skips the build.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { build, fail, parseArgs, root, run } from './workspace.mjs';

const { selected, rest } = parseArgs();
const paths = selected.map((pkg) => pkg.path);

const steps = {
  eslint: () => run('eslint/bin/eslint.js', paths.length ? paths : ['.']),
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
  // In a process of its own, as the other steps are, so that nothing the runtime leaves open can
  // keep lint running.
  examples: () => {
    const { status } = spawnSync(process.execPath, [join(root, 'scripts/check-examples.mjs')], {
      cwd: root,
      stdio: 'inherit',
    });
    if (status !== 0) {
      process.exit(status ?? 1);
    }
  },
};

// The steps that run: those named, or else all of them, without `examples` when packages are named.
const selectedSteps = Object.keys(steps).filter((name) =>
  rest.length > 0 ? rest.includes(name) : name !== 'examples' || selected.length === 0,
);

for (const name of rest) {
  if (!(name in steps)) {
    fail(`Unknown package or lint step "${name}". Steps: ${Object.keys(steps).join(', ')}.`);
  }
}

// The examples run on the built runtime and the components their distributions list, so they need
// every package built, whichever packages are named.
if (selectedSteps.includes('examples')) {
  build([]);
} else if (selectedSteps.includes('eslint')) {
  build(selected);
}
for (const name of selectedSteps) {
  steps[name]();
}
