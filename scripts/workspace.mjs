/**
 * Provides shared package discovery, argument parsing, process execution, build, and clean helpers
 * for the executable scripts in this directory.
 *
 * Usage:
 *   import { build, clean, packages, parseArgs, run, runNpm } from './workspace.mjs';
 *
 * This is an imported helper module, not a command-line entry point, and accepts no CLI arguments
 * itself. It discovers packages from the root `tsconfig.json` references. `parseArgs` recognizes a
 * package by npm name (`@tessere/core`), folder name (`core`), or repository-relative path
 * (`packages/components/core`) and returns all unrecognized arguments for the caller to interpret.
 *
 * `run` executes a dependency's Node entry point, `runNpm` reuses the npm binary that invoked the
 * root script, `build` runs `tsc -b`, and `clean` removes `dist/` and incremental build state.
 * Child tools always run from the repository root so root configuration and ignore files apply.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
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

// Runs the npm version that invoked the root script, without relying on PATH.
export function runNpm(args) {
  if (!process.env.npm_execpath) {
    fail('Run this command through an npm script.');
  }
  const { status } = spawnSync(
    process.execPath,
    [process.env.npm_execpath, ...args],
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

// Delete output as well as incremental state, including files whose sources were removed.
export function clean(selected) {
  for (const { path } of selected.length ? selected : packages) {
    for (const output of ['dist', 'tsconfig.tsbuildinfo']) {
      rmSync(join(root, path, output), { recursive: true, force: true });
    }
  }
}
