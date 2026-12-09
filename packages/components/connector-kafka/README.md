# @tessere/connector-kafka

Kafka connector component for Tessere: sends messages to Kafka topics.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/kafka.md).

## Usage

A `KafkaConnector` connects to a cluster. Each `ConnectorStep` that uses it names the topic and gives the message in its `options`:

```text
KafkaConnector(shop-events)
  Config
    brokers = %env(KAFKA_BROKERS, "localhost:9092")%

Workflow(place-order)
  …
  Steps
    ConnectorStep(placed)
      connector = @shop-events
      options
        topic = "shop.orders"
        key = {{ params.orderId }}
        value
          orderId = {{ params.orderId }}
          items = {{ params.items }}
        headers
          type = "OrderPlaced"
```

The step stores where Kafka wrote the message: `topic`, `partition` and `offset`, and `messages`, the place of each message of a step that sends several. [examples/hello-kafka](../../../examples/hello-kafka/index.tess) is a small service to try, with a Kafka of its own in Docker. Kafka's client is native code: see [Kafka's client](../kafka/README.md#kafkas-client) for installing it.

## The connector

| Entry                | Default            | Meaning                                                                                                                  |
| -------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `description`        |                    | A description                                                                                                            |
| `Config.brokers`     |                    | Required: the brokers to start from, as `host:port`, a list, or a text with commas between them                          |
| `Config.ssl`         | `disable`          | `require`, to encrypt; `verify`, to encrypt and check the brokers' certificates, against `sslCa` or those Node.js trusts |
| `Config.sslCa`       |                    | The certificate of the authority to trust, in PEM, for `verify`                                                          |
| `Config.sslCert`     |                    | The client's certificate, in PEM, with `sslKey`, its key, for brokers that know their clients by certificate             |
| `Config.sasl`        |                    | `plain`, `scram-sha-256` or `scram-sha-512`, to sign in with `Config.user` and `Config.password`                         |
| `Config.clientId`    | The connector's id | The name it gives Kafka                                                                                                  |
| `Config.compression` | `none`             | `gzip`, `snappy`, `lz4` or `zstd`                                                                                        |
| `Config.timeout`     | `30000`            | Milliseconds that connecting, asking about a topic, and each send may take, the client's own retries included            |
| `Config.verify`      | `true`             | Whether it connects and signs in when the service starts                                                                 |

## A step's options

| Field       | Default | Meaning                                                                                                    |
| ----------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `topic`     |         | Required: the topic to send to                                                                             |
| `value`     |         | The message's value; `null` for none, a tombstone. Exactly one of `value` and `messages`                   |
| `key`       |         | The message's key. Without it, the message goes to any partition                                           |
| `headers`   |         | Names and values: texts, numbers or booleans, or lists of them                                             |
| `partition` |         | The partition to send to, rather than the one its key gives                                                |
| `format`    | `json`  | How the value is written: as its JSON; `text`, a text as it is; or `base64`, the bytes of a text in Base64 |
| `keyFormat` | `text`  | How the key is written                                                                                     |
| `messages`  |         | Several messages to the topic, each with its own `value`, `key`, `headers` and `partition`, sent at once   |

## How messages are sent

- **Once, in order.** The connector's producer is idempotent, and Kafka answers it once every replica that must have the message has it. The client tries again by itself within `timeout`, which never writes a message twice.
- **By key.** A message's key decides its partition as Kafka's Java client decides it, so the messages with one key stay in one partition, in order, whichever program sends them.
- **To topics that exist.** The connector never has Kafka create a topic: a step that sends to one that doesn't exist fails with `KAFKA_UNKNOWN_TOPIC`.
- **Not tried again.** A step that fails with `KAFKA_TIMEOUT` may have sent its message, so the connector doesn't send it again.
- **With the trace.** With telemetry on, each message carries the trace of its step on, in its `traceparent` and `tracestate` headers.

A step that fails, fails with one of the codes `KAFKA_INVALID_REQUEST`, `KAFKA_UNKNOWN_TOPIC`, `KAFKA_NOT_AUTHORIZED`, `KAFKA_AUTHENTICATION`, `KAFKA_TOO_LARGE`, `KAFKA_CONNECTION`, `KAFKA_TIMEOUT` and `KAFKA_ERROR`, which the [Reference](../../../docs/reference.md#kafkaconnector) explains.

## Events

| Event            | Level | When                                                 |
| ---------------- | ----- | ---------------------------------------------------- |
| `call.completed` | debug | Kafka has the step's messages                        |
| `call.failed`    | warn  | A step's send failed, or Kafka didn't answer in time |

None holds a key, a value or a header. The [Reference](../../../docs/reference.md#kafkaconnector-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-kafka
```

Requires Node.js 24 or later, and Kafka's client, which [@tessere/kafka](../kafka/README.md#kafkas-client) says how to install.

## License

[Apache-2.0](LICENSE)
