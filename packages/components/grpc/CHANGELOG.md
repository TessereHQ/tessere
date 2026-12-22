# @tessere/grpc

## 0.2.3

### Patch Changes

- [#567](https://github.com/TessereHQ/tessere/pull/567) [`d64128e`](https://github.com/TessereHQ/tessere/commit/d64128e06abf6ce4458bd96658fcb7c40da53534) Thanks [@northern](https://github.com/northern)! - A call's `arrivedAt` is on the performance clock, `performance.timeOrigin + performance.now()`, as a span's start is, so that a listener's span starts on the clock of the spans under it.

## 0.2.2

### Patch Changes

- [#499](https://github.com/TessereHQ/tessere/pull/499) [`67963de`](https://github.com/TessereHQ/tessere/commit/67963de750beef0a6970b9f4a647ad74324b4dcd) Thanks [@northern](https://github.com/northern)! - A proto2 message that lacks a `required` field, given to a gRPC connector's step or in a gRPC listener's response, is refused as a value error that names the missing field and where it is, before anything is sent, rather than failing with `GRPC_UNKNOWN` and "Cannot read properties of undefined". `null` counts as not given.

- [#513](https://github.com/TessereHQ/tessere/pull/513) [`5429621`](https://github.com/TessereHQ/tessere/commit/5429621de24cd540c304265888a9a479773afc92) Thanks [@northern](https://github.com/northern)! - The docs now say how metadata sent more than once under one name arrives: as one text, its values joined with `, `, such as `"a, b"`, as HTTP/2 gives it, and as a list only under a name that ends in `-bin`. In a test of a `GrpcListener`, metadata given as a list now reaches the route as one text joined the same way, and the reply's metadata is joined likewise, as a real call gives them.

## 0.2.1

### Patch Changes

- [#402](https://github.com/TessereHQ/tessere/pull/402) [`8774c94`](https://github.com/TessereHQ/tessere/commit/8774c94fb03aed01b09a0f7dacd344f8fe538131) Thanks [@northern](https://github.com/northern)! - With the default settings, a step that calls a method marked safe to repeat rides out an outage of its gRPC server of up to 600 milliseconds: its retries used to fail without reaching the server, even when it was back. After a longer outage, calls work again within about 2 seconds, where it could take two minutes. When the server stays down, such a step fails after about 1.2 seconds, not 0.6, since its last retry waits for the connection.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
