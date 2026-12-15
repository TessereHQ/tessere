/**
 * Verifies the contents and consumer behavior of every publishable package tarball.
 *
 * Usage:
 *   npm run test:packages
 *
 * This command accepts no arguments, and checks every package that isn't private, which is every
 * package but packages/qa. It checks that builds remove stale test output, plants another stale
 * file in every `dist/`, and verifies that clean packaging removes those files. It also checks
 * required files, including each component's manifest, the chapter that a package gives the agent
 * skill and the skill's base in packages/distro, and entry points, rejects the scripts that a
 * chapter's code is taken from, test files, source maps, TypeScript sources and other unexpected
 * files, installs the tarballs into a temporary consumer (which needs network access for their npm
 * dependencies), imports every package at runtime, and type-checks the same imports.
 *
 * Temporary tarballs, the consumer project, and captured command output are created under `.tmp/`
 * and removed in a `finally` block. Run through npm so the script can reuse the invoking npm binary
 * and project-local cache.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { publishable as packages, root } from './workspace.mjs';

function execute(args, cwd = root) {
  // Capture to a project-local file; some sandboxes restrict child-process pipes.
  const output = join(temporary, 'command-output.txt');
  const descriptor = openSync(output, 'w');
  let result;
  try {
    result = spawnSync(process.execPath, args, {
      cwd,
      stdio: ['inherit', descriptor, 'inherit'],
    });
  } finally {
    closeSync(descriptor);
  }
  assert.ifError(result.error);
  const stdout = readFileSync(output, 'utf8');
  assert.equal(result.status, 0, `${args.join(' ')} failed:\n${stdout}`);
  return stdout;
}

function npm(args, cwd = root) {
  assert(process.env.npm_execpath, 'Run this check with npm run test:packages.');
  return execute([process.env.npm_execpath, ...args], cwd);
}

mkdirSync(join(root, '.tmp'), { recursive: true });
const temporary = mkdtempSync(join(root, '.tmp', 'package-check-'));
const staleName = `${basename(temporary)}.js`;
const staleTests = [`${basename(temporary)}.test.js`, `${basename(temporary)}.test.d.ts.map`];

try {
  for (const pkg of packages) {
    mkdirSync(join(root, pkg.path, 'dist'), { recursive: true });
    writeFileSync(join(root, pkg.path, 'dist', staleName), 'export {};\n');
    for (const file of staleTests) {
      writeFileSync(join(root, pkg.path, 'dist', file), '');
    }
  }
  execute([join(root, 'scripts/build.mjs')]);
  for (const pkg of packages) {
    const files = readdirSync(join(root, pkg.path, 'dist'), { recursive: true });
    for (const path of files) {
      assert(!/\.test\./.test(path), `${pkg.name} built a test file: ${path}`);
    }
    assert(files.includes(staleName), `${pkg.name} removed unrelated output during build`);
  }

  const manifests = JSON.parse(
    execute([join(root, 'scripts/package.mjs'), 'pack', '--json', '--pack-destination', temporary]),
  );
  assert.equal(manifests.length, packages.length);

  for (const pkg of packages) {
    const manifest = manifests.find(({ name }) => name === pkg.name);
    assert(manifest, `Missing tarball for ${pkg.name}`);
    const files = new Set(manifest.files.map(({ path }) => path));
    const metadata = JSON.parse(readFileSync(join(root, pkg.path, 'package.json')));
    const requiredFiles = ['package.json', 'README.md', 'LICENSE', 'NOTICE'];
    if (metadata.tessere?.manifest) {
      requiredFiles.push(metadata.tessere.manifest.replace(/^\.\//, ''));
    }
    // The text that the package gives the agent skill, which `tessere export skills` reads from it.
    const skill =
      pkg.name === '@tessere/distro' ? 'skill/base.markdown' : metadata.tessere?.skill?.replace(/^\.\//, '');
    if (skill) {
      requiredFiles.push(skill);
    }
    for (const required of requiredFiles) {
      assert(files.has(required), `${pkg.name} is missing ${required}`);
    }
    for (const entry of [metadata.main, metadata.types]) {
      assert(files.has(entry.replace(/^\.\//, '')), `${pkg.name} is missing ${entry}`);
    }
    assert(!files.has(`dist/${staleName}`), `${pkg.name} packed stale output`);
    for (const path of files) {
      assert(!/\.test\./.test(path), `${pkg.name} packed a test file: ${path}`);
      // Only the JavaScript and its type declarations: no TypeScript sources, and no source maps,
      // which would point to them.
      assert(!/\.map$/.test(path), `${pkg.name} packed a source map: ${path}`);
      // Nothing else of `skill/`: its scripts are there for the repository's checks.
      assert(
        path === skill ||
          /^(dist\/|package\.json$|README\.md$|LICENSE$|NOTICE$|manifest\.yaml$|services\.yaml$)/.test(path),
        `${pkg.name} packed an unexpected file: ${path}`,
      );
    }
  }

  const consumer = join(temporary, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  npm(
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      ...manifests.map(({ filename }) => resolve(temporary, filename)),
    ],
    consumer,
  );

  // Confirm these are installed archives, not the repository's workspace symlinks.
  for (const pkg of packages) {
    assert(!lstatSync(join(consumer, 'node_modules', pkg.name)).isSymbolicLink());
  }
  const imports = packages
    .map(({ name }, index) => `import * as pkg${index} from '${name}';\nvoid pkg${index};`)
    .join('\n');
  writeFileSync(join(consumer, 'smoke.js'), imports);
  writeFileSync(join(consumer, 'smoke.ts'), imports);
  writeFileSync(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        target: 'es2023',
        strict: true,
        noEmit: true,
        types: [],
      },
      files: ['smoke.ts'],
    }),
  );
  execute([join(consumer, 'smoke.js')], consumer);
  execute([join(root, 'node_modules/typescript/bin/tsc'), '-p', join(consumer, 'tsconfig.json')]);
  console.log(`Validated contents, runtime imports, and types for ${packages.length} tarballs.`);
} finally {
  for (const pkg of packages) {
    rmSync(join(root, pkg.path, 'dist', staleName), { force: true });
    for (const file of staleTests) {
      rmSync(join(root, pkg.path, 'dist', file), { force: true });
    }
  }
  rmSync(temporary, { recursive: true, force: true });
}
