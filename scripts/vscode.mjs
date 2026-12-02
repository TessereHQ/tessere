/**
 * Builds the VS Code extension, packages/vscode, into a .vsix.
 *
 * Usage:
 *   npm run vsix [-- --out <file>]
 *
 * It builds the extension, the packages it bundles, and the Standard Distribution, whose export
 * the extension carries. It bundles the extension's client, which VS Code's extension host loads,
 * into one CommonJS file, and its language server, a process of its own, into one ES module,
 * both in packages/vscode/out/, with the version of the DSL the server checks scripts with
 * written into the client. Beside them it writes the Standard Distribution's export, as
 * `tessere components --json` prints it, made outside the repository so that no .env is read.
 * Then it packages the folder with @vscode/vsce, without node_modules, which the bundles make
 * unnecessary, as packages/vscode/tessere-<version>.vsix, or the file that --out names.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build as bundle } from 'esbuild';
import { build, fail, packages, root } from './workspace.mjs';

const extension = join(root, 'packages/vscode');
const out = join(extension, 'out');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const { version } = read(join(extension, 'package.json'));
const vsix = outIndex === -1 ? join(extension, `tessere-${version}.vsix`) : resolve(args[outIndex + 1] ?? '');
if (outIndex !== -1 && args[outIndex + 1] === undefined) {
  fail('--out needs the file to write the .vsix to.');
}

build(packages.filter((pkg) => pkg.path === 'packages/vscode' || pkg.path === 'packages/tessere'));

rmSync(out, { recursive: true, force: true });
const common = { bundle: true, platform: 'node', target: 'node20', minify: true, keepNames: true, logLevel: 'warning' };
await bundle({
  ...common,
  entryPoints: [join(extension, 'src/extension.ts')],
  outfile: join(out, 'extension.js'),
  format: 'cjs',
  external: ['vscode'],
  define: {
    'process.env.TESSERE_DSL_VERSION': JSON.stringify(read(join(root, 'packages/components/dsl/package.json')).version),
  },
});
await bundle({
  ...common,
  entryPoints: [join(extension, 'src/serve.ts')],
  outfile: join(out, 'server.mjs'),
  format: 'esm',
  // Babel reads it only to load a configuration file written in TypeScript,
  // which the JavaScript engine never does.
  external: ['@babel/preset-typescript/package.json'],
  // The CommonJS packages it bundles, such as vscode-languageserver, require Node.js's own modules.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

const cwd = mkdtempSync(join(tmpdir(), 'tessere-vsix-'));
const exported = spawnSync(process.execPath, [join(root, 'packages/tessere/dist/bin.js'), 'components', '--json'], {
  cwd,
  encoding: 'utf8',
  env: { ...process.env, LOG_LEVEL: 'fatal' },
  maxBuffer: 64 * 1024 * 1024,
});
rmSync(cwd, { recursive: true, force: true });
if (exported.status !== 0) {
  fail(`The Standard Distribution can't export: ${exported.stderr}`);
}
writeFileSync(join(out, 'standard.json'), exported.stdout);

const packaged = spawnSync(
  process.execPath,
  [join(root, 'node_modules/@vscode/vsce/vsce'), 'package', '--no-dependencies', '--out', vsix],
  { cwd: extension, stdio: 'inherit' },
);
if (packaged.status !== 0) {
  process.exit(packaged.status ?? 1);
}
