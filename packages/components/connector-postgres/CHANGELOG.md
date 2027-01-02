# @tessere/connector-postgres

## 0.4.1

### Patch Changes

- [#618](https://github.com/TessereHQ/tessere/pull/618) [`c3b5c20`](https://github.com/TessereHQ/tessere/commit/c3b5c2051cb6f14e7a1d3b16c7a17d50e0c3d6dc) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `postgres-array` to `^4.0.1`.

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A call's spans are named as the script reaches the connector and its queries, where they were `SELECT order-by-id` or `SELECT shop`. A call of one of the connector's queries, `query = @order-by-id`, is a span `PostgresConnector(@db)`, which covers its retries and fails with the call, and holds a client span `Query(@order-by-id)` for each attempt; a call of SQL of the step's own is a client span `PostgresConnector(@db)` for each attempt. Each has `tessere.block.type`, `tessere.block.id`, and where the connector or the query is written, as `code.file.path` and `code.line.number`. An attempt's span now starts before it has a connection, so that the wait for one from the pool is inside it, and a connection that can't be had fails it. `db.operation.name`, `tessere.query.id` and `db.namespace` stay on the client spans, for sampling rules, queries and alerts that used the old names, and the metrics don't change. In the debugger, a call's frame now reads `PostgresConnector(@db)`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each attempt of a call records the values of its query's parameters by name, as `db.query.parameter.<name>`, and what the database or its driver said of an error the attempt failed with, as `tessere.error.causes`. No rows or documents are recorded, and a Redis command records only the causes of its error, never a key or a value.

## 0.3.0

### Minor Changes

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes command-line apps and SQL that work.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
