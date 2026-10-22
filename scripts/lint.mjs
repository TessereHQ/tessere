// Builds, then lints every package (and the root files), or only the named packages.
// Name steps (eslint, prettier, circular) to run only those, e.g. `npm run lint core eslint`.
// ESLint needs a build first: type-aware rules read other packages' types from their dist/.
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
