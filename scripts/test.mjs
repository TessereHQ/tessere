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
 * Building first type-checks the tests and refreshes declarations imported across packages; Jest's
 * transform only strips types. Jest runs with Node's VM modules enabled for ES module support.
 */
import { resolve } from 'node:path';
import { build, parseArgs, root, run } from './workspace.mjs';

const { selected, rest } = parseArgs();
const roots = selected.flatMap((pkg) => ['--roots', resolve(root, pkg.path)]);

build(selected);
// Jest needs VM modules to load ES modules. They are still experimental, so
// Node warns on every run; the warning is hidden, which hides other
// experimental-feature warnings too, since Node cannot single this one out.
run('jest/bin/jest.js', [...roots, ...rest], ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning']);
