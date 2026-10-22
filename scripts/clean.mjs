// Removes build output for every package, or only the named packages. Unlike `tsc -b --clean`,
// this also removes stale output left behind by deleted or renamed source files.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fail, packages, parseArgs, root } from './workspace.mjs';

const { selected, rest } = parseArgs();
if (rest.length) fail(`Unknown package "${rest[0]}".`);

for (const { path } of selected.length ? selected : packages) {
  for (const output of ['dist', 'tsconfig.tsbuildinfo']) {
    rmSync(join(root, path, output), { recursive: true, force: true });
  }
}
