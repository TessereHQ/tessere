# @tessere/connector-mysql

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A call's spans are named as the script reaches the connector and its queries, where they were `SELECT order-by-id` or `SELECT shop`. A call of one of the connector's queries, `query = @order-by-id`, is a span `MysqlConnector(@db)`, which covers its retries and fails with the call, and holds a client span `Query(@order-by-id)` for each attempt; a call of SQL of the step's own is a client span `MysqlConnector(@db)` for each attempt. Each has `tessere.block.type`, `tessere.block.id`, and where the connector or the query is written, as `code.file.path` and `code.line.number`. An attempt's span now starts before it has a connection, so that the wait for one from the pool is inside it, and a connection that can't be had fails it. `db.operation.name`, `tessere.query.id` and `db.namespace` stay on the client spans, for sampling rules, queries and alerts that used the old names, and the metrics don't change. In the debugger, a call's frame now reads `MysqlConnector(@db)`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each attempt of a call records the values of its query's parameters by name, as `db.query.parameter.<name>`, and what the database or its driver said of an error the attempt failed with, as `tessere.error.causes`. No rows or documents are recorded, and a Redis command records only the causes of its error, never a key or a value.

## 0.3.1

### Patch Changes

- [#492](https://github.com/TessereHQ/tessere/pull/492) [`d03a400`](https://github.com/TessereHQ/tessere/commit/d03a40096dbe98bc236f67604a4c6fd2cd937fb2) Thanks [@northern](https://github.com/northern)! - Texts that a query makes itself, such as the columns of `JSON_TABLE`, now compare with a table's columns on MySQL 8 without "Illegal mix of collations": each connection takes the server's own collation for `utf8mb4`, so they no longer need `COLLATE`.

- [#505](https://github.com/TessereHQ/tessere/pull/505) [`01efd2c`](https://github.com/TessereHQ/tessere/commit/01efd2caed7338ddcc6a85108a7065a6463f381a) Thanks [@northern](https://github.com/northern)! - When the service starts and the check of the queries fails unexpectedly, such as with an error of the driver, the error now says that the check failed unexpectedly, with the driver's message and the code `MYSQL_ERROR` or `MONGODB_ERROR`. It no longer says that the queries are not valid, nor, for MySQL, that the database can't be reached. An error with a code of its own, such as a user that may not read a table or list the collections, says that the connector can't check the queries, and why, and only a query that is not valid is said to be.

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `mysql2` to `^3.27.0`.

## 0.3.0

### Minor Changes

- [#403](https://github.com/TessereHQ/tessere/pull/403) [`4db712a`](https://github.com/TessereHQ/tessere/commit/4db712a954562f176e5a593b74a4179ddcac0efc) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes queries, changes and their tests that work, with the values and types that the database gives.

### Patch Changes

- [#405](https://github.com/TessereHQ/tessere/pull/405) [`e733ec1`](https://github.com/TessereHQ/tessere/commit/e733ec1437db745771f89eebaeb87fcde81e37e4) Thanks [@northern](https://github.com/northern)! - When MySQL 8 refuses to sign a user in without TLS, the `MysqlConnector`'s error says so, and to set `ssl = "require"`, or `"verify"`. It used to say that the database can't be reached, and to name settings that the connector doesn't have. The editor's description of `ssl` and the README say when it is needed.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
