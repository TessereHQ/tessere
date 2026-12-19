# @tessere/workflow

## 0.3.1

### Patch Changes

- [#519](https://github.com/TessereHQ/tessere/pull/519) [`d2d4406`](https://github.com/TessereHQ/tessere/commit/d2d4406331217405e3caeb818720a7a4ce5572e4) Thanks [@northern](https://github.com/northern)! - A `Date` in the value of a step, or in a workflow's result, such as the timestamp of a database's row, is now its ISO text, such as `2026-03-01T10:00:00.000Z`, as the Reference says, at any depth, with a `Result` or without, so that a `Result` that asks for `date-time` takes it. The steps after it read that text from `state`, which `util.std.date` takes as it is, as `util.std.date.add(state.<id>, { days: 1 })`. Any other value with a `toJSON` method, such as a date that a helper of the distribution's own gives, is stored as what that method gives, such as a `URL` as its text, except binary data, such as a `Buffer`, which stays as it is. Any other object that isn't a plain one is now stored as a plain object of its own enumerable properties, as JSON writes it, so an `Error`, a `Map`, a `Set` or a `RegExp` is `{}`: `state.<id>.message` of a step that gave an `Error` is gone.

## 0.3.0

### Minor Changes

- [#363](https://github.com/TessereHQ/tessere/pull/363) [`9f4ab28`](https://github.com/TessereHQ/tessere/commit/9f4ab283963408e20cf348bcb6d8b868e2a67559) Thanks [@northern](https://github.com/northern)! - **Breaking:** The exports `CollectionStep`, `CollectionStepOptions` and `CollectionStepError` are now `ForEachStep`, `ForEachStepOptions` and `ForEachStepError`.

- [#363](https://github.com/TessereHQ/tessere/pull/363) [`9f4ab28`](https://github.com/TessereHQ/tessere/commit/9f4ab283963408e20cf348bcb6d8b868e2a67559) Thanks [@northern](https://github.com/northern)! - **Breaking:** The step `CollectionStep` is now `ForEachStep`: write `ForEachStep(users)` where a script wrote `CollectionStep(users)`. Its settings, and what it does, are the same. Its events, spans and debug frames give its type as `ForEachStep`.

- [#379](https://github.com/TessereHQ/tessere/pull/379) [`7bca3b4`](https://github.com/TessereHQ/tessere/commit/7bca3b454c802921fc6c69f49e51328802d5d704) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes services, workflows, expressions and tests that work.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
