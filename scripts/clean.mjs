/**
 * Removes generated build output from all packages or selected packages.
 *
 * Usage:
 *   npm run clean [<package> ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no
 * selectors, every package is cleaned. No other arguments are accepted.
 *
 * Examples:
 *   npm run clean
 *   npm run clean core framework
 *
 * The script deletes each selected package's `dist/` directory and `tsconfig.tsbuildinfo` file.
 * Removing the directory, rather than using `tsc -b --clean`, also removes output left behind by
 * deleted or renamed source files.
 */
import { clean, fail, parseArgs } from './workspace.mjs';

const { selected, rest } = parseArgs();
if (rest.length) {
  fail(`Unknown package "${rest[0]}".`);
}

clean(selected);
