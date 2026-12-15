# @tessere/dsl

## 0.4.0

### Minor Changes

- [#377](https://github.com/TessereHQ/tessere/pull/377) [`fd6c006`](https://github.com/TessereHQ/tessere/commit/fd6c0066a98c42d03b916144a6311fb71101d5d0) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` shows what a connector's `options` take and what its step stores, such as with `--type HttpConnector`, and the event a test gives a listener, or a command of an app, and its reply.

- [#377](https://github.com/TessereHQ/tessere/pull/377) [`fd6c006`](https://github.com/TessereHQ/tessere/commit/fd6c0066a98c42d03b916144a6311fb71101d5d0) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` shows a type nested in another by its path, such as `--type HttpListener.Handler`, and says which other types have the name it is given.

### Patch Changes

- [#470](https://github.com/TessereHQ/tessere/pull/470) [`06419cc`](https://github.com/TessereHQ/tessere/commit/06419cc030e78a96ff42a2c3d2bbf0b0467657bf) Thanks [@northern](https://github.com/northern)! - The errors of `readExport` for what isn't a distribution's export name the command that prints one, `tessere export components --json`.

- [#348](https://github.com/TessereHQ/tessere/pull/348) [`80e6dcd`](https://github.com/TessereHQ/tessere/commit/80e6dcd48ad26d96ff052d70704ced2ac5d07302) Thanks [@northern](https://github.com/northern)! - A script whose root block isn't the distribution's root type, such as a `Service` given to `tessere-cli`, now reports only that, and not every error that follows from it.

## 0.3.2

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.3.1

### Patch Changes

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - A hover's table keeps a description's `\|` in its cell, where it split the cell in two.

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - The language service finds the id at a position, and completes a value, at once on a very long line, which could take seconds before.

## 0.3.0

### Minor Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - `readExport` reads the helpers that an engine's expressions find on `util`, as `util` on each engine of the export, and a workflow's expression that can reach a helper that varies is refused with a message that no longer assumes it is `util.uuid()`.

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - The package's homepage and repository links lead to its new folder in the repository, `packages/system`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
