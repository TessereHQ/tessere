# @tessere/connector-openapi

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** Each attempt of a call is a client span named after the connector as the script reaches it, such as `OpenApiConnector(@stock)` for a step's `connector = @stock`, where it was the operation's method and path, `GET /stock/{item}`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `http.request.method`, `url.template` and `tessere.operation.id` still say which operation was called, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `OpenApiConnector(@stock)`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each attempt of a call records what it sent and got back: the URL with its query, with the values of parameters such as `token` and `X-Amz-Signature` as `REDACTED`, the headers the operator names, never those that hold credentials, the request's and the response's bodies, a GraphQL call's document and variables among them, and the causes of the error of an attempt that got no response. Nothing is read again to capture it. A base URL's user and password are never recorded on a span, as `REDACTED:REDACTED`.

### Patch Changes

- [#568](https://github.com/TessereHQ/tessere/pull/568) [`b7d7331`](https://github.com/TessereHQ/tessere/commit/b7d7331fc8d6cc7eec02bdffa24ccb51afc42720) Thanks [@northern](https://github.com/northern)! - While telemetry is off, the OpenAPI and GraphQL connectors no longer build the attributes of a span for each call.

## 0.4.0

### Minor Changes

- [#509](https://github.com/TessereHQ/tessere/pull/509) [`839aeb0`](https://github.com/TessereHQ/tessere/commit/839aeb000d09e1ddc172f713c259f0d75938acec) Thanks [@northern](https://github.com/northern)! - The OpenAPI connector writes a form body as the document's `encoding` says: a list as `tags=a&tags=b`, an object by its keys, each property with its own `style` and `explode`, or as JSON where its `contentType` is JSON. A list or an object inside a property, and a value that its style can't carry, fail the step with `OPENAPI_INVALID_REQUEST`, where they were sent as `a%2Cb` and `[object Object]`.

### Patch Changes

- [#491](https://github.com/TessereHQ/tessere/pull/491) [`030cc5f`](https://github.com/TessereHQ/tessere/commit/030cc5f809e17bf809323646f98c0fea13acbd26) Thanks [@northern](https://github.com/northern)! - A `content-type` that the operation documents but the connector can't send, such as `multipart/form-data`, is now refused with `content-type multipart/form-data isn't supported`, followed by the documented media types it can send, instead of a message that asked for that same media type. A media type the operation doesn't document no longer offers one the connector can't send either. The OpenAPI listener answers a request of such a media type with the same message.

- [#490](https://github.com/TessereHQ/tessere/pull/490) [`cc50a4d`](https://github.com/TessereHQ/tessere/commit/cc50a4d7d364dd3ad4b52dbf73e3f9f156aad97e) Thanks [@northern](https://github.com/northern)! - A `null` for a parameter whose schema doesn't allow null, such as `query = { q: null }` for a `type: string`, now fails the step with `OPENAPI_INVALID_REQUEST`, such as `q must be a string`, instead of being sent as an empty text that the check took for a string. A single value whose schema allows null, such as `type: [string, 'null']` or OpenAPI 3.0's `nullable`, still sends it as an empty text, whether it is the parameter or an item or a property of one.

## 0.3.0

### Minor Changes

- [#410](https://github.com/TessereHQ/tessere/pull/410) [`6231e30`](https://github.com/TessereHQ/tessere/commit/6231e30a9037a4bb8619c65aa38625a851cd8831) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent serves and calls APIs from their OpenAPI documents, with what the document checks and what it leaves to the script, and tests them.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
