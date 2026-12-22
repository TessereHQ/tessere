# @tessere/soap

## 0.2.3

### Patch Changes

- [#567](https://github.com/TessereHQ/tessere/pull/567) [`d64128e`](https://github.com/TessereHQ/tessere/commit/d64128e06abf6ce4458bd96658fcb7c40da53534) Thanks [@northern](https://github.com/northern)! - A call's `arrivedAt` is on the performance clock, `performance.timeOrigin + performance.now()`, as a span's start is, so that a listener's span starts on the clock of the spans under it.

## 0.2.2

### Patch Changes

- [#515](https://github.com/TessereHQ/tessere/pull/515) [`21732e6`](https://github.com/TessereHQ/tessere/commit/21732e6d9940d878b281dfa201c3e841bd375d26) Thanks [@northern](https://github.com/northern)! - A SOAP connector's step, or a SOAP listener's responder, without a `body` now sends the empty message for an operation whose element has no content or only optional elements, as `body = {}` does, instead of failing with `body is required`. An element that needs content is still refused.

## 0.2.1

### Patch Changes

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - A SOAP server checks the digits of a long `xs:decimal` value at once. A value with a long run of zeros in its fraction could hold the server for seconds, or minutes for a large request.

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - A SOAP server that serves its WSDL without a `publicUrl` answers at once, whatever the request's `Host` header holds. A header with a long run of slashes slowed each answer.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
