# @tessere/schema

## 0.4.0

### Minor Changes

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - `readsSensitive(schema, path)` tells whether what an expression reads at a path of a value may be, be inside or hold a value that the schema marks `sensitive`, so that a component can mask a value it records that reads one.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A workflow's signature says whether any of its schemas, or a workflow or an agent that one of its steps calls, at any depth, marks a value `sensitive`, as `holdsSensitive`, and `@tessere/schema`'s `calledMask` and `callees` give a block's `Telemetry` values the mask of a value that reads the result of a workflow or an agent it calls, by that callee's `Result`.

## 0.3.0

### Minor Changes

- [#519](https://github.com/TessereHQ/tessere/pull/519) [`d2d4406`](https://github.com/TessereHQ/tessere/commit/d2d4406331217405e3caeb818720a7a4ce5572e4) Thanks [@northern](https://github.com/northern)! - `checkValue` now checks, and gives, a value that has a `toJSON` method, such as a `Date` or a Day.js date, as what that method gives, at any depth, so that a date is its ISO text, which `date-time` accepts. The new `toData` gives a value as data in the same way, as a copy, or, with `{ copy: false }`, without copying what is already data.

## 0.2.1

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - The package's homepage and repository links lead to its new folder in the repository, `packages/system`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
