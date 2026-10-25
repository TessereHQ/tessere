/**
 * Builds and type-checks packages with TypeScript project references.
 *
 * Usage:
 *   npm run build [<package> ...] [-- <tsc-option> ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no
 * selectors, every package is built. Selecting a package also builds its dependencies. Arguments
 * that are not package selectors are passed to `tsc -b`. Without them, the build prints which
 * packages it rebuilds and which are already up to date; with them, it shows tsc's own output.
 *
 * Examples:
 *   npm run build
 *   npm run build framework
 *   npm run build -- --verbose
 *
 * This is the repository's type check and writes build output to each package's `dist/`. Build
 * mode cannot use `--noEmit` because the packages use TypeScript project references.
 */
import { build, parseArgs } from './workspace.mjs';

const { selected, rest } = parseArgs();
build(selected, rest);
