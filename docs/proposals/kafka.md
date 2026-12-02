# Proposal: the Kafka listener and connector

Status: draft, 2026-11-30. Its phases 1 to 4 are implemented (section 21): `@tessere/kafka`, the connector and the listener, which the Standard Distribution and its image include, and [examples/hello-kafka](../../examples/hello-kafka/index.tess), which runs on them. What implementing it changed, or found, is in its sections: the checks of phase 1 (section 17), npm's approval of install scripts (section 18), and faults the script didn't cause (section 6). The [listener-kafka](../../packages/components/listener-kafka/SPEC.md), [connector-kafka](../../packages/components/connector-kafka/SPEC.md) and [kafka](../../packages/components/kafka/SPEC.md) SPECs say what is implemented. The specification's requirements wait for the proposal to be accepted (section 23).

This proposal lets services take part in event streams on [Apache Kafka](https://kafka.apache.org). The two components the specification lists for Kafka, scaffolds today, are designed together, with a package they share:

- `@tessere/listener-kafka` provides `KafkaListener`, a member of a consumer group that runs a workflow or agent for each message of the topics its routes name.
- `@tessere/connector-kafka` provides `KafkaConnector`, whose steps send messages to topics.
- `@tessere/kafka`, new, holds what both need: the connection, the client, how a message's bytes become values and back, and the failures. It is to them what `@tessere/openapi` is to the OpenAPI listener and connector.

They meet the SHOULD parts of LSN-006 and CONN-007, which ask the Standard Distribution for further listeners and connectors, and the Kafka components of the roadmap's P4.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 23 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Consuming a topic](#2-consuming-a-topic)
3. [What a run reads](#3-what-a-run-reads)
4. [Routes](#4-routes)
5. [At least once](#5-at-least-once)
6. [When a message can't be handled](#6-when-a-message-cant-be-handled)
7. [Order and concurrency](#7-order-and-concurrency)
8. [Groups, workers and instances](#8-groups-workers-and-instances)
9. [The listener](#9-the-listener)
10. [Sending messages](#10-sending-messages)
11. [What a step gives and gets](#11-what-a-step-gives-and-gets)
12. [The connector](#12-the-connector)
13. [Connecting to Kafka](#13-connecting-to-kafka)
14. [Formats](#14-formats)
15. [Tracing and metrics](#15-tracing-and-metrics)
16. [Testing scripts](#16-testing-scripts)
17. [How it works](#17-how-it-works)
18. [What a native client costs](#18-what-a-native-client-costs)
19. [Changes to existing packages](#19-changes-to-existing-packages)
20. [Alternatives considered](#20-alternatives-considered)
21. [Phases](#21-phases)
22. [Open questions](#22-open-questions)
23. [Accepting the proposal](#23-accepting-the-proposal)

## 1. Summary

Kafka is where many organizations' systems tell each other what happened: an order was placed, a payment cleared, a parcel left the warehouse. A service that should act on such events, or announce its own, can't do it in a script today: no listener receives a message, and no connector sends one. The work ends up in a consumer written in code, outside the script, where the people who own the behavior can't read, review or validate it (G1, G2).

The proposal adds:

- **`KafkaListener`**, whose `Routes` name the topics it consumes. A route takes the messages of its topic for which its `condition` holds, such as those whose `type` header says `OrderPlaced`, and runs one workflow or agent for each, with what it needs from the message as `params`.
- **At least once.** A message's offset is committed only after its handling has ended. A crash or a rebalance can deliver a message again, but never loses one.
- **What happens when a message can't be handled**, which each route decides. By default, a run that fails is tried again, with a delay that grows, until it completes, and the message's partition waits for it, so that nothing is lost and the order holds. A route can instead give a message up after a number of retries, and skip it or move it to a dead-letter topic.
- **Order and concurrency.** The messages of one partition are handled one after another, in order, and those of different partitions at the same time, up to `concurrency`.
- **`KafkaConnector`**, whose `ConnectorStep`s send a message, or several, to a topic. The topic and the message are written together in the step's `options`, so that a step says on its own what it sends where.
- **`@tessere/kafka`**, which both build on, around Confluent's client for Node.js, [`@confluentinc/kafka-javascript`](https://github.com/confluentinc/confluent-kafka-javascript), whose core is librdkafka. The client is native code, which the image, the npm package and the tests have to make room for (section 18).
- **Formats.** A message's key and value are read and written as JSON, text or bytes in Base64. Avro, Protobuf and JSON Schema through a schema registry are left for later (section 22).

Core and the runtime don't change: `ListenerContext` and `IConnector` give the components all they need, as they do the schedule and filesystem listeners.

## 2. Consuming a topic

```text
Project
  title = "Fulfilment"

  Config
    kafka
      brokers = %env(KAFKA_BROKERS, "localhost:9092")%
      user = %env(KAFKA_USER)%
      password = %secret(KAFKA_PASSWORD)%

  KafkaListener(shop-events)
    description = "Orders and returns from the shop's topics"

    Config
      brokers = {{ config.kafka.brokers }}
      groupId = "fulfilment"
      ssl = "verify"
      sasl = "scram-sha-512"
      user = {{ config.kafka.user }}
      password = {{ config.kafka.password }}
      startFrom = "earliest"

    Session
      correlationId = {{ message.headers["correlation-id"] }}

    Routes
      Route(new-orders)
        description = "Orders the shop accepted"
        topic = "shop.orders"
        condition = {{ message.headers.type === "OrderPlaced" }}
        onFailure = "dead-letter"
        deadLetter = "shop.orders.dead"

        Workflow(@fulfil-order)
          params
            orderId = {{ message.value.orderId }}
            items = {{ message.value.items }}

      Route(cancelled-orders)
        topic = "shop.orders"
        condition = {{ message.headers.type === "OrderCancelled" }}

        Workflow(@cancel-fulfilment)
          params
            orderId = {{ message.key }}

      Route(return-notes)
        topic = "shop.returns"
        format = "text"

        Agent(@returns-clerk)
          params
            note = {{ message.value }}
```

- **A group, and its topics.** The listener joins the consumer group `fulfilment`, and reads the topics its routes name, `shop.orders` and `shop.returns`. Kafka shares a topic's partitions among the members of a group, so the instances of a service share its messages (section 8).
- **Routes, by topic and condition.** The messages of `shop.orders` are told apart by their `type` header: `new-orders` takes those that say `OrderPlaced`, and `cancelled-orders` those that say `OrderCancelled`. Its other messages, such as an `OrderShipped` that this service has no use for, are skipped (section 4).
- **One call for each route.** A route runs exactly one workflow or agent, as a schedule or a watcher does. A job of several steps is a workflow, which can run others with `WorkflowStep`s.
- **What happens on failure** is the route's: `new-orders` moves a message it can't handle to `shop.orders.dead`, and the other routes keep trying, the default (section 6).
- **Values from config.** The listener's `Config`, and each route's `topic`, are evaluated when the service starts, so that each environment can give its own.

## 3. What a run reads

`Session`, a route's `condition`, and its call's `params` read `message`, beside `config`. The `condition` and the `params` read `session` too:

| Key         | Value                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `topic`     | The topic it came from                                                                                                                     |
| `partition` | Its partition, a number                                                                                                                    |
| `offset`    | Its offset in the partition, a number                                                                                                      |
| `key`       | Its key, read as the route's `keyFormat` says, as text by default; `null` for a message without one                                        |
| `value`     | Its value, read as the route's `format` says, as the data its JSON holds by default; `null` for a message without one, such as a tombstone |
| `headers`   | Its headers, by name, each a text; a name that comes more than once gives a list of its values, in order                                   |
| `timestamp` | Its timestamp, ISO 8601 in UTC: when its producer made it, or when Kafka appended it, as the topic's `message.timestamp.type` says         |

- **Header names** keep their case, as Kafka keeps them: `message.headers["Correlation-Id"]` and `message.headers["correlation-id"]` are two headers. Kafka holds a header's value as bytes. The listener reads it as UTF-8, and replaces bytes that aren't, since headers are almost always text, and a header a route doesn't read shouldn't stop it from handling the message.
- **Offsets are numbers.** Kafka's offsets are 64-bit integers, and JavaScript's numbers are exact up to 2^53, which a partition that takes a million messages a second reaches after 285 years.
- **A workflow can't read the clock** (DSL-102), so `timestamp` is how it learns when the event happened. It is the same each time the message is delivered.
- **The message never reaches a workflow** (LSN-008). A workflow gets what its call's `params` take from `message`, so it knows nothing of Kafka (WF-009), and the same workflow can be run by an HTTP route, a schedule or an agent.

Each message is handled in an execution of its own (LSN-007), its retries included, so that the records of one message share a session. The session has its id, and what `Session` gives, such as a correlation id the producer put in a header (EXC-004).

## 4. Routes

- **Matching.** The routes of a message's topic are tried in the order the script gives them, and the first whose `condition` holds takes the message (LSN-003). A route without a `condition` takes every message of its topic that no route before it took.
- **A message no route takes is skipped**: the listener commits it, goes on, and emits `message.skipped` at `debug`. A topic that carries many kinds of event, of which a service handles a few, is common, and its other messages are not a mistake. What LSN-004 calls rejecting an event in a way appropriate to the protocol is, for a protocol in which nobody waits for an answer, leaving it behind, as the filesystem listener leaves a change that no watcher takes.
- **A route that can never take a message**, one after a route of the same topic that has no `condition`, is reported by `tessere validate`, as a responder after one without a condition is (DSL-127): `Route(placed) is never reached: Route(everything) above it has no condition, and has every topic that Route(placed) has`.
- **The routes of a topic read it in one format.** The listener reads a message once, before it tries the routes, so that their conditions can read its value. So the routes of one topic must have the same `format` and `keyFormat` (section 14), and a topic whose routes don't stops the service from starting.
- **A message that can't be read** in its topic's format, such as text that isn't JSON, is rejected by the first route of its topic, whose `onFailure` says what happens to it (section 6). No condition can choose a route for it, since none can be evaluated.
- **A condition that fails**, such as one that reads `message.value.type` of a message without a value, rejects the message for the route whose condition it is.
- **Routes have no `enabled`.** A route that was turned off would leave its messages to the routes after it, which would take or skip them. To stop consuming, a script turns the listener off, with `enabled = false`: its messages then wait in Kafka, and are handled from where its group left off once it is turned on again.
- **A route names one topic**, exactly. Topics by pattern, such as every topic whose name starts with `shop.`, are an open question.

## 5. At least once

Kafka keeps a group's position in each partition as an offset that the group's members commit: the offset of the next message to read. When a member stops or crashes, or a partition moves to another member, whoever reads the partition next starts at the last offset committed.

- **A message's offset is committed after its handling has ended**: its workflow or agent completed, its route gave it up (section 6), or no route took it. Never before. A message whose handling was cut short, by a crash, by a stop that ran out of time, or by a rebalance, is delivered again, to this member or another, so none is lost.
- **Commits are batched.** The listener commits the offsets that are ready about once a second, and always before it gives up a partition and when it stops, so that a crash hands at most the last second's messages to their next reader again.
- **So a message can be handled twice**, and the workflows a Kafka listener runs should be idempotent: running one twice for the same message should leave things as running it once. The common way is to record what was handled, in the database the workflow writes to, under a business key or the message's own `topic`, `partition` and `offset`, and to do nothing more for a message already recorded. With the PostgreSQL connector, a first step `INSERT INTO handled (id) VALUES (:id) ON CONFLICT DO NOTHING RETURNING id` gives `row = null` for a message handled before, and a `condition` on the steps after it skips them.
- **Exactly once**, through Kafka's transactions, is an open question.

## 6. When a message can't be handled

Each message ends in one of four outcomes:

| Outcome     | When                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `completed` | Its workflow or agent finished                                                                                                                                                           |
| `skipped`   | No route took it (section 4)                                                                                                                                                             |
| `rejected`  | It can't be handled as it is: its key or value can't be read in its format, its route's condition failed, its `params` can't be mapped, or its workflow or agent rejected them (LSN-009) |
| `failed`    | Its workflow or agent failed, or something failed that the script didn't cause                                                                                                           |

A rejected message is never tried again: nothing about it changes, so it would be rejected again. A failed one may succeed later, such as once a system its workflow calls is back.

What happens next is the route's `onFailure`:

| `onFailure`          | A failed message                                                                                                                    | A rejected message                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `retry`, the default | Runs again after `retryDelay`, then after twice that, and so on up to `maxRetryDelay` between two attempts, until its run completes | Stops its partition: the listener doesn't commit it, and handles nothing after it in that partition while the service runs |
| `skip`               | Runs again up to `retryCount` times, then is given up: committed, and reported                                                      | Is given up at once                                                                                                        |
| `dead-letter`        | Runs again up to `retryCount` times, then is sent to the topic `deadLetter` names, and committed                                    | Is sent to the topic `deadLetter` names at once, and committed                                                             |

- **The default loses nothing.** With `retry`, a message is either handled or still there, and the order of its partition holds, since the messages after it wait. The listener's other partitions go on. A partition that waits shows as the group's lag, which operators watch, and in the app log, which has a `message.retried` for each attempt, and a `message.rejected` for a partition that stops.
- **A partition that stopped** at a rejected message waits for the script to change, since a restart would reject the message again. The script can map it, give the route an `onFailure` of `skip` or `dead-letter`, or the group's offset can be moved past it with Kafka's own tools, such as `kafka-consumer-groups.sh --reset-offsets`, while the service is stopped.
- **`skip` loses the message**, unless someone replays it from the topic, which keeps it until its retention ends. The listener says so in `message.failed` or `message.rejected`, at `error`.
- **`dead-letter` parks the message.** It is sent to the dead-letter topic as it came, with its key, value and headers unchanged, and with these headers added, so that it can be looked into, and sent back once its cause is fixed:

  | Header                                                                                                          | Value                                                                                                                                                             |
  | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `tessere.original.topic`, `tessere.original.partition`, `tessere.original.offset`, `tessere.original.timestamp` | Where it came from, and its timestamp                                                                                                                             |
  | `tessere.consumer.group`                                                                                        | The listener's group                                                                                                                                              |
  | `tessere.route`                                                                                                 | The route that gave it up                                                                                                                                         |
  | `tessere.reason`                                                                                                | `format`, `condition`, `mapping`, `parameters`, `workflow` or `agent`                                                                                             |
  | `tessere.error`                                                                                                 | The error's code, if it has one, and its message, as the `workflow.failed` event gives them: never a stack trace, nor a value of a connector's settings (NFR-002) |
  | `tessere.attempts`                                                                                              | How many times its workflow or agent ran                                                                                                                          |

  A message is committed only once the dead-letter topic has it. If sending it fails, its partition waits, and the listener tries again, with the route's delays, and writes each failure to the system log. A dead-lettered message leaves the order of its key: the messages with the same key after it are handled while it waits in the dead-letter topic.

- **Delays are in milliseconds** (NFR-014): `retryDelay`, 1000 by default, and `maxRetryDelay`, 60000. `retryCount`, 3 by default, is for `skip` and `dead-letter`. A route that gives `retryCount` with `retry`, or `deadLetter` without `dead-letter`, stops the service from starting, as one that gives `dead-letter` without `deadLetter` does.
- **A rejection is an error.** Parameters that can't be mapped, or that the workflow or agent rejects, are a mistake in the script, as they are for an HTTP listener, which answers them with 500 (LSN-009). A message that can't be read in its format is its producer's, but no producer learns that its message was rejected.
- **A workflow that fails reports its error itself**, in `workflow.failed` (WF-041). The listener's events say which message it was, and what happens to it.

## 7. Order and concurrency

- **One partition, one message at a time.** The messages of a partition are handled one after another, in offset order, so that the events of one order, which a producer keys by the order's id, are handled in the order they happened. A message that waits for a retry holds its partition up.
- **Partitions side by side.** At most `concurrency` messages, 10 by default, are handled at the same time, each of a partition of its own. A listener with fewer partitions than that handles as many at once as it has partitions.
- **Reading ahead.** The listener reads a few messages ahead in each partition, and pauses a partition while some of its messages wait, so that a slow workflow doesn't fill the memory.
- **Workers and instances multiply it.** Each listener in each worker and instance is a member of the group (section 8), with a `concurrency` of its own.
- **Ordering by key**, so that the messages of different keys in one partition run at the same time, is an open question.

## 8. Groups, workers and instances

- **Every listener is a member** of its group: in every instance of the service, and in every worker of an instance. Kafka gives each partition of a topic to one member of a group, and moves partitions when members come and go: a rebalance. So three instances of a service share a topic's partitions, and each message is handled by one of them. This is why the listener's type declares that it runs in every worker (`workers: all`), as [the workers proposal](workers.md#5-listeners-that-run-once) expects of it. A group with more members than partitions leaves some members idle.
- **A group for each listener.** Each `KafkaListener` should have a `groupId` of its own, so that it reads all of its topics' messages. Two listeners, or two services, with the same `groupId` share its messages: each gets some of them.
- **When the group takes partitions away**, the listener stops starting their messages, drops those it read ahead, and stops waiting to retry theirs. It lets the runs in progress finish, for up to `drainTimeout`, commits what has finished, and only then lets the partitions go. A run still going after that may be handled again by the partition's next owner.
- **Rebalances are cooperative.** The listener asks for partitions cooperatively (librdkafka's `cooperative-sticky` assignment), so that a rebalance moves only the partitions that must move, and the others go on. With `groupProtocol = "consumer"`, the group uses Kafka's newer protocol, KIP-848, in which the brokers assign the partitions, on clusters of Kafka 4.0 or later.
- **A member that crashes** keeps its partitions until `sessionTimeout`, 45000 milliseconds, has passed without a heartbeat from it, and then the group moves them. A member that stops leaves the group at once.

## 9. The listener

| Entry                                                                  | Default           | Meaning                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                                              | `true`            | Whether it consumes anything, evaluated when the service starts                                                                                                                               |
| `Config.brokers`                                                       |                   | Required: the brokers to start from (section 13)                                                                                                                                              |
| `Config.ssl`, `sslCa`, `sslCert`, `sslKey`, `sasl`, `user`, `password` |                   | How it connects and signs in (section 13)                                                                                                                                                     |
| `Config.groupId`                                                       |                   | Required: the consumer group it is a member of                                                                                                                                                |
| `Config.clientId`                                                      | The listener's id | The name it gives Kafka, which the brokers' logs and quotas use                                                                                                                               |
| `Config.startFrom`                                                     | `latest`          | Where it starts in a partition for which its group has no offset, or whose offset Kafka no longer has: `latest`, with the messages that come next, or `earliest`, with the oldest Kafka holds |
| `Config.groupProtocol`                                                 | `classic`         | `classic`, or `consumer` for KIP-848                                                                                                                                                          |
| `Config.sessionTimeout`                                                | `45000`           | Milliseconds without a heartbeat after which the group gives a member's partitions to others. Not with `consumer`, whose brokers set it                                                       |
| `Config.concurrency`                                                   | `10`              | How many messages it handles at the same time, each of a partition of its own                                                                                                                 |
| `Config.drainTimeout`                                                  | `10000`           | Milliseconds the runs in progress get to finish when the service stops, or when the group takes their partitions                                                                              |
| `Config.verify`                                                        | `true`            | Whether it checks, when the service starts, that its topics and dead-letter topics exist                                                                                                      |
| `Session`                                                              |                   | The session mapping, from `message`                                                                                                                                                           |
| `Routes`                                                               |                   | Required, at least one                                                                                                                                                                        |
| A route's `topic`                                                      |                   | Required, evaluated when the service starts                                                                                                                                                   |
| A route's `condition`                                                  |                   | Which messages of its topic it takes; every one, without it                                                                                                                                   |
| A route's `format`, `keyFormat`                                        | `json`, `text`    | How its topic's values and keys are read (section 14)                                                                                                                                         |
| A route's `onFailure`                                                  | `retry`           | `retry`, `skip` or `dead-letter` (section 6)                                                                                                                                                  |
| A route's `retryDelay`, `maxRetryDelay`                                | `1000`, `60000`   | Milliseconds before the first retry, and the most between two                                                                                                                                 |
| A route's `retryCount`                                                 | `3`               | Retries before `skip` or `dead-letter` give a message up                                                                                                                                      |
| A route's `deadLetter`                                                 |                   | The topic for `dead-letter`                                                                                                                                                                   |
| A route's `Workflow(@id)` or `Agent(@id)`                              |                   | Exactly one, with `params`                                                                                                                                                                    |

- **Starting.** `start` connects to the brokers and signs in, and with `verify`, checks that each route's topic and each dead-letter topic exists. It then joins the group, and resolves once the group has given it its first partitions, which may be none. A broker that can't be reached, credentials that are refused, a topic that doesn't exist, and a group the listener may not join each stop the service from starting, with an error that names the listener, such as `Cannot start KafkaListener 'shop-events': the topic 'shop.ordrs' of the route 'new-orders' doesn't exist`. The system log's `The Kafka listener started` gives the group, the topics and the partitions it got. `sasl = "plain"` without `ssl` sends the password as it is, and the system log warns of it.
- **Stopping.** `stop` stops reading, and drops the messages it read ahead, which the partitions' next owners read again. It stops waiting to retry, and lets the runs in progress finish, for up to `drainTimeout` milliseconds (LSN-002). A run can't be cancelled yet (WF-007), so after the timeout the listener names the messages whose runs are still going. It then commits what finished, and leaves the group, so that its partitions move at once rather than after `sessionTimeout`. A message that was waiting to be retried isn't committed, and whoever reads its partition next tries it again.
- **The system log** has each rebalance, as `Partitions were assigned` and `Partitions were revoked`, with the partitions; a lost connection to a broker, which the client restores itself; commits that failed; dead-letter sends that failed; and librdkafka's own warnings and errors.
- **Each message** is handled in an execution of its own (LSN-007), a skipped one included. The listener reports a failed session mapping first, as `session.unmapped`; tries the routes; maps the call's `params` once; runs the workflow or agent through the workflow resolver, as many times as section 6 says; and keeps its result as `workflow` or `agent`.
- **Events**, none of which holds a key, a value or a header, since those are the message's data. None is public, since no client follows a run:

| Event               | Level | When                                                                                  | Data                                                                                                                                                                                            |
| ------------------- | ----- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The session mapping failed, didn't give an object, or gave `id`                       | `topic`, `partition`, `offset`, `error`. Comes first                                                                                                                                            |
| `message.received`  | debug | A route took the message, before its parameters are mapped                            | `route`, `topic`, `partition`, `offset`, `workflow` or `agent`                                                                                                                                  |
| `message.skipped`   | debug | No route took it, and it is committed                                                 | `topic`, `partition`, `offset`                                                                                                                                                                  |
| `message.completed` | info  | Its workflow or agent finished, and it is committed                                   | `route`, `topic`, `partition`, `offset`, `workflow` or `agent`, `attempts`, `duration`                                                                                                          |
| `message.retried`   | warn  | Its workflow or agent failed, and runs again after `delay`                            | `route`, `topic`, `partition`, `offset`, `workflow` or `agent`; `reason`: `workflow`, `agent` or `internal`; `attempt`; `delay`                                                                 |
| `message.rejected`  | error | It can't be handled as it is                                                          | `route`, `topic`, `partition`, `offset`, `workflow` or `agent`; `reason`: `format`, `condition`, `mapping` or `parameters`; `problems`; `action`: `stop`, `skip` or `dead-letter`; `deadLetter` |
| `message.failed`    | error | Its workflow or agent failed for the last time it runs, under `skip` or `dead-letter` | `route`, `topic`, `partition`, `offset`, `workflow` or `agent`; `reason`: `workflow` or `agent`; `attempts`; `action`: `skip` or `dead-letter`; `deadLetter`; `duration`                        |

Each message ends in exactly one of `message.skipped`, `message.completed`, `message.rejected` and `message.failed`, except one that is still waiting to be retried when the service stops, which ends in none. A fault the script did not cause, such as an execution that can't be started, is a `message.retried` with the reason `internal`, whose error is in the system log, as for the HTTP listener's `request.failed`. Whatever the route's `onFailure`, the message is then handled again from the start, after the route's delays, and its partition waits, so that no commit goes past it.

## 10. Sending messages

```text
  KafkaConnector(events)
    description = "The shop's topics"

    Config
      brokers = {{ config.kafka.brokers }}
      ssl = "verify"
      sasl = "scram-sha-512"
      user = {{ config.kafka.user }}
      password = {{ config.kafka.password }}

  Workflow(announce-shipment)
    description = "Tells the shop that an order's parcel has left"

    Params
      orderId: string
      carrier: string
      items:
        - sku: string
          quantity: integer

    Result
      partition: integer
      offset: integer

      resolver = {{ ({ partition: state.shipped.partition, offset: state.shipped.offset }) }}

    Steps
      ConnectorStep(shipped)
        connector = @events
        options
          topic = "shop.shipments"
          key = {{ params.orderId }}
          value
            orderId = {{ params.orderId }}
            carrier = {{ params.carrier }}
          headers
            type = "ShipmentCreated"

      ConnectorStep(lines)
        connector = @events
        options
          topic = "shop.shipment-lines"
          messages = {{ params.items.map((item) => ({ key: params.orderId, value: item })) }}
```

- **The step says what it sends where.** Its `options` hold the topic and the message: its key, its value and its headers. The value is written as data, here an object of two fields, which is sent as its JSON.
- **The key decides the partition.** Messages with the same key go to the same partition, so that the events of one order are read in the order they were sent.
- **Several messages** are sent with `messages`, a list, here one message for each item of the order.
- **Each step stores what Kafka gave back**: where the message was written, as `state.shipped.partition` and `state.shipped.offset`.

[examples/hello-kafka](../../examples/hello-kafka/index.tess) is a whole service with both components. Its HTTP routes post orders to a topic with the connector, and its listener reads them back and runs a workflow for each. A request can also post a record the listener can't read, which then goes to the dead-letter topic. Its `compose.yaml` starts a broker of Kafka and makes the topics, and its tests check what each route sends, with the connector mocked.

## 11. What a step gives and gets

A connector type declares what a `ConnectorStep` gives it in `options` (proposed CONN-008), which `tessere validate` checks. The `KafkaConnector`'s request:

| Option                | Meaning                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `topic`               | Required: the topic to send to                                                                                                             |
| `key`                 | The message's key, written as `keyFormat` says; without it, the message has none                                                           |
| `value`               | The message's value, written as `format` says; `null` for a message without one, a tombstone, which deletes its key from a compacted topic |
| `headers`             | Names and values, each a text: a number or a boolean is written as its text, and a list gives the name once for each of its values         |
| `partition`           | The partition to send it to, rather than the one its key gives                                                                             |
| `format`, `keyFormat` | `json`, `text` or `base64` (section 14): by default, `json` for the value and `text` for the key                                           |
| `messages`            | A list of messages to the same topic, each with its own `key`, `value`, `headers` and `partition`, in place of the step's own              |

A step gives exactly one of `value` and `messages`. Each option may be an expression, evaluated for each step. A step stores:

| Field                 | What it is                                                           |
| --------------------- | -------------------------------------------------------------------- |
| `topic`               | The topic                                                            |
| `partition`, `offset` | Where the first message, or the only one, was written                |
| `messages`            | Where each message was written, in order, as `{ partition, offset }` |

- **The same shape** for one message and several, so that a `Result` can be checked against it, as for the MongoDB connector's steps.
- **Where a key goes.** A message with a key goes to the partition Kafka's Java client would choose for it, by the murmur2 hash of the key, so that the messages of one key are in one partition whichever program sends them. A message without a key goes to any partition.
- **Several messages** are sent at the same time, each as a record of its own, so that each gets its own partition and offset, and those of one partition keep their order. They are not one transaction: if any of them fails, the step fails, and its error says how many were written. Transactions are an open question.
- **A topic that doesn't exist** fails the step at once, with `KAFKA_UNKNOWN_TOPIC`. The connector never has Kafka create a topic, even where the brokers would, so that a misspelt topic is an error rather than a new topic. It asks Kafka about a topic the first time a step sends to it, and remembers the answer.
- **The topic can come from data**, as an HTTP connector's path can. The topics a service may write to are its user's, which Kafka's ACLs decide; the documentation recommends a user that may write only to the service's topics.

## 12. The connector

| Setting                                                                    | Default            | Meaning                                                                    |
| -------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------- |
| `brokers`, `ssl`, `sslCa`, `sslCert`, `sslKey`, `sasl`, `user`, `password` |                    | How it connects and signs in (section 13)                                  |
| `clientId`                                                                 | The connector's id | The name it gives Kafka                                                    |
| `compression`                                                              | `none`             | How it compresses what it sends: `none`, `gzip`, `snappy`, `lz4` or `zstd` |
| `timeout`                                                                  | `30000`            | Milliseconds a step's send may take, its retries included                  |
| `verify`                                                                   | `true`             | Whether it connects and signs in when the service starts                   |

- **Each message is written once, in order.** The producer is idempotent, with `acks` set to all, always. Kafka then writes a message that the client sends again, after a connection failed, only once, keeps the messages of a partition in the order they were sent, and answers only once every replica that must have a message has it. Kafka's own clients have been idempotent by default since Kafka 3.0, which needs no permission beyond writing to the topic, so the connector has no setting to turn it off.
- **Retries** (CONN-003). The client sends again itself, within `timeout`, when a send failed in a way it can repeat, which idempotence makes safe. A step whose send failed is not tried again: after a timeout, whether Kafka has the message isn't known, and a second send would be a second message. Such a step fails with `KAFKA_TIMEOUT`, whose error says so.
- **The timeout** (CONN-002) bounds the whole send, from the step until Kafka has the message: librdkafka's `message.timeout.ms`.
- **Starting.** With `verify`, the connector connects and signs in when the service starts, so that a broker that can't be reached, or credentials that are refused, stop the start with an error that names the connector, as the PostgreSQL connector's queries do when they don't check out. Without it, the connector connects at its first step.
- **Closing** (CONN-005). `close()` waits for the messages that are being sent, and disconnects. The runtime closes the connectors after its listeners have stopped, so a workflow that a listener let finish has sent its messages by then.
- **Events**, none of which holds a key, a value or a header:

| Event            | Level | When                   | Data                                                |
| ---------------- | ----- | ---------------------- | --------------------------------------------------- |
| `call.completed` | debug | Kafka has the messages | `topic`, `partition`, `offset`, `count`, `duration` |
| `call.failed`    | warn  | A send failed          | `topic`, `code`, `kafkaError`, `error`, `duration`  |

- **Failures**, whose codes the listener shares, for what goes wrong when it reads or dead-letters:

| Code                    | When                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KAFKA_INVALID_REQUEST` | The request isn't one: no topic, both or neither of `value` and `messages`, a value its format can't write, such as text that isn't Base64, or a header that is an object |
| `KAFKA_UNKNOWN_TOPIC`   | The topic doesn't exist (`UNKNOWN_TOPIC_OR_PART`)                                                                                                                         |
| `KAFKA_NOT_AUTHORIZED`  | The user may not write to the topic, or read it, or join the group (`TOPIC_AUTHORIZATION_FAILED`, `GROUP_AUTHORIZATION_FAILED`)                                           |
| `KAFKA_AUTHENTICATION`  | The brokers refused the credentials, or the client's certificate                                                                                                          |
| `KAFKA_TOO_LARGE`       | A message is larger than the topic or the brokers take (`MSG_SIZE_TOO_LARGE`)                                                                                             |
| `KAFKA_CONNECTION`      | No broker could be reached, or a TLS handshake failed, such as with a certificate that isn't trusted                                                                      |
| `KAFKA_TIMEOUT`         | The send took longer than `timeout`, and whether Kafka has the message isn't known                                                                                        |
| `KAFKA_ERROR`           | Anything else, with Kafka's name for it as `kafkaError`, such as `NOT_ENOUGH_REPLICAS`                                                                                    |

An error names the topic, and Kafka's name for what went wrong, and never a key, a value, a header, or a setting such as the password.

## 13. Connecting to Kafka

The listener and the connector connect in the same way, with the same settings:

| Setting             | Meaning                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brokers`           | Required: the brokers to start from, as `host:port`. A list, or one text with commas between them, as an environment variable such as `KAFKA_BROKERS` usually holds them. The client learns the rest of the cluster from them |
| `ssl`               | `disable`, the default; `require`, encrypted without checking the brokers' certificates; or `verify`, which checks them and their host names, as for the SQL connectors                                                       |
| `sslCa`             | The certificate of the authority to trust for `verify`, in PEM, such as `%file("kafka-ca.pem")%`. Without it, the authorities Node.js trusts                                                                                  |
| `sslCert`, `sslKey` | The client's certificate and its key, in PEM, for brokers that know their clients by certificate (mutual TLS)                                                                                                                 |
| `sasl`              | How it signs in: `plain`, `scram-sha-256` or `scram-sha-512`. Without it, it doesn't sign in                                                                                                                                  |
| `user`, `password`  | Its credentials, for `sasl`                                                                                                                                                                                                   |

- **Checked when the service starts.** `sasl` needs `user` and `password`, and they need `sasl`; `sslCa` needs `verify`; `sslCert` and `sslKey` go together, and need `ssl`. A mistake stops the service from starting, with an error that names the setting.
- **Secrets** (CONN-004, NFR-002). `password` and `sslKey`, like every setting, come from the project's `Config`, which can read them with `%secret(...)%`, and appear in no log, error or event.
- **The authorities to trust.** librdkafka, the core of the client, does TLS with its own OpenSSL, which looks for the system's certificates, and an image may have none. Without `sslCa`, the connection trusts the authorities that Node.js trusts by default, `tls.getCACertificates('default')`: those it bundles, and those that `NODE_EXTRA_CA_CERTS` or `--use-system-ca` add. So a cluster with a certificate of a public authority, such as a cloud provider's, works the same in the image as on a laptop. librdkafka takes them as `ssl.ca.pem`, as phase 1 checked.
- **Other ways of signing in** are open questions: OAUTHBEARER with OpenID Connect, which librdkafka supports through settings alone, and the IAM of Amazon MSK. Kerberos (GSSAPI) isn't in the client's prebuilt binaries.
- **What isn't offered**: librdkafka's hundreds of settings, which a map of them would let a script give. They would be checked by nothing before the service starts, and would tie every script to one client. A setting that services need is added by name, with its check and its unit.

## 14. Formats

| Format   | Read                                                                                                                               | Written                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `json`   | Its UTF-8 text, as JSON. A message whose text isn't JSON is rejected, with the reason `format`. An empty value, or none, is `null` | Any JSON data; `null` sends no value   |
| `text`   | Its UTF-8 text. A message whose bytes aren't UTF-8 is rejected                                                                     | A text                                 |
| `base64` | Its bytes, in Base64                                                                                                               | A text in Base64, whose bytes are sent |

- **A value's default is `json`**, which most events are written in. A key's is `text`, which most keys are, such as an order's id.
- **Numbers in JSON** become JavaScript's numbers, as an HTTP request's body does: an integer beyond 2^53 is rounded. A producer that sends such ids should send them as text.
- **What can't be written**, such as `undefined`, or a number that isn't finite, fails the step with `KAFKA_INVALID_REQUEST`.
- **Schema registries**, for Avro, Protobuf and JSON Schema, are an open question.

## 15. Tracing and metrics

The components record what [the OpenTelemetry proposal](opentelemetry.md) asks of listeners and connectors (OBS-003, OBS-004), with the names of OpenTelemetry's conventions for messaging, which are still in development:

- **A span for each message the listener handles**, named `process {topic}`, of kind `consumer`. Its parent is the trace the message carries in its `traceparent` and `tracestate` headers, if it carries one, so that the trace of the service that sent it goes on, as a request's does over HTTP; the conventions allow this for a span of one message. Its attributes are `messaging.system` (`kafka`), `messaging.operation.name` and `messaging.operation.type` (`process`), `messaging.destination.name`, `messaging.destination.partition.id`, `messaging.kafka.offset`, `messaging.consumer.group.name`, `messaging.message.body.size`, `tessere.route.id`, `tessere.session.id` and `tessere.outcome`, and `error.type` for one that failed. Not the key, which is data, and often a customer's id ([section 11 of the OpenTelemetry proposal](opentelemetry.md#11-safety-privacy-and-testing)). Each run of the message's workflow or agent, retries included, is a child of it. A skipped message makes no span.
- **A span for each send**, named `send {topic}`, of kind `producer`, with `messaging.system`, `messaging.operation.name` and `messaging.operation.type` (`send`), `messaging.destination.name`, `messaging.destination.partition.id`, `messaging.batch.message_count` for several messages, and `error.type`. The connector writes the current trace into each message's `traceparent` and `tracestate` headers, so that its reader's trace goes on from it. A dead-letter send is such a span, beneath the span of its message.
- **Metrics.** The listener records `messaging.process.duration`, a histogram in seconds, for each message it handles, with `messaging.system`, `messaging.destination.name`, `messaging.consumer.group.name`, `tessere.route.id`, `tessere.outcome`, `error.type` and `tessere.component.id`. The connector records `messaging.client.operation.duration`, a histogram in seconds, and `messaging.client.sent.messages`, a counter, for each send, with `messaging.operation.name`, `messaging.destination.name`, `error.type` and `tessere.component.id`. All three are in development in the conventions. Consumer lag is an open question.

## 16. Testing scripts

`tessere test` sends a listener one event, without starting it ([Testing a listener](../testing.md#testing-a-listener)). A `KafkaListener`'s event is one message:

| Key                                | Value                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `topic`                            | Required: one of its routes' topics                                                                          |
| `key`                              | The key, as text; or `keyBytes`, its bytes in Base64                                                         |
| `value`                            | The value: a text is sent as its UTF-8 bytes, and anything else as its JSON; or `bytes`, its bytes in Base64 |
| `headers`                          | Names and texts, or lists of texts                                                                           |
| `partition`, `offset`, `timestamp` | What the run reads as these: 0, 0 and now if left out                                                        |
| `attempt`                          | Which attempt of the message this is, from 1                                                                 |

The reply says what the listener did with the message, and what it would do next:

| Key          | Value                                                                           |
| ------------ | ------------------------------------------------------------------------------- |
| `route`      | The route that took it; none for a message skipped                              |
| `outcome`    | `completed`, `skipped`, `rejected` or `failed`                                  |
| `action`     | What the listener does next: `commit`, `retry`, `stop`, `skip` or `dead-letter` |
| `delay`      | For `retry`, milliseconds before the next attempt                               |
| `deadLetter` | For `dead-letter`, the topic                                                    |
| `result`     | For `completed`, the result of its workflow or agent                            |

```text
TestSuite
  // What the Config of section 2 reads without a default. Only the
  // listener's settings read it, so any value does.
  env
    KAFKA_USER = "unused"
    KAFKA_PASSWORD = "unused"

  Test(a-placed-order-is-fulfilled)
    Mocks
      Workflow(@fulfil-order)
        Call
          params
            orderId = "o-7"
            items
              - sku = "tea"
                quantity = 2
          result
            status = "fulfilled"

    Listener(@shop-events)
      event
        topic = "shop.orders"
        key = "o-7"
        headers
          type = "OrderPlaced"
        value
          orderId = "o-7"
          items
            - sku = "tea"
              quantity = 2

    Expect
      reply
        route = "new-orders"
        outcome = "completed"
        action = "commit"

  Test(an-order-that-isnt-json-is-parked)
    Listener(@shop-events)
      event
        topic = "shop.orders"
        headers
          type = "OrderPlaced"
        value = "not json"

    Expect
      reply
        route = "new-orders"
        outcome = "rejected"
        action = "dead-letter"
        deadLetter = "shop.orders.dead"
```

- **One attempt.** A test runs the message once, and tells what the listener would do next, rather than wait for retries, so that a test of a route with the default `retry` ends. `attempt` lets a test check what happens after the last retry: with `retryCount = 3`, a message whose run fails on its fourth attempt is given up.
- **Nothing is sent or committed**, so a test needs no broker. The reply names the dead-letter topic instead.
- **A `KafkaConnector` is mocked** as any connector is ([Mocking a connector](../testing.md#mocking-a-connector)): a `Call`'s `request` is matched against the step's `options`, and its `response` is what the step stores, `{ topic, partition, offset, messages }`, or its `error`, with a code such as `KAFKA_UNKNOWN_TOPIC`.

## 17. How it works

```
             @tessere/kafka                @tessere/listener-kafka
librdkafka ──> KafkaConsumer ──messages──> KafkaListener ──> a queue for each partition ──execute({ message })──> Route ──> Workflow or Agent
           <──              <──commits───                                                                                       │
                                                  │ dead letters                                                          ConnectorStep
                                                  ▼                                                                             │
librdkafka <── KafkaProducer <──────────────────────────────────────────────── KafkaConnector (@tessere/connector-kafka) <──────┘
```

- **`@tessere/kafka`** holds what both components need, and nothing of routes, retries or dead letters, which are the listener's:
  - `KafkaConnection` checks the settings of section 13 and turns them into the client's, so that the listener and the connector connect alike.
  - `KafkaProducer` is an idempotent producer with a timeout for each send, which checks that a topic exists the first time it sends to it.
  - `KafkaConsumer` is a member of a group that commits only what it is told to, reports the partitions it gets and loses, waits for the listener before it lets partitions go, and pauses and resumes partitions.
  - `Formats` reads and writes keys, values and headers (section 14).
  - `KafkaError` gives the codes of section 12, from librdkafka's errors, without their data.
  - librdkafka's own records, of warnings and errors, go to the system log through `ILogger`.
- **The listener hands each message to the queue of its partition** and returns to the client at once, rather than handle the message while the client waits for it. The client then keeps reading and keeps the group informed however long a run takes. Otherwise librdkafka would take a member that doesn't come back to it within `max.poll.interval.ms`, five minutes by default, for dead, and move its partitions while their runs are still going, to be handled again elsewhere. Retries are the listener's timers, not the client's.
- **The client is loaded when it is first needed**, when a listener starts or a connector is built, never when a package is imported. A distribution that wires the Kafka components then runs on a platform where the client couldn't be installed, and fails only when a script uses them (section 18). The packages' published types name none of the client's, as the packaging check needs: it installs the packages without their install scripts, imports each one, and type-checks them without Node's types.
- **Unit tests** (NFR-017) are written at three levels:
  - `@tessere/kafka`'s tests run the real client against a Kafka that runs in the test: librdkafka's mock cluster, for tests (`test.mock.num.brokers`), whose brokers listen on local ports. A producer started with it gives the brokers' address in a log line, and a test's other clients connect there. The tests show what the client sends, and what `@tessere/kafka` makes of the answers: commits, rebalances, and the errors of section 12. The mock cluster creates a topic when a record is first sent to it, with four partitions, and times out on the admin API's calls, so the tests create their topics by sending to them, and the producer asks about a topic with the callback API's `getMetadata`. A member that joins takes about three seconds, and one that takes over the partitions of another needs a short session timeout.
  - The listener's and the connector's tests stand in for `@tessere/kafka`, so that they can script a rebalance in the middle of a run, a commit that fails, or a dead-letter send that fails, quickly and without a broker.
- **Phase 1 checked** what the client's documentation doesn't say:
  - the native module loads in Jest, in every test file of a run;
  - an install without scripts leaves the client without its binary, and `npm rebuild` adds it afterwards, once the script is allowed (section 18);
  - the binary needs only `libc`, `libstdc++`, `libm`, `libgcc_s` and `libpthread` of the system, which `node:24-slim` has: it has OpenSSL, zlib, zstd and libcurl built in;
  - librdkafka trusts a CA given as PEM, and Node's authorities, as section 13 says;
  - the KafkaJS-style API waits for an asynchronous rebalance callback before it lets partitions go;
  - pausing a partition and resuming it goes on from the message after the last one the client gave, so that nothing it had fetched is lost or given twice.
- **What the client's APIs are used for.** The consumer uses the KafkaJS-style API. The producer uses the callback API, whose delivery reports give each record's partition and offset, and whose `partitioner` can be set, to `murmur2_random`.

## 18. What a native client costs

The client is librdkafka, the C client on which most Kafka clients outside Java are built, behind an API modeled on KafkaJS's. It covers the protocol: idempotence and transactions, every compression codec, OAUTHBEARER with OpenID Connect, KIP-848's group protocol, and, through a package of its own, Confluent's schema registry. Confluent maintains it, and version 1.11.0, of November 2026, bundles librdkafka 2.16.0. Its core is native code, built for each platform, which nothing else in Tessere is, and which costs this:

- **An optional dependency.** Installing the client downloads a prebuilt binary for the platform from the client's releases on GitHub (`node-pre-gyp install --fallback-to-build`), and builds librdkafka from source where there is none, which needs Python and a C++20 compiler. Prebuilt binaries exist for Node.js 18 to 24, on Linux for x64 and arm64, with glibc or musl, on macOS for arm64, and on Windows for x64. As an ordinary dependency, a build that failed would fail the installation of the Standard Distribution, Kafka or not. So `@tessere/kafka` depends on the client as an optional dependency: where it can't be installed, npm leaves it out, and the Kafka types fail when the service starts, with an error that says the client isn't installed for this platform. Nothing else is affected.
- **The image.** The image installs the distribution without its dependencies' install scripts (`--ignore-scripts`), which leaves the client without its binary. Running every dependency's scripts would undo what that guards against. Instead, a component names in its `package.json` the packages whose install scripts must run, as `"tessere": { "installScripts": ["@confluentinc/kafka-javascript"] }`, and the image's Dockerfile, after installing, runs `npm rebuild` for exactly the packages that the installed components name. The Dockerfile stays the same for every distribution, so a custom distribution that wires the Kafka components gets the binary too. `npm run test:image` checks that the client loads in the image, which is built for `linux/amd64` and `linux/arm64` (RT-005), for both of which a prebuilt binary exists.
- **npm's approval of install scripts.** npm 12 runs a package's install script only when it is allowed: in a project, by `allowScripts` in its `package.json`, which `npm install-scripts approve` writes; for a global install, by `--allow-scripts`, or the configuration's `allow-scripts`. npm 11, which Node.js 24 comes with, runs the script, and warns that it isn't allowed. So the User Guide installs the Standard Distribution with `npm install -g @tessere/tessere --allow-scripts=@confluentinc/kafka-javascript`, which both versions take, and the error of a client that can't be loaded says how to run its script later. The image's Dockerfile writes an `allowScripts` for the packages it rebuilds.
- **Installing the repository.** The root `package.json` allows the client's script, so `npm ci` downloads the binary, in CI as on a developer's machine. An install that doesn't run scripts, or can't reach GitHub, such as one in an agent's sandbox, leaves it out. Then `@tessere/kafka`'s tests that run the client fail, with the error that says how to run its script. They aren't skipped (NFR-017), and `AGENTS.md` and `CONTRIBUTING.md` say what to do. The listener's and the connector's tests don't load the client, so they run anywhere.
- **The lockfile** gains the client and what installs it, changed with the npm version of `packageManager`, as `AGENTS.md` asks.
- **Size and licences.** The image grows by the binary, about 14 MB. The client is under the MIT licence, and librdkafka under the BSD 2-clause licence, which GPL-3.0 code may use. The client's package holds their licences, and librdkafka's `LICENSES.txt`, of the code it bundles, which the image keeps. The binary also has OpenSSL (Apache-2.0), zlib, zstd (BSD) and libcurl (curl's licence) built in, whose licences GPL-3.0 code may use too, but whose texts the package doesn't hold: an open question (section 22).

## 19. Changes to existing packages

| Package                    | Change                                                                                                                                                                                                                             | Files                                                                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/kafka`           | New                                                                                                                                                                                                                                | `packages/components/kafka`                                                                                                                                                                                    |
| `@tessere/connector-kafka` | Implemented, in place of its scaffold, on `@tessere/kafka`                                                                                                                                                                         | `packages/components/connector-kafka`                                                                                                                                                                          |
| `@tessere/listener-kafka`  | Implemented, in place of its scaffold, on `@tessere/kafka`                                                                                                                                                                         | `packages/components/listener-kafka`                                                                                                                                                                           |
| `@tessere/tessere`         | The Standard Distribution includes both, and its image runs the install scripts its components name                                                                                                                                | `services.yaml`, `package.json`, `tsconfig.json`, `Dockerfile`                                                                                                                                                 |
| `@tessere/distro`          | The Dockerfile that `tessere-distro init` writes, which is the Standard Distribution's                                                                                                                                             | `src/Templates.ts`                                                                                                                                                                                             |
| `@tessere/qa`              | An end-to-end test of both, on librdkafka's mock cluster (NFR-019)                                                                                                                                                                 | `services.yaml`, `package.json`, `tsconfig.json`, `src/Kafka.test.ts`                                                                                                                                          |
| `@tessere/dsl`             | A mock of a workflow whose call gives an `error` isn't asked for the properties of its `Result`, which the listener's tests needed                                                                                                 | `src/Validator.ts`                                                                                                                                                                                             |
| The repository             | `@tessere/kafka` among the root's references, the lockfile, the client's install script allowed, a check of the image, and what to do without the client's binary                                                                  | `tsconfig.json`, `package.json`, `package-lock.json`, `scripts/test-image.mjs`, `AGENTS.md`, `CONTRIBUTING.md`                                                                                                 |
| Examples                   | `hello-kafka`, which exists already (section 10), moves to the Standard Distribution, without the `services.yaml` it validates on until then, and gains tests of its listener; the extended example uses every feature, with tests | `examples/hello-kafka`, `examples/extended`                                                                                                                                                                    |
| Documentation              | The Reference, the User Guide, in place of its "Not available yet", Testing, the Internals, Building a distribution, the tutorial's list of what to read next, the components' install scripts, and the logger SPEC's events       | `docs/reference.md`, `docs/user-guide.md`, `docs/testing.md`, `docs/internals.md`, `docs/distro.md`, `docs/tutorial.md`, `docs/README.md`, `packages/components/SPEC.md`, `packages/components/logger/SPEC.md` |

The scaffolds' manifests were drafted from this proposal before the components were implemented. Against their first drafts:

- The listener's `Route` makes its call itself, as a schedule does, rather than through a `Handler`.
- The route's `fromBeginning` becomes the listener's `startFrom`, since where a group starts is the group's, for all its topics.
- The listener's `Routes` are tried as a responder's are (`firstMatch`, per topic), so that `tessere validate` reports a route that can never take a message.
- The connector declares its request and its response, in place of the scaffold's empty request.
- Both take `$events` and `$telemetry` beside `@Logger`, as the other components do, and declare their events. The listener declares what a test sends it (`inject`).

If [the release proposal](release.md#10-packages-that-arent-ready) is accepted first, the two components stay private until the release that implements them, as it says.

## 20. Alternatives considered

- **`@platformatic/kafka`**, a client written in TypeScript, without native code: Apache-2.0, at 2.20 in November 2026, for Kafka 3.5 to 4.2. It would need none of section 18, since it decompresses with Node's own zlib and with WebAssembly. But it is younger, and its default partitioner doesn't put a key where Java's does, which a producer has to correct. librdkafka's maturity, Confluent's support of the whole protocol, and its schema registry's client were preferred.
- **KafkaJS**, the most used client in JavaScript, has had no release in over two years, and needs plugins for Snappy, LZ4 and ZSTD.
- **`node-rdkafka`**, from which Confluent's client grew, is native too, with only a callback API.
- **Running every install script in the image**, as the Dockerfile's comment suggests for a dependency that needs one. Simpler, but it would run the scripts of every package of the distribution, which is what `--ignore-scripts` guards against.
- **The client as an ordinary dependency.** A platform without a binary, and without a compiler, couldn't install the Standard Distribution at all.
- **Handling a message inside the client's `eachMessage`**, with its concurrency, `partitionsConsumedConcurrently`. Less code, but a run that took longer than `max.poll.interval.ms` would take the member out of its group, and a retry that waits would hold up the client.
- **Retrying by pausing a partition and seeking back**, so that the client delivers a failed message again later. It keeps the client free too, but each attempt would be a new delivery, in a new execution, and the listener would have to remember the attempts between them.
- **Retry topics**, as Spring Kafka's `@RetryableTopic` has them: a failed message goes to a topic of its own, which is read later, so that its partition goes on. But the order of a key is lost at every failure, and each route would need a topic for each delay.
- **Skipping a message after its retries, by default**, as Spring Kafka does. The partition goes on, but the message is lost unless someone replays it, and the default should lose nothing.
- **A dead-letter topic on every route.** Nothing would wait or be lost, but every topic would need a second one, made and permitted, even to try the listener out.
- **At most once**, committing a message before handling it. Nothing would be handled twice, but a crash would lose what was in progress.
- **Committing on a timer**, whatever has been handled, as the client does by default. A crash would lose the messages committed but not yet handled.
- **A block for each topic**, with its format and its failure handling, and its routes inside it. It would say once what the routes of a topic share, but most topics have one route, which would then be three blocks deep.
- **The listener on the connector**, as the filesystem listener uses the filesystem connector's sandbox. One package fewer, but the connector would export a consumer it doesn't use, and the client's tests would be split over two packages, each needing a broker.
- **The trace of the producer as a link** of the listener's span, rather than its parent, as the conventions recommend for spans of several messages. For one message, a parent keeps the trace whole, as over HTTP.
- **A map of librdkafka's settings** (section 13), and **`enabled` on a route** (section 4).

## 21. Phases

| Phase                        | Contents                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The client                | `@tessere/kafka`: the connection, the producer and the consumer, formats and errors, with their tests; the checks of section 17                                                                                                                                                                                |
| 2. The connector             | `KafkaConnector`, with its tests                                                                                                                                                                                                                                                                               |
| 3. The listener              | `KafkaListener`, its routes and calls, the queues of its partitions, retries and dead letters, with their tests                                                                                                                                                                                                |
| 4. Distribution and examples | The Standard Distribution includes both, and its image runs the install scripts its components name; `examples/hello-kafka` on the Standard Distribution, with tests of its listener; the extended example; the Reference, the User Guide, Testing, the Internals, Building a distribution and the logger SPEC |
| Later                        | Section 22                                                                                                                                                                                                                                                                                                     |

Phases 1 to 4 are implemented. `npm run test:image`, which needs Docker, checks that the client loads in the image.

## 22. Open questions

- **The notices of the binary's libraries.** The client's binary has OpenSSL, zlib, zstd and libcurl built in, whose licence texts its package doesn't hold (section 18). An image that is handed on may need to carry them: where should they come from, and where in the image should they go?
- **Schema registries.** Avro, Protobuf and JSON Schema through Confluent's schema registry, as formats of a route and of a step, with the registry in the settings. `@confluentinc/schemaregistry`, MIT, from the client's own project, reads and writes them; its link with the client is marked experimental.
- **Other ways of signing in.** OAUTHBEARER with OpenID Connect, which librdkafka supports through settings (`sasl.oauthbearer.method` `oidc`); the IAM of Amazon MSK, whose tokens are signed with AWS credentials, through the client's token callback; and Kerberos, which needs librdkafka built with it.
- **Exactly once.** Kafka's transactions commit a message's offset with the messages its workflow sends, so that a message counts once whatever fails. The listener and the connector would have to share a transaction for a run, such as through a value of the run's scope (EXC-006), and the other effects of a workflow, such as a database's, still couldn't be rolled back with it.
- **Replies.** A route that sends its workflow's result to a topic, such as the one a message's `reply-to` header names, as some services expect of a request over Kafka. Until then, a workflow sends it with the connector, given the topic as a parameter.
- **Ordering by key**, so that the messages of different keys in one partition run at the same time, with commits that move only past messages whose handling has ended.
- **Topics by pattern**, such as every topic whose name starts with `shop.`, which librdkafka can subscribe to.
- **Consumer lag**, as a metric of the listener, from librdkafka's statistics: how far behind its partitions are.
- **Health** (CONN-006) and readiness (RT-006): a connector that can't reach its brokers, and a listener that hasn't joined its group.
- **End-to-end tests** against Kafka itself, which could run `examples/hello-kafka` with its Compose file in a job of CI that has Docker, as `test:image` does.
- **Static membership** (`group.instance.id`), so that an instance that restarts within `sessionTimeout` keeps its partitions, without a rebalance. Each worker of each instance needs an id of its own.
- **Starting at a time**, such as from the messages of the last hour, for a new group.
- **Failure handling for the whole listener**, so that a listener of many routes gives it once.
- **Keys in other forms**, such as Avro keys, which `base64` passes on as bytes today.
- **A long wait.** With `retry`, a message holds its partition for as long as the system its workflow needs is down. Should the listener escalate after a time, such as with an event of a higher level?

## 23. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `KAF-`, is added to the SPEC of `@tessere/kafka`: the connection's settings and their rules, the authorities it trusts, the formats, the failures with their codes and what their messages leave out, and how the client is installed and loaded. These are shared by both components, so they are specified once. `@tessere/openapi`, by contrast, leaves its behavior to the components that use it.
- A new section of requirements, `LKAF-`, is added to the [listener-kafka SPEC](../../packages/components/listener-kafka/SPEC.md):
  - routes, matching and skipped messages, and the `message` value;
  - at-least-once delivery and commits;
  - outcomes, `onFailure`, retries and dead letters, with their headers;
  - order and `concurrency`; groups, rebalances and `workers: all`;
  - starting, stopping and draining;
  - testing with `inject`, and the events;
  - its debug point (CORE-011, DBG-011): each message a route takes, before its workflow starts, exposing `message` and the mapped parameters.
- A new section of requirements, `CKAF-`, is added to the [connector-kafka SPEC](../../packages/components/connector-kafka/SPEC.md):
  - the request (proposed CONN-008) and what a step stores;
  - idempotence, partitioning, and topics that don't exist;
  - the timeout and retries; starting and closing;
  - the events;
  - its debug points: before each send, exposing the request, and after, exposing what the step stores or the error.
- LSN-006 names `KafkaListener` among the Standard Distribution's listeners, and CONN-007 `KafkaConnector` among its connectors. The roadmap's P4 notes them, and section 1.4 lists `@tessere/kafka`.
- RSP-001 asks for result mappings of the routes of a listener whose protocol answers. A Kafka route has nothing to answer, as a schedule and a watcher have nothing either.
- LSN-004 says that a listener whose protocol has nobody to answer leaves an event that no route takes, and logs it.
- Section 3.4 gains a lifecycle requirement for listeners whose work a group shares: when the group takes part of it away, a listener finishes or gives up what is in progress there within its drain timeout, before it lets that part go.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds both components' events, and DSL-092's table of what expressions read adds `message`.
- Appendix B's propagation adds Kafka: the listener reads `traceparent` and `tracestate` from a message's headers, and the connector writes them.
- Section 5.2 says that a distribution's image runs the install scripts only of the packages its components name, and the [distro SPEC](../../packages/distro/SPEC.md) says how a component names them.
- Appendix C notes that TLS keys and SASL passwords are secrets, and what a dead-letter message's headers hold.
- The open questions of section 22 become open questions of the specification.

The requirements get their ids then, since ids are never reused.
