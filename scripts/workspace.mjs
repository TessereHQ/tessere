// Shared by the scripts in this folder. Each script acts on the whole repository, or on the
// packages named in its arguments (`npm run lint core framework`). A package can be named by its
// npm name (@tessere/core), its folder name (core), or its path (packages/components/core).
// Tools always run from the root, so the root configuration and ignore files apply.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '..');

// Every package, in the order of the `references` in the root tsconfig.json.
export const packages = JSON.parse(
  readFileSync(join(root, 'tsconfig.json'), 'utf8'),
).references.map(({ path }) => ({
  path,
  name: JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')).name,
}));

function findPackage(arg) {
  const path = arg.replace(/\/+$/, '');
  return packages.find(
    (pkg) =>
      pkg.name === arg || basename(pkg.path) === path || pkg.path === path,
  );
}

// Splits the script's arguments into the packages they name and everything else, in order.
export function parseArgs(args = process.argv.slice(2)) {
  const selected = [];
  const rest = [];
  for (const arg of args) {
    const pkg = findPackage(arg);
    if (pkg) selected.push(pkg);
    else rest.push(arg);
  }
  return { selected, rest };
}

export function fail(message) {
  console.error(message);
  console.error(
    `Packages: ${packages.map((pkg) => basename(pkg.path)).join(', ')}.`,
  );
  process.exit(1);
}

// Runs a tool's Node entry point (a path inside node_modules) and exits if it fails.
export function run(entry, args, nodeArgs = []) {
  const { status } = spawnSync(
    process.execPath,
    [...nodeArgs, resolve(root, 'node_modules', entry), ...args],
    { cwd: root, stdio: 'inherit' },
  );
  if (status !== 0) process.exit(status ?? 1);
}

// Builds the given packages and the packages they depend on, or every package.
export function build(selected, tscArgs = []) {
  run('typescript/bin/tsc', [
    '-b',
    ...selected.map((pkg) => pkg.path),
    ...tscArgs,
  ]);
}
