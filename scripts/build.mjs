// Builds every package, or the named packages and the packages they depend on, with `tsc -b`.
// Other arguments are passed to tsc, e.g. `npm run build -- --verbose`. This is also the type
// check: the build fails on any type error, and build mode can't skip output (`--noEmit` fails
// with TS6310 for projects that reference others).
import { build, parseArgs } from './workspace.mjs';

const { selected, rest } = parseArgs();
build(selected, rest);
