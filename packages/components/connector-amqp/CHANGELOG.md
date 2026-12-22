# @tessere/connector-amqp

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** Each send is a producer span named after the connector as the script reaches it, such as `AmqpConnector(@bus)` for a step's `connector = @bus`, where it was `send <address>`, such as `send orders`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `messaging.operation.name` and `messaging.destination.name` still say what was sent where, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `AmqpConnector(@bus)`.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - While the operator captures `calls`, the span of each gRPC, SOAP or MCP call, each Kafka or AMQP send, and each file operation records what it sent and got back: the metadata, HTTP headers, message headers or application properties the operator names, never those that hold credentials; the messages, bodies and values, binary data as its size; an MCP server's URL with its credentials redacted; a file operation's request and response, its path and content among them; and the causes of the error a call or a send failed with. A tool's arguments and result are not among them. Nothing is read again to capture it.

## 0.3.1

### Patch Changes

- [#525](https://github.com/TessereHQ/tessere/pull/525) [`a258ace`](https://github.com/TessereHQ/tessere/commit/a258ace925bdd181498abf1bee52268c16c90506) Thanks [@northern](https://github.com/northern)! - An AMQP address that the user has no right to, which RabbitMQ refuses by ending the session, now fails a step or an `AmqpListener`'s start at once with `AMQP_NOT_AUTHORIZED`, rather than with `AMQP_TIMEOUT` after the whole timeout, and the connection is no longer opened again and again; the links to other addresses on that session are attached again, and that address's later refusals no longer interrupt them.

## 0.3.0

### Minor Changes

- [#387](https://github.com/TessereHQ/tessere/pull/387) [`4b683bc`](https://github.com/TessereHQ/tessere/commit/4b683bc065dce8f6f7256b4838d381a89e888051) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes scripts that read queues of RabbitMQ and ActiveMQ and send messages to them, handle what fails or comes twice, and have tests that work.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
