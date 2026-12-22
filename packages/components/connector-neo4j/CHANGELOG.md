# @tessere/connector-neo4j

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A call's spans are named as the script reaches the connector and its queries, where they were `MATCH customer` or `MATCH shop`. A call of one of the connector's queries, `query = @customer`, is a span `Neo4jConnector(@graph)`, which covers its retries and fails with the call, and holds a client span `Query(@customer)` for each attempt; a call of Cypher of the step's own is a client span `Neo4jConnector(@graph)` for each attempt. Each has `tessere.block.type`, `tessere.block.id`, and where the connector or the query is written, as `code.file.path` and `code.line.number`. An attempt's span now starts with the attempt, so that the wait for a connection and Neo4j's first plan of a query are inside it, and a connection that can't be had, a plan that takes too long, or a write that a `readOnly` connector refuses fails it. `db.operation.name`, `tessere.query.id` and `db.namespace` stay on the client spans, for sampling rules, queries and alerts that used the old names, and the metrics don't change. In the debugger, a call's frame now reads `Neo4jConnector(@graph)`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each attempt of a call records the values of its query's parameters by name, as `db.query.parameter.<name>`, and what the database or its driver said of an error the attempt failed with, as `tessere.error.causes`. No rows or documents are recorded, and a Redis command records only the causes of its error, never a key or a value.

## 0.3.1

### Patch Changes

- [#484](https://github.com/TessereHQ/tessere/pull/484) [`fa12b5a`](https://github.com/TessereHQ/tessere/commit/fa12b5a2663ffcc94fdf1c8d049dfc176eafbdbb) Thanks [@northern](https://github.com/northern)! - A query that returns a ByteArray gives it as Base64 text, as the README says, rather than failing with `NEO4J_INVALID_VALUE`.

- [#506](https://github.com/TessereHQ/tessere/pull/506) [`37fc8c6`](https://github.com/TessereHQ/tessere/commit/37fc8c6e1d3b9311fe2f3cf835acd9cc2a95d7c8) Thanks [@northern](https://github.com/northern)! - A `database` that Neo4j doesn't have now stops the service from starting, naming the database, also when the connector has no `Queries`, rather than failing the first step.

## 0.3.0

### Minor Changes

- [#403](https://github.com/TessereHQ/tessere/pull/403) [`4db712a`](https://github.com/TessereHQ/tessere/commit/4db712a954562f176e5a593b74a4179ddcac0efc) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes queries of a Neo4j graph, commands of Redis and their tests that work, also when two calls come at once.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
