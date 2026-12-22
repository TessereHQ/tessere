# @tessere/connector-http

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** Each attempt of a call is a client span named after the connector as the script reaches it, such as `HttpConnector(@shop)` for a step's `connector = @shop`, where it was `GET` or `GET /stock/{item}`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `http.request.method` and `url.template` still say what was called, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `HttpConnector(@shop)`. A connector built on this one names the spans of its calls for itself, with `HttpConnectorOptions.spanType`, and those of one call, with `HttpCallOptions.span`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each attempt of a call records what it sent and got back: the URL with its query, with the values of parameters such as `token` and `X-Amz-Signature` as `REDACTED`, the headers the operator names, never those that hold credentials, the request's and the response's bodies, a GraphQL call's document and variables among them, and the causes of the error of an attempt that got no response. Nothing is read again to capture it. A base URL's user and password are never recorded on a span, as `REDACTED:REDACTED`.

## 0.3.1

### Patch Changes

- [#493](https://github.com/TessereHQ/tessere/pull/493) [`8cc4d4e`](https://github.com/TessereHQ/tessere/commit/8cc4d4e5ac6a4436e7a32202af978e4d673114fd) Thanks [@northern](https://github.com/northern)! - A `GET` or a `HEAD` with a `body` now fails at once, without being sent, with `A GET request can't have a body`, instead of being tried again `retryCount` times, with a `call.retried` for each, before it fails the same way.

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - The agent skill's chapter encodes a value in a call's `path` with `util.std.url.encode`, and still lets a `pattern` refuse `..`, which encoding leaves as it is.

## 0.3.0

### Minor Changes

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes routes, checks of requests, calls of HTTP APIs and their tests that work.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
