# @tessere/grpc

What Tessere's gRPC listener and connector share: services from `.proto` files, messages as values, metadata, the server, the client, status codes and failures.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: `@tessere/listener-grpc` serves gRPC methods with it, and `@tessere/connector-grpc` calls them with it. It provides no types to scripts.

> A draft: the design is in [the proposal](../../../docs/proposals/grpc.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/grpc
```

Requires Node.js 24 or later. gRPC's implementation, [grpc-js](https://github.com/grpc/grpc-node/tree/master/packages/grpc-js), and [protobuf.js](https://github.com/protobufjs/protobuf.js) are written in JavaScript, so it installs without a script.

## What it holds

- **`loadProtos`** reads the text of `.proto` files, as `%file(...)%` reads them, into a `ProtoSchema`, with their services and methods.
- **`MessageType`** encodes values as messages, and decodes messages into values, as Protocol Buffers' JSON mapping has them: fields by their JSON names, 64-bit integers as texts, enums by name, bytes in Base64, and well-known types such as `Timestamp` in their JSON form. It refuses what doesn't fit, saying where, such as `body.items[0].quantity`.
- **`readMetadata`** and **`writeMetadata`** read and check metadata, by lower-case name, leaving gRPC's own out.
- **`GrpcServer`** serves methods, with gRPC's health service and server reflection, over TLS or without, and shuts down letting the calls in progress finish.
- **`GrpcClient`** calls unary methods, with a deadline, over TLS or without.
- **`GrpcError`** gives a failure one of the codes the components share, such as `GRPC_NOT_FOUND`, with gRPC's status.

## License

[Apache-2.0](LICENSE)
