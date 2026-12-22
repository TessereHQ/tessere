# @tessere/listener-amqp

AMQP listener component for Tessere: consumes the messages of queues on brokers that speak AMQP 1.0, such as RabbitMQ and ActiveMQ, and runs a workflow or agent for each.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/amqp.md).

## Usage

An `AmqpListener` is a consumer of the queues its routes read: the broker gives each message of a queue to one of its consumers, so the instances of a service share the work. Each `Route` reads an address, and the first route of a message's address whose `condition` holds takes the message, and runs its workflow or agent.

```text
AmqpListener(fulfilment)
  Config
    brokers = %env(AMQP_BROKERS, "localhost:5672")%
    user = %env(AMQP_USER, "shop")%
    password = %secret(AMQP_PASSWORD)%

  Session
    correlationId = {{ message.correlationId }}
  traced = ["correlationId"]

  Routes
    Route(placed)
      address = "/queues/shop.orders"
      condition = {{ message.subject === "OrderPlaced" }}
      onFailure = "reject"

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
          items = {{ message.value.items }}

    Route(cancelled)
      address = "/queues/shop.orders"
      condition = {{ message.subject === "OrderCancelled" }}

      Workflow(@stop-fulfilment)
        params
          orderId = {{ message.value.orderId }}
```

An address is the broker's: on RabbitMQ 4, `/queues/<queue>`; on ActiveMQ Classic, `queue://<queue>`; on ActiveMQ Artemis, the address's name. Nobody waits for a run, so there are no responders: how each message ended is written to the app log. A message no route takes is rejected, so that the broker dead-letters it. [examples/hello-amqp](../../../examples/hello-amqp/index.tess) is a small service to try, with a RabbitMQ or an ActiveMQ of its own in Docker.

## The listener

| Entry                 | Default                                  | Meaning                                                                                                                                                                                                                                |
| --------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`         |                                          | A description                                                                                                                                                                                                                          |
| `enabled`             | `true`                                   | Whether it consumes anything. Evaluated when the service starts                                                                                                                                                                        |
| `Config.brokers`      |                                          | Required: the brokers, as `host:port`, a list, or a text with commas between them, tried in turn                                                                                                                                       |
| `Config.ssl`          | `disable`                                | `require`, to encrypt; `verify`, to encrypt and check the broker's certificate, against `sslCa` or those Node.js trusts                                                                                                                |
| `Config.sslCa`        |                                          | The certificate of the authority to trust, in PEM, for `verify`                                                                                                                                                                        |
| `Config.sslCert`      |                                          | The client's certificate, in PEM, with `sslKey`, its key, for brokers that know their clients by certificate                                                                                                                           |
| `Config.sasl`         | `plain` with `user`, `anonymous` without | How it signs in: with `Config.user` and `Config.password`; as nobody; or `external`, by its certificate                                                                                                                                |
| `Config.vhost`        |                                          | RabbitMQ's virtual host                                                                                                                                                                                                                |
| `Config.prefetch`     | `10`                                     | How many messages of each address the broker may send ahead of their settlement                                                                                                                                                        |
| `Config.concurrency`  | `10`                                     | How many messages it handles at the same time                                                                                                                                                                                          |
| `Config.drainTimeout` | `10000`                                  | Milliseconds that runs in progress get to finish when the service stops                                                                                                                                                                |
| `Session`             |                                          | Attributes of each message's session, from `message`                                                                                                                                                                                   |
| `traced`              |                                          | Names of `Session` values that also go on the span of each message, as `tessere.session.<name>`, while telemetry is on; or a map of values for it, as `tessere.traced.<name>`, which read `message` and `session`. Never personal data |
| `Routes`              |                                          | Required: one or more `Route` blocks                                                                                                                                                                                                   |

## A route

| Entry                           | Default | Meaning                                                                                                                                                  |
| ------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`                   |         | A description                                                                                                                                            |
| `address`                       |         | Required: the address it reads. Evaluated when the service starts                                                                                        |
| `condition`                     |         | Whether it takes a message. Without it, it takes every message that no route before it took                                                              |
| `format`                        | `json`  | How the address's bodies are read: `json`, `text` or `base64`. The routes of an address read it alike                                                    |
| `onFailure`                     | `retry` | `retry`, `requeue`, `reject` or `skip`: what happens to a message whose run fails                                                                        |
| `retryDelay`                    | `1000`  | Milliseconds before the first retry, doubled for each retry after it. `requeue` ignores it                                                               |
| `maxRetryDelay`                 | `60000` | The most milliseconds between two attempts. `requeue` ignores it                                                                                         |
| `retryCount`                    | `3`     | Retries before `reject` or `skip` give a message up. Only with those                                                                                     |
| `Workflow(@id)` or `Agent(@id)` |         | Required, exactly one: what it runs, with `params`                                                                                                       |
| `traced`                        |         | A map of values for the route's span, as `tessere.traced.<name>`, which read `message`, `session` and `workflow` or `agent`, once the message is handled |

A route's `condition` and its call's `params` read `config`, `message` and `session`. `Session` reads `config` and `message`. No `traced` value reads a application property that holds credentials, such as `authorization`, nor all of `message.properties`: `tessere validate` refuses it.

### What a run reads

| `message.`                                | Value                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| `address`                                 | The address it came from                                                |
| `value`                                   | Its body, read as `format` says, or `null`                              |
| `messageId`, `correlationId`              | Its message id and correlation id, as texts, or `null`                  |
| `subject`, `replyTo`, `to`, `contentType` | Its properties of these names, or `null`                                |
| `properties`, `annotations`               | Its application properties and message annotations, by name             |
| `durable`, `priority`                     | Whether the broker keeps it on disk, and its priority, 4 if it has none |
| `deliveryCount`                           | How many of its deliveries failed before, as the broker counts them     |
| `creationTime`                            | When its publisher made it, ISO 8601 in UTC, or `null`                  |

## How messages are handled

- **Settled once handled.** The broker sends each address's messages ahead, up to `prefetch`, and the listener handles up to `concurrency` at once, settling each once its handling has ended. So none is lost, but one can be handled twice: after a crash, or after a connection lost before the broker had the outcome. Make the workflows safe to run twice for one message.
- **A run that fails**, with `retry`, runs again after `retryDelay`, then twice as long each time, up to `maxRetryDelay`, until it completes, while the listener holds the message. With `requeue`, it goes back to the broker at once, which counts the failed delivery and decides what comes next. With `reject` or `skip`, it runs again up to `retryCount` times, and then the message is rejected, for the broker to dead-letter, or accepted, and lost.
- **A message that is rejected**, because its body can't be read in its format, its route's `condition` fails, or its parameters can't be mapped or are refused, isn't run again: it is rejected, for the broker to dead-letter, or, with `skip`, accepted.
- **When the service stops**, the listener gives back the messages it holds that haven't started, and the runs in progress get `drainTimeout` to finish.

## Running more than one instance

Every instance of a service, and every one of its workers, is a consumer of the listener's queues, and the broker shares their messages between them: nothing needs turning off.

## Events

| Event               | Level | When                                                                                  |
| ------------------- | ----- | ------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The `Session` failed, didn't give an object, or gave `id`                             |
| `message.received`  | debug | A route took a message, and its run starts                                            |
| `message.unmatched` | warn  | No route took a message, and it is rejected                                           |
| `message.completed` | info  | The workflow or agent finished, and the message is accepted                           |
| `message.retried`   | warn  | The workflow or agent failed, or something the script didn't cause, and it runs again |
| `message.requeued`  | warn  | The workflow or agent failed, and the message went back to the broker                 |
| `message.rejected`  | error | The message can't be handled as it is                                                 |
| `message.failed`    | error | The workflow or agent failed for the last time, with `reject` or `skip`               |

None holds a body, a property or an annotation. The [Reference](../../../docs/reference.md#amqplistener-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-amqp
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
