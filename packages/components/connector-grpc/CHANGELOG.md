# @tessere/connector-grpc

## 0.3.1

### Patch Changes

- [#498](https://github.com/TessereHQ/tessere/pull/498) [`e0e2060`](https://github.com/TessereHQ/tessere/commit/e0e20604bb573a5200a0322e81876d792569edbb) Thanks [@northern](https://github.com/northern)! - A `GrpcConnector` whose `address` is a URL, such as `http://inventory:50051`, now keeps the service from starting, with an error that names the connector and the address and says to give `host:port`, rather than failing each call with `GRPC_UNAVAILABLE` and "Last error: undefined".

- [#513](https://github.com/TessereHQ/tessere/pull/513) [`5429621`](https://github.com/TessereHQ/tessere/commit/5429621de24cd540c304265888a9a479773afc92) Thanks [@northern](https://github.com/northern)! - The docs now say how metadata sent more than once under one name arrives: as one text, its values joined with `, `, such as `"a, b"`, as HTTP/2 gives it, and as a list only under a name that ends in `-bin`. In a test of a `GrpcListener`, metadata given as a list now reaches the route as one text joined the same way, and the reply's metadata is joined likewise, as a real call gives them.

## 0.3.0

### Minor Changes

- [#400](https://github.com/TessereHQ/tessere/pull/400) [`d64823e`](https://github.com/TessereHQ/tessere/commit/d64823ed1484815aa0bbb287895d5febb6d1adc9) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes gRPC services, calls of them and their tests that work, with the values that a `.proto` file gives.

### Patch Changes

- [#402](https://github.com/TessereHQ/tessere/pull/402) [`8774c94`](https://github.com/TessereHQ/tessere/commit/8774c94fb03aed01b09a0f7dacd344f8fe538131) Thanks [@northern](https://github.com/northern)! - With the default settings, a step that calls a method marked safe to repeat rides out an outage of its gRPC server of up to 600 milliseconds: its retries used to fail without reaching the server, even when it was back. After a longer outage, calls work again within about 2 seconds, where it could take two minutes. When the server stays down, such a step fails after about 1.2 seconds, not 0.6, since its last retry waits for the connection.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
