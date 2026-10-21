// Removes build output for every project built by `tsc -b`. Unlike `tsc -b --clean`,
// this also removes stale output left behind by deleted or renamed source files.
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const { references } = JSON.parse(readFileSync('tsconfig.json', 'utf8'));

for (const { path } of references) {
  for (const output of ['dist', 'tsconfig.tsbuildinfo']) {
    rmSync(join(path, output), { recursive: true, force: true });
  }
}
