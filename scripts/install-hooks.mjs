/**
 * Configures Git to use the repository's tracked hooks in `.githooks/`.
 *
 * Usage:
 *   npm install                         # runs automatically through the root `prepare` script
 *   node scripts/install-hooks.mjs      # runs manually; accepts no arguments
 *
 * The script sets the local Git configuration `core.hooksPath` to `.githooks`. If Git is not
 * available, the directory is not a checkout, or `.git` is read-only, it prints a warning and
 * exits successfully so dependency installation can continue.
 */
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
