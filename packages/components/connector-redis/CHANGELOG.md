# @tessere/connector-redis

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** Each attempt of a command is a client span named after the connector as the script reaches it, such as `RedisConnector(@cache)` for a step's `connector = @cache`, where it was the command, such as `HGETALL`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `db.operation.name` still says which command ran, for sampling rules, queries and alerts that used the old names, and the metrics don't change. In the debugger, a call's frame now reads `RedisConnector(@cache)`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each attempt of a call records the values of its query's parameters by name, as `db.query.parameter.<name>`, and what the database or its driver said of an error the attempt failed with, as `tessere.error.causes`. No rows or documents are recorded, and a Redis command records only the causes of its error, never a key or a value.

## 0.3.1

### Patch Changes

- [#494](https://github.com/TessereHQ/tessere/pull/494) [`6bc02e1`](https://github.com/TessereHQ/tessere/commit/6bc02e14c2097d0ed5c1dc7a2fe3ab2eeb712267) Thanks [@northern](https://github.com/northern)! - With `format = "json"`, a key of an object whose value is `undefined`, such as a missing param, is now left out, as JSON leaves it out, instead of failing the step; a value that still isn't JSON data, such as `undefined` in a list, fails naming where it is, such as `value.items.2` or `fields.note`. A `by`, `reverse`, `withScores` or `format` that is `null` now fails with `REDIS_INVALID_REQUEST`, as a `ttl` does, instead of counting as left out.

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
