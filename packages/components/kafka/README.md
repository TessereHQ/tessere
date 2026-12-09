# @tessere/kafka

What Tessere's Kafka listener and connector share: the connection, Kafka's client, how keys, values and headers are read and written, and the failures.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: `@tessere/listener-kafka` consumes topics with it, and `@tessere/connector-kafka` sends messages with it. It provides no types to scripts.

> A draft: the design is in [the proposal](../../../docs/proposals/kafka.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/kafka
```

Requires Node.js 24 or later.

### Kafka's client

Kafka's client, [`@confluentinc/kafka-javascript`](https://github.com/confluentinc/confluent-kafka-javascript), is built on librdkafka, which is native code. It is an optional dependency of this package, whose install script downloads the binary for the platform from GitHub. The client's releases have binaries for Linux, on x64 and arm64, with glibc or musl, for macOS on arm64, and for Windows on x64. Elsewhere, the script builds librdkafka from its sources, which needs what [node-gyp](https://github.com/nodejs/node-gyp) needs: Python, `make` and a C++ compiler.

npm 12 runs a package's install script only when it is allowed, and npm 11, which Node.js 24 comes with, runs it, and warns. To allow it:

| Where                                                          | How                                                                                                                                                                                           |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A global install of a distribution, such as `@tessere/tessere` | `npm install -g @tessere/tessere --allow-scripts=@confluentinc/kafka-javascript`, or, for every global install, `npm config set allow-scripts=@confluentinc/kafka-javascript --location=user` |
| A project                                                      | `npm install-scripts approve @confluentinc/kafka-javascript`, which allows it in the project's `package.json`, as `allowScripts`                                                              |
| A distribution's image                                         | Nothing: its Dockerfile runs the script, since this package names it in its `package.json`, as `"tessere": { "installScripts": ["@confluentinc/kafka-javascript"] }`                          |

Where the script didn't run, as after an install with `--ignore-scripts`, run it later with `npm rebuild @confluentinc/kafka-javascript` in the project, or, for a global install, `npm rebuild -g --allow-scripts=@confluentinc/kafka-javascript @confluentinc/kafka-javascript`. Until then, everything else works: the client is loaded only when a Kafka listener starts or a Kafka connector connects, which then fail with an error that says how to run the script.

## What it holds

- **`kafkaConnection`** checks the connection settings that the listener and the connector share, `brokers`, `ssl`, `sslCa`, `sslCert`, `sslKey`, `sasl`, `user` and `password`, and gives the client's properties for them.
- **`KafkaProducer`** sends records, each written once and in order, and gives the partition and offset of each. A record's key decides its partition as it does with Kafka's Java client.
- **`KafkaConsumer`** is a member of a consumer group that commits only what it is told to. It hands each message on at once, pauses and resumes partitions, and tells of the partitions it gets and loses, waiting for the code it runs for before it lets partitions go.
- **`readBytes`**, **`writeBytes`**, **`readHeaders`** and **`writeHeaders`** read and write keys, values and headers in the formats `json`, `text` and `base64`.
- **`KafkaError`** and **`toKafkaError`** give a failure of the client one of the codes that the components share, such as `KAFKA_UNKNOWN_TOPIC`, with librdkafka's name for it.

## License

[Apache-2.0](LICENSE)
