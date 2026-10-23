/**
 * Runs repository lint checks for all packages or selected packages.
 *
 * Usage:
 *   npm run lint [<package> ...] [eslint|prettier|circular ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no package
 * selectors, checks cover the whole repository. With no step names, all three steps run:
 * `eslint` performs type-aware linting, `prettier` checks formatting, and `circular` uses madge to
 * detect runtime import cycles. Unknown arguments fail the command.
 *
 * Examples:
 *   npm run lint
 *   npm run lint core
 *   npm run lint workflow framework eslint prettier
 *
 * The script builds before ESLint because type-aware rules need current declarations from package
 * dependencies. Selecting only `prettier` or `circular` skips the build.
 */
import { build, fail, parseArgs, run } from './workspace.mjs';

const { selected, rest } = parseArgs();
const paths = selected.map((pkg) => pkg.path);

const steps = {
  eslint: () => run('eslint/bin/eslint.js', paths.length ? paths : ['.']),
  prettier: () =>
    run('prettier/bin/prettier.cjs', [
      '--check',
      ...(paths.length ? paths : ['.']),
    ]),
  circular: () =>
    run('madge/bin/cli.js', [
      '--circular',
      '--extensions',
      'ts',
      '--exclude',
      '(^|/)dist/',
      ...(paths.length ? paths : ['packages']),
    ]),
};

for (const name of rest) {
  if (!(name in steps)) {
    fail(
      `Unknown package or lint step "${name}". Steps: ${Object.keys(steps).join(', ')}.`,
    );
  }
}

if (rest.length === 0 || rest.includes('eslint')) build(selected);
for (const [name, step] of Object.entries(steps)) {
  if (rest.length === 0 || rest.includes(name)) step();
}
