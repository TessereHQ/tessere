# @tessere/connector-neo4j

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
