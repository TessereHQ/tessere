// Builds every package, or the named packages and the packages they depend on, with `tsc -b`.
// Other arguments are passed to tsc, e.g. `--noEmit` for the `typecheck` script.
import { build, parseArgs } from './workspace.mjs';

const { selected, rest } = parseArgs();
build(selected, rest);
