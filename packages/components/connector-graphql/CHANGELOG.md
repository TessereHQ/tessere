# @tessere/connector-graphql

## 0.4.1

### Patch Changes

- [#635](https://github.com/TessereHQ/tessere/pull/635) [`fb4df35`](https://github.com/TessereHQ/tessere/commit/fb4df35c09a1827ac441272e5ccdba53496b882f) Thanks [@northern](https://github.com/northern)! - The description of `retryCount`, and the agent skill's chapter, say that a query whose response says it is JSON but can't be parsed is tried again too.

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A call's spans are named as the script reaches the connector and its queries, where they were `POST /graphql`. A call of one of the connector's queries, `query = @orders`, is a span `GraphqlConnector(@api)`, which covers its retries and fails with the call, and holds a client span `Query(@orders)` for each attempt; a call of a document of the step's own is a client span `GraphqlConnector(@api)` for each attempt. Each has `tessere.block.type`, `tessere.block.id`, and where the connector or the query is written, as `code.file.path` and `code.line.number`. `http.request.method`, `url.template` and `graphql.operation.*` stay on the client spans, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `GraphqlConnector(@api)`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each attempt of a call records what it sent and got back: the URL with its query, with the values of parameters such as `token` and `X-Amz-Signature` as `REDACTED`, the headers the operator names, never those that hold credentials, the request's and the response's bodies, a GraphQL call's document and variables among them, and the causes of the error of an attempt that got no response. Nothing is read again to capture it. A base URL's user and password are never recorded on a span, as `REDACTED:REDACTED`.

### Patch Changes

- [#568](https://github.com/TessereHQ/tessere/pull/568) [`b7d7331`](https://github.com/TessereHQ/tessere/commit/b7d7331fc8d6cc7eec02bdffa24ccb51afc42720) Thanks [@northern](https://github.com/northern)! - While telemetry is off, the OpenAPI and GraphQL connectors no longer build the attributes of a span for each call.

## 0.3.0

### Minor Changes

- [#400](https://github.com/TessereHQ/tessere/pull/400) [`d64823e`](https://github.com/TessereHQ/tessere/commit/d64823ed1484815aa0bbb287895d5febb6d1adc9) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes GraphQL APIs, calls of other systems' GraphQL APIs and their tests that work.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
