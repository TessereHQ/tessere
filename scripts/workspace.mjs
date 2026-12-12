/**
 * Provides shared package discovery, argument parsing, process execution, build, and clean helpers
 * for the executable scripts in this directory.
 *
 * Usage:
 *   import { build, changesets, clean, packages, parseArgs, publishable, run, runNpm, spawn } from './workspace.mjs';
 *
 * This is an imported helper module, not a command-line entry point, and accepts no CLI arguments
 * itself. It discovers packages from the root `tsconfig.json` references, and `publishable` holds
 * those that aren't private, which are the ones packed and published. `parseArgs` recognizes a
 * package by npm name (`@tessere/core`), folder name (`core`), or repository-relative path
 * (`packages/system/core`) and returns all unrecognized arguments for the caller to interpret.
 *
 * `run` executes a dependency's Node entry point and exits if it fails, `spawn` does the same but
 * returns its exit status, `runNpm` reuses the npm binary that invoked the root script, `build` runs
 * `tsc -b`, reports which packages it rebuilds, removes stale test output, adds `.js` extensions
 * to relative imports in `dist/`, and makes each package's bins executable, and `clean` removes
 * `dist/` and incremental build state.
 * `changesets` lists the pending changesets of `.changeset/`.
 * Child tools always run from the repository root so root configuration and ignore files apply.
 */
import { spawnSync } from 'node:child_process';
import { Console } from 'node:console';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import ts from 'typescript';

export const root = resolve(import.meta.dirname, '..');

// Progress messages go to stderr, like other command-line tools, so callers can parse stdout (e.g.
// `npm run pack -- --json`). The global console's info() is an alias of log() and writes to stdout.
const progress = new Console({ stdout: process.stderr });

// Every package, in the order of the `references` in the root tsconfig.json, whether it is
// private, as packages/qa is: built and tested like the others, but never packed or published, and
// the files of its bins, as paths from the package.
export const packages = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')).references.map(({ path }) => {
  const metadata = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'));
  const bins = typeof metadata.bin === 'string' ? [metadata.bin] : Object.values(metadata.bin ?? {});
  return { path, name: metadata.name, private: metadata.private === true, bins };
});

// The packages that are packed and published to npm.
export const publishable = packages.filter((pkg) => !pkg.private);

// The pending changesets: the Markdown files of `.changeset/`, as paths from the root, without the
// ones that Changesets leaves out too, its README and the instructions of agents.
export function changesets() {
  const folder = join(root, '.changeset');
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder)
    .filter(
      (file) =>
        file.endsWith('.md') &&
        !file.startsWith('.') &&
        !/^readme\.md$/i.test(file) &&
        !['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'].includes(file),
    )
    .map((file) => `.changeset/${file}`);
}

function findPackage(arg) {
  const path = arg.replace(/\/+$/, '');
  return packages.find((pkg) => pkg.name === arg || basename(pkg.path) === path || pkg.path === path);
}

// Splits the script's arguments into the packages they name and everything else, in order.
export function parseArgs(args = process.argv.slice(2)) {
  const selected = [];
  const rest = [];
  for (const arg of args) {
    const pkg = findPackage(arg);
    if (pkg) {
      selected.push(pkg);
    } else {
      rest.push(arg);
    }
  }
  return { selected, rest };
}

export function fail(message) {
  console.error(message);
  console.error(`Packages: ${packages.map((pkg) => basename(pkg.path)).join(', ')}.`);
  process.exit(1);
}

// Runs a tool's Node entry point (a path inside node_modules) and returns its exit status.
export function spawn(entry, args, nodeArgs = []) {
  const { status } = spawnSync(process.execPath, [...nodeArgs, resolve(root, 'node_modules', entry), ...args], {
    cwd: root,
    stdio: 'inherit',
  });
  return status ?? 1;
}

// Runs a tool's Node entry point (a path inside node_modules) and exits if it fails.
export function run(entry, args, nodeArgs = []) {
  const status = spawn(entry, args, nodeArgs);
  if (status !== 0) {
    process.exit(status);
  }
}

// Runs the npm version that invoked the root script, without relying on PATH.
export function runNpm(args) {
  if (!process.env.npm_execpath) {
    fail('Run this command through an npm script.');
  }
  const { status } = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: root,
    stdio: 'inherit',
  });
  if (status !== 0) {
    process.exit(status ?? 1);
  }
}

// Asks `tsc -b --dry` which of the packages in a build it would recompile. Returns the packages in
// build order, or nothing if tsc's report can't be read.
function planBuild(targets) {
  const { stdout } = spawnSync(
    process.execPath,
    [resolve(root, 'node_modules/typescript/bin/tsc'), '-b', ...targets, '--dry'],
    { cwd: root, encoding: 'utf8' },
  );
  const plan = [];
  for (const [line, project] of stdout.matchAll(/^.*project '(.+)'.*$/gim)) {
    const pkg = packages.find((pkg) => resolve(root, pkg.path, 'tsconfig.json') === project);
    if (pkg) {
      plan.push({ ...pkg, stale: line.includes('would build') });
    }
  }
  return plan;
}

// Builds the given packages and the packages they depend on, or every package. Prints which
// packages are rebuilt and which are already up to date, unless tsc options were passed, in which
// case tsc's own output is shown.
export function build(selected, tscArgs = []) {
  const targets = selected.map((pkg) => pkg.path);
  if (tscArgs.length) {
    run('typescript/bin/tsc', ['-b', ...targets, ...tscArgs]);
    prepareOutput();
    return;
  }

  const plan = planBuild(targets);
  const names = (list) => list.map((pkg) => basename(pkg.path)).join(', ');
  const stale = plan.filter((pkg) => pkg.stale);
  const current = plan.filter((pkg) => !pkg.stale);
  if (!plan.length) {
    progress.info('Building packages...');
  } else if (!stale.length) {
    progress.info(`All ${plan.length} packages are up to date.`);
  } else {
    progress.info(`Building ${stale.length} of ${plan.length} packages: ${names(stale)}`);
    if (current.length) {
      progress.info(`Up to date: ${names(current)}`);
    }
  }

  // Still run tsc when everything is up to date: it refreshes output timestamps, quickly.
  const start = performance.now();
  const result = spawnSync(process.execPath, [resolve(root, 'node_modules/typescript/bin/tsc'), '-b', ...targets], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('Build failed.');
    process.exit(result.status ?? 1);
  }
  prepareOutput();
  if (stale.length || !plan.length) {
    progress.info(`Built in ${((performance.now() - start) / 1000).toFixed(1)}s.`);
  }
}

// Remove test artifacts left by older builds. Sources write relative imports without an extension
// (`moduleResolution: bundler`), so also point each import in `dist/` at the emitted `x.js` or
// `x/index.js` for Node and consumers using `nodenext`. And make each package's bins executable, as
// npm does when it installs a package: the workspace's links in `node_modules/.bin`, which npm
// makes when it installs the workspace, point at files that each build writes anew without that
// bit, and `npx tessere-cli` in the repository runs them. These operations are safe to repeat.
function prepareOutput() {
  for (const { path, bins } of packages) {
    const dist = join(root, path, 'dist');
    if (!existsSync(dist)) {
      continue;
    }
    for (const bin of bins) {
      const file = join(root, path, bin);
      if (existsSync(file)) {
        chmodSync(file, statSync(file).mode | 0o111);
      }
    }
    for (const entry of readdirSync(dist, { recursive: true })) {
      const file = join(dist, entry);
      if (/\.test\.(?:js|js\.map|d\.ts|d\.ts\.map)$/.test(entry)) {
        rmSync(file);
        continue;
      }
      const ext = file.endsWith('.d.ts') ? '.d.ts' : extname(file);
      if (ext !== '.js' && ext !== '.d.ts') {
        continue;
      }

      const text = readFileSync(file, 'utf8');
      let output = '';
      let last = 0;
      for (const { fileName, pos } of ts.preProcessFile(text, true, true).importedFiles) {
        if (!/^\.\.?(\/|$)/.test(fileName)) {
          continue;
        }
        // `pos` is at the opening quote, so find the specifier itself from there.
        const start = text.indexOf(fileName, pos);
        const target = resolve(dirname(file), fileName);
        let specifier;
        if (existsSync(`${target}${ext}`)) {
          specifier = `${fileName}.js`;
        } else if (existsSync(join(target, `index${ext}`))) {
          specifier = `${fileName.replace(/\/$/, '')}/index.js`;
        } else {
          continue;
        }
        output += text.slice(last, start) + specifier;
        last = start + fileName.length;
      }
      if (last) {
        writeFileSync(file, output + text.slice(last));
      }
    }
  }
}

// Delete output as well as incremental state, including files whose sources were removed.
export function clean(selected) {
  for (const { path } of selected.length ? selected : packages) {
    for (const output of ['dist', 'tsconfig.tsbuildinfo']) {
      rmSync(join(root, path, output), { recursive: true, force: true });
    }
  }
}
