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
 * `tessere export components --json` prints it, made outside the repository so that no .env is
 * read, and the licences of the third-party packages the bundles hold, as `ThirdPartyNotices.txt`: each
 * package's licence and notice files, which their licences ask copies of them to carry. A bundled
 * package without such a file fails the build, to be looked at.
 * Then it packages the folder with @vscode/vsce, without node_modules, which the bundles make
 * unnecessary, as packages/vscode/tessere-<version>.vsix, or the file that --out names.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  minify: true,
  keepNames: true,
  logLevel: 'warning',
  // The files each bundle holds, whose packages' licences go with it.
  metafile: true,
  absWorkingDir: root,
};
const client = await bundle({
  ...common,
  entryPoints: [join(extension, 'src/extension.ts')],
  outfile: join(out, 'extension.js'),
  format: 'cjs',
  external: ['vscode'],
  define: {
    'process.env.TESSERE_DSL_VERSION': JSON.stringify(read(join(root, 'packages/system/dsl/package.json')).version),
  },
});
const server = await bundle({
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
const exported = spawnSync(
  process.execPath,
  [join(root, 'packages/tessere/dist/bin.js'), 'export', 'components', '--json'],
  {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, LOG_LEVEL: 'fatal' },
    maxBuffer: 64 * 1024 * 1024,
  },
);
rmSync(cwd, { recursive: true, force: true });
if (exported.status !== 0) {
  fail(`The Standard Distribution can't export: ${exported.stderr}`);
}
writeFileSync(join(out, 'standard.json'), exported.stdout);
writeFileSync(join(out, 'ThirdPartyNotices.txt'), thirdPartyNotices([client.metafile, server.metafile]));

const packaged = spawnSync(
  process.execPath,
  [join(root, 'node_modules/@vscode/vsce/vsce'), 'package', '--no-dependencies', '--out', vsix],
  { cwd: extension, stdio: 'inherit' },
);
if (packaged.status !== 0) {
  process.exit(packaged.status ?? 1);
}

// The licences of the third-party packages that the bundles hold: for each package, once for each
// version, its licence and notice files, in the order of the packages' names. The workspace's own
// packages, which esbuild finds through their real paths, are Tessere's, under its LICENSE.
function thirdPartyNotices(metafiles) {
  const found = new Map();
  for (const input of metafiles.flatMap((metafile) => Object.keys(metafile.inputs))) {
    const dir = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1];
    if (dir === undefined) {
      continue;
    }
    const { name, version, license } = read(join(root, dir, 'package.json'));
    found.set(`${name}@${version}`, { name, version, license, dir: join(root, dir) });
  }
  const line = '-'.repeat(72);
  const sections = [...found.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }))
    .map(({ name, version, license, dir }) => {
      const files = readdirSync(dir)
        .filter((file) => /^(licen[cs]e|copying|notice)/i.test(file))
        .sort();
      if (files.length === 0) {
        fail(`${name}@${version}, which the extension bundles, has no licence file to carry in its .vsix.`);
      }
      const texts = files.map((file) => readFileSync(join(dir, file), 'utf8').trim());
      const licence = typeof license === 'string' ? ` (${license})` : '';
      return [line, `${name} ${version}${licence}`, line, '', ...texts.flatMap((text) => [text, ''])].join('\n');
    });
  return [
    "The Tessere extension for VS Code bundles the third-party packages below. Each one's licence follows its name.",
    'The extension itself is under the Apache License 2.0.',
    '',
    ...sections,
  ].join('\n');
}
