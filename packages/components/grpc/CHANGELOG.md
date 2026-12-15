# @tessere/grpc

## 0.2.1

### Patch Changes

- [#402](https://github.com/TessereHQ/tessere/pull/402) [`8774c94`](https://github.com/TessereHQ/tessere/commit/8774c94fb03aed01b09a0f7dacd344f8fe538131) Thanks [@northern](https://github.com/northern)! - With the default settings, a step that calls a method marked safe to repeat rides out an outage of its gRPC server of up to 600 milliseconds: its retries used to fail without reaching the server, even when it was back. After a longer outage, calls work again within about 2 seconds, where it could take two minutes. When the server stays down, such a step fails after about 1.2 seconds, not 0.6, since its last retry waits for the connection.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
