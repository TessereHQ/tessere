# @tessere/test

## 0.5.0

### Minor Changes

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - `tessere test` runs each test with telemetry on, through a recording that exports nothing, so that the `Telemetry` values of what it runs are evaluated, and a test fails when one of them fails, pointing at its expression.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - The report of a test that fails on a value of a block's `Telemetry` calls it a `Telemetry` value, as the script writes it, with its block and where its expression is.

## 0.4.1

### Patch Changes

- [#487](https://github.com/TessereHQ/tessere/pull/487) [`166df31`](https://github.com/TessereHQ/tessere/commit/166df31683a3033ea8d602c08d4acbbf7552222c) Thanks [@northern](https://github.com/northern)! - A test that expects one GraphQL query, or another value with an id, and gets another now says which each was, as "expected the GraphqlQuery 'product', got the GraphqlQuery 'products'", instead of "expected a GraphqlQuery, got a GraphqlQuery".

## 0.4.0

### Minor Changes

- [#379](https://github.com/TessereHQ/tessere/pull/379) [`7bca3b4`](https://github.com/TessereHQ/tessere/commit/7bca3b454c802921fc6c69f49e51328802d5d704) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes services, workflows, expressions and tests that work.

- [#346](https://github.com/TessereHQ/tessere/pull/346) [`b8a62d9`](https://github.com/TessereHQ/tessere/commit/b8a62d9f072e689a315c0ddc9d035548b536c2ce) Thanks [@northern](https://github.com/northern)! - Tests can run an app's commands: `Command(@id)` with its `args`, the command line after the command's name, runs the command as its app runs that line, and `Expect`'s `reply` checks its `exitCode`, and what it wrote to `stdout` and `stderr`, without color.

### Patch Changes

- [#363](https://github.com/TessereHQ/tessere/pull/363) [`9f4ab28`](https://github.com/TessereHQ/tessere/commit/9f4ab283963408e20cf348bcb6d8b868e2a67559) Thanks [@northern](https://github.com/northern)! - The descriptions the editor shows for a test's `item` and `index`, and the problem reported when they are given without `step`, name the step `ForEachStep`, as it is now called.

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - The package's chapter for coding agents says when the `error` of a failed workflow has a `stepId`: only when a step's condition or value was refused.

## 0.3.0

### Minor Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `Plan` holds the script's root block as `service`, in place of `project`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
