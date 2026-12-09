# @tessere/amqp

What Tessere's AMQP listener and connector share: the connection, AMQP's client, how bodies and properties are read and written, and the failures.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: `@tessere/listener-amqp` consumes queues with it, and `@tessere/connector-amqp` sends messages with it. It provides no types to scripts.

> A draft: the design is in [the proposal](../../../docs/proposals/amqp.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/amqp
```

Requires Node.js 24 or later. The client of AMQP 1.0, [rhea](https://github.com/amqp/rhea), is written in JavaScript, so it installs without a script.

## What it holds

- **`amqpConnection`** checks the connection settings that the listener and the connector share, `brokers`, `ssl`, `sslCa`, `sslCert`, `sslKey`, `sasl`, `user`, `password` and `vhost`, and gives what the connection needs.
- **`AmqpProducer`** sends messages to addresses, each on a link of its own, and resolves once the broker has accepted each, or fails with the outcome the broker gave.
- **`AmqpConsumer`** reads the messages of addresses, giving the broker credit for as many as each may send ahead, and hands each on with a way to settle it: accept, reject, release or requeue. It works around rhea 3.0.5's batching of dispositions, which can give one delivery the outcome of another.
- **`readBody`**, **`writeBody`**, **`writeSimpleValues`** and **`scriptValue`** read and write bodies in the formats `json`, `text` and `base64`, and properties and annotations as texts, numbers and booleans.
- **`AmqpError`** and **`toAmqpError`** give a failure one of the codes that the components share, such as `AMQP_NOT_FOUND`, with AMQP's name for it.

The connection is opened again when it is lost, to the next broker of the list, and so are the links the broker detaches.

## License

[Apache-2.0](LICENSE)
