# @tessere/listener-kafka

Kafka listener component for Tessere: consumes the messages of Kafka topics, as a member of a consumer group, and runs a workflow or agent for each.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/kafka.md).

## Usage

A `KafkaListener` is a member of a consumer group, which its `groupId` names: Kafka gives each partition of the group's topics to one member, so the instances of a service share the work. Each `Route` reads a topic, and the first route of a message's topic whose `condition` holds takes the message, and runs its workflow or agent.

```text
KafkaListener(fulfilment)
  Config
    brokers = %env(KAFKA_BROKERS, "localhost:9092")%
    groupId = "fulfilment"

  Session
    correlationId = {{ message.headers["correlation-id"] }}
  traced = ["correlationId"]

  Routes
    Route(placed)
      topic = "shop.orders"
      condition = {{ message.headers.type === "OrderPlaced" }}
      onFailure = "dead-letter"
      deadLetter = "shop.orders.dead"

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
          items = {{ message.value.items }}

    Route(cancelled)
      topic = "shop.orders"
      condition = {{ message.headers.type === "OrderCancelled" }}

      Workflow(@stop-fulfilment)
        params
          orderId = {{ message.key }}
```

Nobody waits for a run, so there are no responders: how each message ended is written to the app log. A message no route takes is skipped. [examples/hello-kafka](../../../examples/hello-kafka/index.tess) is a small service to try, with a Kafka of its own in Docker. Kafka's client is native code: see [Kafka's client](../kafka/README.md#kafkas-client) for installing it.

## The listener

| Entry                   | Default           | Meaning                                                                                                                                                                                                                                |
| ----------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`           |                   | A description                                                                                                                                                                                                                          |
| `enabled`               | `true`            | Whether it consumes anything. Evaluated when the service starts                                                                                                                                                                        |
| `Config.brokers`        |                   | Required: the brokers to start from, as `host:port`, a list, or a text with commas between them                                                                                                                                        |
| `Config.ssl`            | `disable`         | `require`, to encrypt; `verify`, to encrypt and check the brokers' certificates, against `sslCa` or those Node.js trusts                                                                                                               |
| `Config.sslCa`          |                   | The certificate of the authority to trust, in PEM, for `verify`                                                                                                                                                                        |
| `Config.sslCert`        |                   | The client's certificate, in PEM, with `sslKey`, its key, for brokers that know their clients by certificate                                                                                                                           |
| `Config.sasl`           |                   | `plain`, `scram-sha-256` or `scram-sha-512`, to sign in with `Config.user` and `Config.password`                                                                                                                                       |
| `Config.groupId`        |                   | Required: the consumer group. Each listener should have one of its own                                                                                                                                                                 |
| `Config.clientId`       | The listener's id | The name it gives Kafka                                                                                                                                                                                                                |
| `Config.startFrom`      | `latest`          | Where a group that has no offset for a partition starts: with what comes next, or `earliest`, with the oldest Kafka holds                                                                                                              |
| `Config.groupProtocol`  | `classic`         | Or `consumer`, KIP-848's, for Kafka 4.0 or later                                                                                                                                                                                       |
| `Config.sessionTimeout` | `45000`           | Milliseconds without a heartbeat before the group gives a member's partitions to others. Not with `consumer`                                                                                                                           |
| `Config.concurrency`    | `10`              | How many messages it handles at the same time, each of a partition of its own                                                                                                                                                          |
| `Config.drainTimeout`   | `10000`           | Milliseconds that runs in progress get to finish when the service stops, or when the group takes their partitions                                                                                                                      |
| `Config.verify`         | `true`            | Whether it checks, when the service starts, that its topics and dead-letter topics exist                                                                                                                                               |
| `Session`               |                   | Attributes of each message's session, from `message`                                                                                                                                                                                   |
| `traced`                |                   | Names of `Session` values that also go on the span of each message, as `tessere.session.<name>`, while telemetry is on; or a map of values for it, as `tessere.traced.<name>`, which read `message` and `session`. Never personal data |
| `Routes`                |                   | Required: one or more `Route` blocks                                                                                                                                                                                                   |

## A route

| Entry                           | Default | Meaning                                                                                                                                                  |
| ------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`                   |         | A description                                                                                                                                            |
| `topic`                         |         | Required: the topic it reads. Evaluated when the service starts                                                                                          |
| `condition`                     |         | Whether it takes a message. Without it, it takes every message that no route before it took                                                              |
| `format`                        | `json`  | How the topic's values are read: `json`, `text` or `base64`. The routes of a topic read it alike                                                         |
| `keyFormat`                     | `text`  | How the topic's keys are read                                                                                                                            |
| `onFailure`                     | `retry` | `retry`, `skip` or `dead-letter`: what happens to a message whose run fails, or that is rejected                                                         |
| `retryDelay`                    | `1000`  | Milliseconds before the first retry, doubled for each retry after it                                                                                     |
| `maxRetryDelay`                 | `60000` | The most milliseconds between two attempts                                                                                                               |
| `retryCount`                    | `3`     | Retries before `skip` or `dead-letter` give a message up. Not with `retry`                                                                               |
| `deadLetter`                    |         | The topic `dead-letter` sends a message to. Required with `dead-letter`, and only with it                                                                |
| `Workflow(@id)` or `Agent(@id)` |         | Required, exactly one: what it runs, with `params`                                                                                                       |
| `traced`                        |         | A map of values for the route's span, as `tessere.traced.<name>`, which read `message`, `session` and `workflow` or `agent`, once the message is handled |

A route's `condition` and its call's `params` read `config`, `message` and `session`. `Session` reads `config` and `message`. No `traced` value reads a header that holds credentials, such as `authorization`, nor all of `message.headers`: `tessere validate` refuses it.

### What a run reads

| `message.`  | Value                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `topic`     | The topic it came from                                                                                  |
| `partition` | Its partition                                                                                           |
| `offset`    | Its offset in the partition                                                                             |
| `key`       | Its key, read as `keyFormat` says, or `null`                                                            |
| `value`     | Its value, read as `format` says, or `null`                                                             |
| `headers`   | Each header's text by its name, as it was sent, or a list of texts for a name that comes more than once |
| `timestamp` | When it was made, or appended, ISO 8601 in UTC                                                          |

## How messages are handled

- **In order.** The messages of a partition are handled one after another, and at most `concurrency` at once, each of a different partition. A message waiting to run again holds up its partition, and no other.
- **At least once.** A message's offset is committed once it has been handled, so none is lost, but one can be handled twice: after a crash, or when its partition went to another member, or the service stopped, while it ran past `drainTimeout`. Make the workflows safe to run twice for one message. With `latest`, a new group keeps its place from its first start on, even if the service stops before it has handled anything.
- **A run that fails**, with `retry`, runs again after `retryDelay`, then twice as long each time, up to `maxRetryDelay`, until it completes. With `skip` or `dead-letter`, it runs again up to `retryCount` times, and then the message is given up, or sent to the `deadLetter` topic, and committed.
- **A message that is rejected**, because its key or value can't be read in its format, its route's `condition` fails, or its parameters can't be mapped or are refused, isn't run again. With `retry`, it stops its partition until a script handles it; with `skip` or `dead-letter`, it is given up, or sent to the `deadLetter` topic, at once.
- **A dead letter** keeps the message's key, value and headers, with headers of its own added: `tessere.original.topic`, `tessere.original.partition`, `tessere.original.offset`, `tessere.original.timestamp`, `tessere.consumer.group`, `tessere.route`, `tessere.reason`, `tessere.error` and `tessere.attempts`. The message is committed only once the dead-letter topic has it.
- **When the group takes partitions away**, or the service stops, the runs of those partitions get `drainTimeout` to finish, and what has finished is committed before the partitions go. A run that ends later isn't committed, and its message is handled again.

## Running more than one instance

Every instance of a service, and every one of its workers, is a member of the listener's group, and Kafka shares the partitions between them: nothing needs turning off. A topic with fewer partitions than the group has members leaves some members idle.

## Events

| Event               | Level | When                                                                                  |
| ------------------- | ----- | ------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The `Session` failed, didn't give an object, or gave `id`                             |
| `message.received`  | debug | A route took a message, and its run starts                                            |
| `message.skipped`   | debug | No route took a message, and it is committed                                          |
| `message.completed` | info  | The workflow or agent finished, and the message is committed                          |
| `message.retried`   | warn  | The workflow or agent failed, or something the script didn't cause, and it runs again |
| `message.rejected`  | error | The message can't be handled as it is                                                 |
| `message.failed`    | error | The workflow or agent failed for the last time, with `skip` or `dead-letter`          |

None holds a key, a value or a header. The [Reference](../../../docs/reference.md#kafkalistener-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-kafka
```

Requires Node.js 24 or later, and Kafka's client, which [@tessere/kafka](../kafka/README.md#kafkas-client) says how to install.

## License

[Apache-2.0](LICENSE)
