# @tessere/connector-amqp

AMQP connector component for Tessere: sends messages to brokers that speak AMQP 1.0, such as RabbitMQ and ActiveMQ.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/amqp.md).

## Usage

An `AmqpConnector` connects to a broker. Each `ConnectorStep` that uses it names the address and gives the message in its `options`:

```text
AmqpConnector(shop-events)
  Config
    brokers = %env(AMQP_BROKERS, "localhost:5672")%
    user = %env(AMQP_USER, "shop")%
    password = %secret(AMQP_PASSWORD)%

Workflow(place-order)
  …
  Steps
    ConnectorStep(placed)
      connector = @shop-events
      options
        address = "/exchanges/shop/order.placed"
        subject = "OrderPlaced"
        correlationId = {{ params.correlationId }}
        value
          orderId = {{ params.orderId }}
          items = {{ params.items }}
```

An address is the broker's: on RabbitMQ 4, `/exchanges/<exchange>/<routing key>` or `/queues/<queue>`; on ActiveMQ Classic, `queue://<queue>` or `topic://<topic>`; on ActiveMQ Artemis, the address's name. The step stores `address`, the `messageId` of its message, and `messages`, the id of each message of a step that sends several. [examples/hello-amqp](../../../examples/hello-amqp/index.tess) is a small service to try, with a RabbitMQ or an ActiveMQ of its own in Docker.

## The connector

| Entry            | Default                                  | Meaning                                                                                                                 |
| ---------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `description`    |                                          | A description                                                                                                           |
| `Config.brokers` |                                          | Required: the brokers, as `host:port`, a list, or a text with commas between them, tried in turn                        |
| `Config.ssl`     | `disable`                                | `require`, to encrypt; `verify`, to encrypt and check the broker's certificate, against `sslCa` or those Node.js trusts |
| `Config.sslCa`   |                                          | The certificate of the authority to trust, in PEM, for `verify`                                                         |
| `Config.sslCert` |                                          | The client's certificate, in PEM, with `sslKey`, its key, for brokers that know their clients by certificate            |
| `Config.sasl`    | `plain` with `user`, `anonymous` without | How it signs in: with `Config.user` and `Config.password`; as nobody; or `external`, by its certificate                 |
| `Config.vhost`   |                                          | RabbitMQ's virtual host                                                                                                 |
| `Config.timeout` | `30000`                                  | Milliseconds that connecting, and each send until the broker settles it, may take                                       |
| `Config.verify`  | `true`                                   | Whether it connects and signs in when the service starts                                                                |

## A step's options

| Field                                 | Default      | Meaning                                                                                                                            |
| ------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `address`                             |              | Required: the address to send to                                                                                                   |
| `value`                               |              | The message's body. Exactly one of `value` and `messages`                                                                          |
| `format`                              | `json`       | How the body is written: as its JSON; `text`, a text as it is; or `base64`, the bytes of a text in Base64                          |
| `contentType`                         | The format's | The content type to give the message                                                                                               |
| `messageId`                           | A new UUID   | The message's id                                                                                                                   |
| `correlationId`, `subject`, `replyTo` |              | The message's properties of these names                                                                                            |
| `properties`                          |              | Its application properties: names and texts, numbers or booleans                                                                   |
| `annotations`                         |              | Its message annotations, each named `x-…`                                                                                          |
| `durable`                             | `true`       | Whether the broker keeps it on disk                                                                                                |
| `priority`, `ttl`                     |              | Its priority, 0 to 255, and how many milliseconds it lives                                                                         |
| `messages`                            |              | Several messages to the address, each with its own `value`, `messageId`, `correlationId`, `subject` and `properties`, sent at once |

## How messages are sent

- **Accepted, or failed.** A step completes once the broker has accepted each message: on RabbitMQ, once every queue it was routed to has it. A message the broker rejects fails the step with `AMQP_REJECTED`, and one it routed to no queue with `AMQP_RELEASED`, since nobody would get it.
- **To addresses that exist.** The connector creates nothing: on RabbitMQ, a step that sends to an exchange or a queue that doesn't exist fails with `AMQP_NOT_FOUND`, and one that sends to an address its user has no right to with `AMQP_NOT_AUTHORIZED`.
- **Not sent again.** A step that fails with `AMQP_TIMEOUT`, or with `AMQP_CONNECTION` after a connection lost before the outcome, may have sent its message, so the connector doesn't send it again.
- **With the trace.** With telemetry on, each message carries the trace of its step on, in its application properties `traceparent` and `tracestate`.

A step that fails, fails with one of the codes `AMQP_INVALID_REQUEST`, `AMQP_NOT_FOUND`, `AMQP_NOT_AUTHORIZED`, `AMQP_AUTHENTICATION`, `AMQP_REJECTED`, `AMQP_RELEASED`, `AMQP_TOO_LARGE`, `AMQP_CONNECTION`, `AMQP_TIMEOUT` and `AMQP_ERROR`, which the [Reference](../../../docs/reference.md#amqpconnector) explains.

## Events

| Event            | Level | When                                                         |
| ---------------- | ----- | ------------------------------------------------------------ |
| `call.completed` | debug | The broker has the step's messages                           |
| `call.failed`    | warn  | A step's send failed, or the broker didn't settle it in time |

None holds a body, a property or an annotation. The [Reference](../../../docs/reference.md#amqpconnector-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-amqp
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
