// Builds, then runs Jest for every package, or only the named packages. Other arguments are
// passed to Jest, e.g. `npm test core -- --watch`. The build also type-checks the tests, which
// Jest itself does not, and gives packages each other's latest dist/ output.
import { resolve } from 'node:path';
import { build, parseArgs, root, run } from './workspace.mjs';

const { selected, rest } = parseArgs();
const roots = selected.flatMap((pkg) => ['--roots', resolve(root, pkg.path)]);

build(selected);
// Jest needs VM modules to load ES modules.
run('jest/bin/jest.js', [...roots, ...rest], ['--experimental-vm-modules']);
