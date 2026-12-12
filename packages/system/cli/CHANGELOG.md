# @tessere/cli

## 0.3.0

### Minor Changes

- [#343](https://github.com/TessereHQ/tessere/pull/343) [`119ec12`](https://github.com/TessereHQ/tessere/commit/119ec12894b3a990585951b9a47f9052dfecd2bc) Thanks [@northern](https://github.com/northern)! - `runProgram` runs a CLI definition for a command line, answering `--help`, `--version` and a line it can't read itself, and gives the exit code; `standardOptions` gives the `--quiet`, `--nocolor`, `--version` and `--help` that every program built on the CLI has.

## 0.2.1

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - The package's homepage and repository links lead to its new folder in the repository, `packages/system`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
