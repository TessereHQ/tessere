// Points Git at the tracked hooks in .githooks/. Runs from `npm install` via the `prepare` script.
// Failing here must not break installation, e.g. outside a Git checkout or where .git is read-only.
import { execFileSync } from 'node:child_process';

try {
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {
    stdio: 'ignore',
  });
} catch {
  console.warn(
    'Could not enable Git hooks; run `git config core.hooksPath .githooks` manually.',
  );
}
