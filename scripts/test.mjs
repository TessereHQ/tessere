/**
 * Builds packages, then runs their TypeScript tests with Jest.
 *
 * Usage:
 *   npm test [<package> ...] [-- <jest-option> ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no
 * selectors, Jest searches every package. Remaining arguments are passed to Jest.
 *
 * Examples:
 *   npm test
 *   npm test core workflow
 *   npm test core -- --watch
 *
 * Building first refreshes declarations imported across packages. Tests are type-checked without
 * emitting files before Jest runs, since Jest's transform only strips types.
 */
import { resolve, sep } from 'node:path';
import ts from 'typescript';
import { build, parseArgs, root, run } from './workspace.mjs';

const { selected, rest } = parseArgs();
const roots = selected.flatMap((pkg) => ['--roots', resolve(root, pkg.path)]);

build(selected);
const formatHost = {
  getCurrentDirectory: () => root,
  getCanonicalFileName: (file) => file,
  getNewLine: () => ts.sys.newLine,
};
const config = ts.getParsedCommandLineOfConfigFile(
  resolve(root, 'tsconfig.tests.json'),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      console.error(ts.formatDiagnosticsWithColorAndContext([diagnostic], formatHost));
      process.exit(1);
    },
  },
);
const testRoots = selected.map((pkg) => resolve(root, pkg.path, 'src') + sep);
const files = selected.length
  ? config.fileNames.filter((file) => testRoots.some((dir) => file.startsWith(dir)))
  : config.fileNames;
const program = ts.createProgram(files, config.options);
const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, formatHost));
  process.exit(1);
}
// Jest needs VM modules to load ES modules. They are still experimental, so
// Node warns on every run; the warning is hidden, which hides other
// experimental-feature warnings too, since Node cannot single this one out.
run('jest/bin/jest.js', [...roots, ...rest], ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning']);
