# @tessere/connector-openapi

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
