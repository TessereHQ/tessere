# Proposal: the AMQP listener and connector

Status: draft, 2026-11-30. Its phases 1 to 4 are implemented (section 22): `@tessere/amqp`, the connector and the listener, which the Standard Distribution includes, and [examples/hello-amqp](../../examples/hello-amqp/index.tess), which runs on them. What implementing it found in the client is in section 19. The [listener-amqp](../../packages/components/listener-amqp/SPEC.md), [connector-amqp](../../packages/components/connector-amqp/SPEC.md) and [amqp](../../packages/components/amqp/SPEC.md) SPECs say what is implemented. Its unit tests run on brokers of their own, which the client serves; `npm run test:systems rabbitmq activemq` tests it against RabbitMQ and ActiveMQ Classic end to end (NFR-024). The specification's requirements wait for the proposal to be accepted (section 24).

This proposal lets services take part in messaging through brokers that speak [AMQP 1.0](https://docs.oasis-open.org/amqp/core/v1.0/os/amqp-core-overview-v1.0-os.html), such as [RabbitMQ](https://www.rabbitmq.com), [ActiveMQ Classic](https://activemq.apache.org/components/classic/) and [ActiveMQ Artemis](https://activemq.apache.org/components/artemis/). The two components are designed together, with a package they share, as the Kafka components are ([the Kafka proposal](kafka.md)):

- `@tessere/listener-amqp`, new, provides `AmqpListener`, which consumes messages from a broker's queues, and runs a workflow or agent for each.
- `@tessere/connector-amqp`, which held a scaffold, provides `AmqpConnector`, whose steps send messages to a broker's addresses: its queues, or RabbitMQ's exchanges.
- `@tessere/amqp`, new, holds what both need: the connection, the client, how a message's body becomes a value and back, and the failures.

They meet more of the SHOULD parts of LSN-006 and CONN-007, which ask the Standard Distribution for further listeners and connectors.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 24 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Which AMQP](#2-which-amqp)
3. [Consuming a queue](#3-consuming-a-queue)
4. [What a run reads](#4-what-a-run-reads)
5. [Routes](#5-routes)
6. [Settling messages](#6-settling-messages)
7. [When a message can't be handled](#7-when-a-message-cant-be-handled)
8. [Order and concurrency](#8-order-and-concurrency)
9. [Workers and instances](#9-workers-and-instances)
10. [The listener](#10-the-listener)
11. [Sending messages](#11-sending-messages)
12. [What a step gives and gets](#12-what-a-step-gives-and-gets)
13. [The connector](#13-the-connector)
14. [Connecting to a broker](#14-connecting-to-a-broker)
15. [Addresses](#15-addresses)
16. [Bodies and properties](#16-bodies-and-properties)
17. [Tracing and metrics](#17-tracing-and-metrics)
18. [Testing scripts](#18-testing-scripts)
19. [How it works](#19-how-it-works)
20. [Changes to existing packages](#20-changes-to-existing-packages)
21. [Alternatives considered](#21-alternatives-considered)
22. [Phases](#22-phases)
23. [Open questions](#23-open-questions)
24. [Accepting the proposal](#24-accepting-the-proposal)

## 1. Summary

An `AmqpListener` connects to a broker and reads the queues its routes name. For each message, the first route of its queue whose condition holds runs its workflow or agent, in an execution of its own, as the Kafka listener's routes do. The listener settles a message only once its handling has ended: it accepts a message whose run completed, and otherwise does as the route's `onFailure` says: it runs it again after a delay, hands it back to the broker, or rejects it, so that the broker dead-letters it. A message is never lost to the listener, but it can be handled twice, so workflows should be safe to repeat.

An `AmqpConnector` connects to a broker, and each step sends one message, or several, to an address: a queue, or an exchange with a routing key on RabbitMQ. A step completes once the broker has taken every message, and fails, with a code, when it refuses one, or routes it nowhere.

Both speak AMQP 1.0, the protocol that RabbitMQ, from version 4.0, ActiveMQ Classic and ActiveMQ Artemis all speak, through [rhea](https://github.com/amqp/rhea), a client in JavaScript without native code. A script names addresses as its broker does, so the same blocks work on each broker.

## 2. Which AMQP

"AMQP" names two protocols that have little in common but the name:

| Protocol   | What it is                                                                                                                                             | Brokers                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| AMQP 0-9-1 | RabbitMQ's original protocol, with exchanges, queues and bindings in the protocol itself. Never a standard                                             | RabbitMQ                                                                                                                    |
| AMQP 1.0   | An OASIS and ISO/IEC 19464 standard of transfers between peers, with credit, settlement and outcomes, which leaves what an address means to the broker | RabbitMQ, natively since 4.0, ActiveMQ Classic, ActiveMQ Artemis, Azure Service Bus, Solace, IBM MQ, Apache Qpid and others |

The components speak AMQP 1.0, since it is the one protocol that both RabbitMQ and ActiveMQ speak: ActiveMQ has never spoken 0-9-1. RabbitMQ has supported AMQP 1.0 natively since 4.0, of September 2024, with the same queues, exchanges and bindings as 0-9-1, and its documentation recommends it for new applications. RabbitMQ 4.4, of October 2026, is the current series.

What AMQP 1.0 leaves out, the components leave out too: it has no notion of exchanges, bindings or the declaration of queues, so the components declare nothing. Queues, exchanges, bindings and dead-letter targets are set up as each broker sets them up: on RabbitMQ with its definitions or policies, on ActiveMQ with its configuration, or created as they are used, where the broker does so. Declaring them is an open question (section 23), and so is AMQP 0-9-1, for RabbitMQ 3, whose community support has ended.

## 3. Consuming a queue

```text
Service
  name = "Fulfilment"

  Config
    amqp
      brokers = %env(AMQP_BROKERS, "localhost:5672")%
      user = %env(AMQP_USER, "shop")%
      password = %secret(AMQP_PASSWORD)%

  AmqpListener(fulfilment)
    Config
      brokers = {{ config.amqp.brokers }}
      user = {{ config.amqp.user }}
      password = {{ config.amqp.password }}

    Session
      correlationId = {{ message.correlationId }}

    Routes
      Route(placed)
        address = "/queues/shop.orders"
        condition = {{ message.subject === "OrderPlaced" }}
        onFailure = "reject"
        retryCount = 2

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

      Route(questions)
        address = "/queues/shop.questions"
        format = "text"

        Agent(@packaging-advisor)
          params
            item = {{ message.value }}
```

`/queues/shop.orders` is RabbitMQ's address of the queue `shop.orders`. On ActiveMQ Classic it is `queue://shop.orders`, and on ActiveMQ Artemis `shop.orders` (section 15). The messages of a queue are told apart here by their `subject`, which a publisher sets, and could be by any property.

## 4. What a run reads

Each message a route takes is handled in an execution of its own, with the message in scope as `message`:

| `message.`                                | Value                                                                                                                                     |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `address`                                 | The address its route reads                                                                                                               |
| `value`                                   | Its body, read as its route's `format` says (section 16); `null` for none                                                                 |
| `messageId`, `correlationId`              | Its message id and correlation id, as texts, or `null`                                                                                    |
| `subject`, `replyTo`, `to`, `contentType` | Its properties of these names, or `null`                                                                                                  |
| `properties`                              | Its application properties: an object of names and values, each a text, a number, a boolean or `null`                                     |
| `annotations`                             | Its message annotations, which the broker may add, such as RabbitMQ's `x-routing-key` and `x-exchange`, or Artemis's `x-opt-ORIG-ADDRESS` |
| `durable`, `priority`                     | Whether it is durable, and its priority                                                                                                   |
| `deliveryCount`                           | How many times a delivery of it failed before, as the broker counts it: 0 for the first                                                   |
| `creationTime`                            | When its publisher made it, ISO 8601 in UTC, or `null`                                                                                    |

`Session` reads `config` and `message`, and a route's `condition` and its call's `params` read `session` too. A run never sees the client's own objects (LSN-008), and AMQP's own types become values a script reads: a timestamp becomes a text in ISO 8601, a binary its Base64, a symbol a text, and a map an object with its keys as texts.

## 5. Routes

- **`address`** is the queue a route reads, as its broker names it (section 15). It is required, and may be an expression evaluated when the service starts.
- **The routes of an address** are tried in the order the script gives them, and the first whose `condition` holds takes a message (LSN-003). A route without a `condition` takes every message no route before it took, so `tessere validate` warns of a route after it that can never take one.
- **A message no route takes** is rejected (section 7), with `message.unmatched` at `warn`. AMQP has no way to leave a message in its queue for another consumer, as Kafka does: a message given back is delivered again, perhaps to the same listener. Rejected, it goes where the broker dead-letters the queue's messages, and is dropped where it doesn't.
- **Each route calls exactly one** `Workflow(@id)` or `Agent(@id)`, as a schedule or a watcher does.
- **The routes of an address read it alike**, with one `format`, since a message is read once, before a route takes it. A message that can't be read is rejected by the first route of its address.

## 6. Settling messages

In AMQP 1.0 a receiver settles each delivery with an outcome, and the broker acts on it:

| Outcome                     | The listener's use                                   | RabbitMQ                                                                                          | ActiveMQ Artemis                                                                             |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `accepted`                  | The run completed, or `skip` gave the message up     | Deletes it                                                                                        | Deletes it                                                                                   |
| `rejected`                  | It can't be handled as it is, or `reject` gave it up | Dead-letters it, if the queue has a dead-letter exchange; else drops it                           | Sends it to the address's dead-letter address, if it has one                                 |
| `modified`, delivery failed | `requeue`: hand it back, counting the failure        | Requeues it, and counts it: a quorum queue dead-letters it past its delivery limit, 20 by default | Requeues it, and counts it: past `max-delivery-attempts`, it goes to the dead-letter address |
| `released`                  | A message read ahead when the listener stops         | Requeues it, not as failed; up to 4.2, a quorum queue counts it towards its delivery limit too    | Requeues it, without counting                                                                |

- **At least once.** A message stays the listener's until it is settled: the broker gives it to no other consumer, and delivers it again if the connection is lost first. So a message is handled at least once: twice, after a crash, or after a connection lost while its run went on. Make the workflows safe to repeat, by keying what they do on `message.messageId`, or on an id the message holds.
- **Credit.** The listener tells the broker how many messages of each address it may send ahead: `prefetch`, 10 by default. It gives one more each time it settles one, so that it holds at most `prefetch` messages of an address at any time, however long their runs take.
- **A run that holds a message long** keeps it from others. RabbitMQ's quorum queues, from RabbitMQ 4.3, take a delivery back after their consumer timeout, 30 minutes by default, and deliver it again: the listener's settlement of it then reaches nothing, and the message is handled again.

## 7. When a message can't be handled

A message whose route took it ends in one of four outcomes, as with the Kafka listener: `completed`; `rejected`, when it can't be handled as it is, because its body can't be read in its format (`format`), its route's `condition` failed (`condition`), its `params` can't be mapped (`mapping`), or its workflow or agent refused them (`parameters`); `failed`, when its workflow or agent failed; and `requeued`, when it was handed back. A route's `onFailure` says what happens after a run fails:

| `onFailure`         | A run that fails                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retry`, by default | Runs again after `retryDelay`, then twice as long each time, up to `maxRetryDelay`, until it completes. The listener holds the message meanwhile        |
| `requeue`           | Is handed back to the broker at once, counting the failure, so that the broker's own redelivery, with its delays and its limit, decides what comes next |
| `reject`            | Runs again up to `retryCount` times, 3 by default, then is rejected, so that the broker dead-letters it                                                 |
| `skip`              | Runs again up to `retryCount` times, then is accepted: it is gone                                                                                       |

- **A rejected message is never run again.** It is settled as `rejected` at once, so that the broker dead-letters it, but with `skip`, which accepts it.
- **Dead letters are the broker's.** Unlike Kafka, a broker dead-letters messages itself, to a target the queue's configuration names, with what it knows of where each came from: RabbitMQ's `x-opt-deaths` annotation, Artemis's `x-opt-ORIG-ADDRESS`. So the listener sends nothing to a dead-letter address of its own. Why a message was given up is in the app log, in `message.rejected` or `message.failed`, which name it by its message id. A queue without a dead-letter target drops what is rejected, so the documentation recommends one for every queue a listener reads.
- **`retry` loses nothing**, and needs nothing of the broker, but holds the message meanwhile. **`requeue`** suits a broker whose redelivery is set up for it: Artemis's `redelivery-delay`, RabbitMQ 4.3's delayed retry of quorum queues. Without it, the broker delivers the message again at once.
- **A fault the script didn't cause**, such as an execution that can't be started, is written to the system log, and the message is handled again after its route's delays, whatever its `onFailure`, as with the Kafka listener.

## 8. Order and concurrency

- **Concurrency.** The listener handles up to `concurrency` messages at once, 10 by default, across its addresses.
- **Order.** A queue delivers its messages in order, but messages handled at once finish in any order, and a message that is retried lets the others pass it. A listener that must handle a queue's messages strictly in order sets `concurrency = 1` and `prefetch = 1`: each message then waits for the one before it, retries included.
- **The client never waits for a run.** Each message is handed to the listener's queue at once. A run that takes long never holds up the connection, whose heartbeats go on.

## 9. Workers and instances

A queue shares its messages between its consumers. So every listener of every worker and every instance of a service reads the same queues, and the broker gives each message to one of them: the manifest declares `workers: all`, and nothing needs turning off, unlike a schedule or a watched directory. A listener that must be the queue's only consumer, for strict order across instances, needs the broker's single active consumer (RabbitMQ's `x-single-active-consumer`, Artemis's exclusive queues), which is the queue's configuration.

## 10. The listener

| Setting                       | Default         | Meaning                                                                         |
| ----------------------------- | --------------- | ------------------------------------------------------------------------------- |
| The connection's              |                 | Section 14                                                                      |
| `prefetch`                    | `10`            | How many messages of each address the broker may send ahead of their settlement |
| `concurrency`                 | `10`            | How many messages it handles at the same time                                   |
| `drainTimeout`                | `10000`         | Milliseconds runs in progress get to finish when the service stops              |
| `enabled`                     | `true`          | Whether it consumes anything                                                    |
| A route's `address`           |                 | Required: the queue it reads                                                    |
| `condition`, `format`         |                 | Section 5, and `json`, `text` or `base64` (section 16)                          |
| `onFailure`                   | `retry`         | `retry`, `requeue`, `reject` or `skip` (section 7)                              |
| `retryDelay`, `maxRetryDelay` | `1000`, `60000` | Milliseconds                                                                    |
| `retryCount`                  | `3`             | For `reject` and `skip`                                                         |

- **Starting** (LSN-001). `start` connects, signs in, and attaches a receiver to each address. It resolves once the broker has attached them all, and fails, naming the listener and the address, when it can't: RabbitMQ refuses a queue that doesn't exist, and every broker one the user may not read.
- **The connection** is kept: when it is lost, the client connects again, with growing delays up to a minute, and attaches the receivers again. Messages whose runs were still going are delivered again by the broker, so their runs' settlements are dropped. The system log has each loss and recovery.
- **Stopping** (LSN-002). `stop` gives no more credit, releases the messages read ahead that haven't started, lets the runs in progress finish, for up to `drainTimeout`, settles them, and closes the connection.
- **Events**, none of which holds the body or a property, since those are the message's data. None is public:

| Event               | Level | When                                                       | Data                                                                                                    |
| ------------------- | ----- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The session mapping failed                                 | `address`, `messageId`, `error`                                                                         |
| `message.received`  | debug | A route took the message                                   | `route`, `address`, `messageId`, `deliveryCount`, `workflow` or `agent`                                 |
| `message.unmatched` | warn  | No route took it, and it was rejected                      | `address`, `messageId`                                                                                  |
| `message.completed` | info  | Its run completed, and it was accepted                     | `route`, `address`, `messageId`, `workflow` or `agent`, `attempts`, `duration`                          |
| `message.retried`   | warn  | Its run failed, and runs again after `delay`               | …, `reason`: `workflow`, `agent` or `internal`; `attempt`; `delay`                                      |
| `message.requeued`  | warn  | Its run failed, and it was handed back to the broker       | …, `reason`, `duration`                                                                                 |
| `message.rejected`  | error | It can't be handled as it is                               | …, `reason`: `format`, `condition`, `mapping` or `parameters`; `problems`; `action`: `reject` or `skip` |
| `message.failed`    | error | Its run failed for the last time, under `reject` or `skip` | …, `reason`, `attempts`, `action`, `duration`                                                           |

Each message ends in exactly one of `message.unmatched`, `message.completed`, `message.requeued`, `message.rejected` and `message.failed`, but for one still being retried when the service stops, which is released, and ends in none.

## 11. Sending messages

```text
AmqpConnector(shop-events)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}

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

`/exchanges/shop/order.placed` is RabbitMQ's address of the exchange `shop` with the routing key `order.placed`, which the exchange routes to the queues bound to it. On ActiveMQ, a step sends to a queue's address, as the listener reads it.

## 12. What a step gives and gets

The connector declares its request (CONN-008). Each field may be an expression evaluated when the step runs:

| Field                                 | Value                                                                                                                                                                   |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `address`                             | Required: where to send it, as the broker names it (section 15)                                                                                                         |
| `value`                               | The body, written as `format` says. Exactly one of `value` and `messages`                                                                                               |
| `format`, `contentType`               | `json`, the default, `text` or `base64` (section 16); and the content type to give, in place of the format's                                                            |
| `messageId`                           | Its message id: a new UUID if not given, so that a consumer can tell a message sent again                                                                               |
| `correlationId`, `subject`, `replyTo` | Its properties of these names                                                                                                                                           |
| `properties`                          | Its application properties: names and texts, numbers or booleans                                                                                                        |
| `annotations`                         | Its message annotations, each named `x-…`, such as `x-opt-delivery-time`, which Artemis, and RabbitMQ's quorum queues from RabbitMQ 4.4, use to deliver a message later |
| `durable`, `priority`, `ttl`          | Whether the broker keeps it on disk, `true` by default; its priority; and how many milliseconds it lives                                                                |
| `messages`                            | Several messages to the address, each with its own `value`, and its own `messageId`, `correlationId`, `subject` and `properties`                                        |

A step stores `{ address, messageId, messages }`: the message id of the first message, or the only one, and `messages`, a list of `{ messageId }`, one for each, in order. A step that sends several sends them on one link, at once, and fails if the broker doesn't take one of them, saying how many it took: they aren't a transaction, which RabbitMQ doesn't offer over AMQP 1.0.

## 13. The connector

| Setting          | Default | Meaning                                                                                      |
| ---------------- | ------- | -------------------------------------------------------------------------------------------- |
| The connection's |         | Section 14                                                                                   |
| `timeout`        | `30000` | Milliseconds that connecting, and each send, may take: until the broker settles each message |
| `verify`         | `true`  | Whether it connects and signs in when the service starts                                     |

- **Outcomes.** A step completes once the broker has accepted each message. A message it rejects fails the step with `AMQP_REJECTED`, and the broker's reason, such as RabbitMQ's `maxlen` for a full queue. One it releases, as RabbitMQ releases a message that no queue is bound for, fails it with `AMQP_RELEASED`: nobody would get it.
- **Not tried again.** The connector never sends a message again (CONN-003): after `AMQP_TIMEOUT`, or a connection lost before the outcome came, whether the broker has the message isn't known. A consumer that must not handle it twice can tell it by its `messageId`.
- **Links.** The connector keeps a link for each address it sends to, attached when a step first sends there, for up to 100 addresses: the one used longest ago is closed when another is needed. An address the broker refuses to attach, such as RabbitMQ's exchange that doesn't exist, fails the step with `AMQP_NOT_FOUND`.
- **Closing** (CONN-005) waits for the outcomes of what is being sent, for up to `timeout`, and closes the connection.
- **Events**: `call.completed` (debug), with `address`, `messageId`, `count` and `duration`; `call.failed` (warn), with `address`, `code`, `condition`, AMQP's name for the error, such as `amqp:not-found`, `error` and `duration`. None holds a body or a property.

The codes, which the listener's start shares:

| Code                   | When                                                                          |
| ---------------------- | ----------------------------------------------------------------------------- |
| `AMQP_INVALID_REQUEST` | The step's `options` aren't a request it can send. Nothing was sent           |
| `AMQP_NOT_FOUND`       | The address doesn't exist (`amqp:not-found`)                                  |
| `AMQP_NOT_AUTHORIZED`  | The user may not send there, or read there (`amqp:unauthorized-access`)       |
| `AMQP_AUTHENTICATION`  | The broker refused the user and password                                      |
| `AMQP_REJECTED`        | The broker rejected the message                                               |
| `AMQP_RELEASED`        | The broker didn't take the message: it routed it to no queue                  |
| `AMQP_TOO_LARGE`       | The message is larger than the link takes (`amqp:link:message-size-exceeded`) |
| `AMQP_CONNECTION`      | No broker could be reached, TLS failed, or the connection was lost            |
| `AMQP_TIMEOUT`         | No outcome within `timeout`: whether the broker has the message isn't known   |
| `AMQP_ERROR`           | Anything else, with AMQP's name for it                                        |

## 14. Connecting to a broker

Both components take the same settings:

| Setting                      | Value                                                                                                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brokers`                    | Required: the brokers, as `host:port`, a list or a text with commas between them. The client connects to the first it can reach, in turn, and to the next when it loses one |
| `ssl`                        | `disable`, the default; `require`, encrypted without checking the broker's certificate; or `verify`, which checks it and its host name, as for Kafka                        |
| `sslCa`, `sslCert`, `sslKey` | The authority to trust, in PEM, for `verify`, those Node.js trusts if not given; and the client's certificate and key, for brokers that know their clients by certificate   |
| `sasl`                       | `plain`, with `user` and `password`; `anonymous`; or `external`, by the client's certificate. `plain` if `user` is given, `anonymous` otherwise                             |
| `user`, `password`           | The user, and the password, from a secret                                                                                                                                   |
| `vhost`                      | RabbitMQ's virtual host, which the connection names as `vhost:<name>`. Without it, the broker's default                                                                     |

- **SASL is always used**, since RabbitMQ refuses a connection without it: `anonymous` is sent as SASL's `ANONYMOUS`. `plain` without `ssl` logs a warning, as for Kafka.
- **OAuth 2.0** tokens, which RabbitMQ takes as the password of `plain`, work as passwords. SCRAM, which the client doesn't offer, and Kerberos, are not offered.
- **The defaults for a container**: each connection names its component in the AMQP container id, `tessere-<listener or connector id>-<random>`, which the brokers' management pages show.

## 15. Addresses

What an address means is the broker's, so a script names addresses as its broker does:

| Broker           | To read a queue                        | To send                                                                                                                |
| ---------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| RabbitMQ 4       | `/queues/<queue>`, which must exist    | `/exchanges/<exchange>/<routing key>`, `/exchanges/<exchange>`, or `/queues/<queue>`. The exchange or queue must exist |
| ActiveMQ Classic | `queue://<queue>`, or the queue's name | `queue://<queue>` or `topic://<topic>`. Destinations are created as they are used                                      |
| ActiveMQ Artemis | The address's name, such as `orders`   | The address's name. Addresses and queues are created as they are used, where the address settings allow                |

- **RabbitMQ's names are percent-encoded** in an address: the routing key `order/123` is `/exchanges/shop/order%2F123`. The components send an address as the script gives it, so that it works on any broker.
- **An address can come from configuration**, as in `address = {{ config.amqp.orders }}`, so that one script runs on more than one broker.
- **Topics.** On ActiveMQ, a route that reads a topic, `topic://<topic>` or a multicast address, is a subscription that receives the messages sent while it is attached. Durable subscriptions are an open question.

## 16. Bodies and properties

An AMQP 1.0 message has a body of one of three kinds: data sections, which hold bytes; an AMQP value, of any of AMQP's types; or sequences of values. The connector writes data sections, which every broker hands on as they are, and RabbitMQ gives to AMQP 0-9-1 and MQTT consumers as the message's bytes:

| `format`        | Writes                                                                                  | Reads                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `json`, default | The value's JSON, in UTF-8, as a data section, with the content type `application/json` | Data sections as UTF-8 JSON. An AMQP value as it is, but a text, which is parsed, so that a JMS text message of JSON reads as its data |
| `text`          | A text, in UTF-8, with the content type `text/plain; charset=utf-8`                     | Data sections as UTF-8. An AMQP value that is a text                                                                                   |
| `base64`        | The bytes a text in Base64 holds, with the content type `application/octet-stream`      | Data sections, or an AMQP value that is binary, as Base64                                                                              |

- **What can't be read** gets the message rejected, with the reason `format`: bytes that aren't UTF-8, or JSON, and an AMQP value that isn't a text for `text`. A missing body is `null`.
- **A JMS consumer** on ActiveMQ sees a data section as a `BytesMessage`. A JMS text message, from a JMS producer, is an AMQP value that is a text, which `text` and `json` read.
- **Application properties** are written from texts, numbers and booleans: a whole number as a long, any other as a double. `null` leaves a property out. They are read as texts, numbers, booleans and `null`; a property of another type, such as a timestamp, as `annotations` are read (section 4).

## 17. Tracing and metrics

The components follow OpenTelemetry's conventions for messaging, which are still in development, as the Kafka components do:

- **The listener's span**, `process <address>`, of kind `consumer`, continues the trace its message carries: `traceparent` and `tracestate`, read from its message annotations, and else its application properties, as [the W3C's draft for AMQP](https://w3c.github.io/trace-context-amqp/) says. It has `messaging.system` `amqp`, `messaging.operation.name` and `type`, `messaging.destination.name`, the address, `messaging.message.id`, `messaging.message.conversation_id`, the correlation id, `messaging.message.body.size`, `tessere.route.id`, `tessere.session.id` and `tessere.outcome`.
- **The connector's span**, `send <address>`, of kind `producer`, writes its trace into each message's application properties, as `traceparent` and `tracestate`, which take the place of a step's own properties of those names. The draft asks for `traceparent` as a binary; it is written as a text, which every reader reads, and which a header of HTTP and Kafka carries.
- **Metrics**: `messaging.process.duration`, of the listener's messages, by route and outcome; `messaging.client.operation.duration` and `messaging.client.sent.messages`, of the connector's sends.

`messaging.system` is `amqp`, which isn't one of the conventions' well-known values: those name brokers, and the components don't know which broker they talk to.

## 18. Testing scripts

A test sends the listener one message, as with the Kafka listener, and gets what the listener did and would do next:

| `event`                                                                                                                                                                                                                 | `reply`                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `address`, one its routes read; `value`, as JSON, or as it is for a text, or `bytes`, in Base64; `contentType`, `messageId`, `correlationId`, `subject`, `properties`, `annotations`; and `deliveryCount` and `attempt` | `route`, `outcome`, `action`: `accept`, `retry` with its `delay`, `requeue` or `reject`; and the `result` |

Nothing is settled or sent, so no broker is needed. A mock of the connector answers its `request` with a `response` of `address`, `messageId` and `messages`, checked against what the connector declares.

## 19. How it works

- **`@tessere/amqp`** holds:
  - `amqpConnection`, which checks the settings of section 14;
  - `AmqpConnection`, one connection to the brokers, which signs in, connects again when it is lost, and closes;
  - `AmqpProducer`, which sends messages to an address on a link of its own, waits for credit, and gives each message's outcome, or fails, as section 13 says;
  - `AmqpConsumer`, which reads addresses with the credit their `prefetch` allows, and hands each delivery on, with a way to settle it with an outcome;
  - the formats of section 16, and the errors and codes of section 13.
- **rhea** does the protocol. The consumer gives credit itself, as messages are settled, rather than let rhea give it as messages arrive, which would let unsettled messages pile up without bound.
- **A connection lost** loses the deliveries in flight: rhea attaches the links again on a new connection, and the broker delivers again what wasn't settled. Each delivery has a signal, which is aborted with its connection, so that its settlement is dropped, rather than sent on the new one, and a retry that waits for it stops waiting. `AmqpProducer` fails each send whose outcome hadn't come, with `AMQP_CONNECTION`.
- **No native code.** rhea is JavaScript, under the Apache 2.0 licence, with one dependency, `debug`, under MIT, both of which GPL-3.0 code may use. It needs no install script, and works wherever Node.js does, unlike the Kafka client (section 18 of [the Kafka proposal](kafka.md#18-what-a-native-client-costs)).
- **Unit tests** (NFR-017) run rhea against a broker of the test's own: rhea is a server as much as a client, so each test of `@tessere/amqp` starts a small broker in its process, which keeps queues, hands their messages to receivers as their credit allows, records how each was settled, and refuses what a test asks it to, such as an address, a user or a message. The listener's and the connector's tests stand in for `@tessere/amqp`. `packages/qa` runs both end to end, with a broker of the test's own (NFR-019).

Implementing it found three things in rhea 3.0.5 that the package works around:

- **Settlements batched with the wrong outcome.** rhea writes the settlements of one turn of the event loop together, as ranges of consecutive deliveries, and gives the second delivery of a range the outcome of the first, whatever its own: a message that was rejected can be accepted, and lost. The consumer settles accepts together, and any other outcome alone, each batch in a turn of its own.
- **Links opened while the connection is down** are never attached, since rhea drops their attach. The producer and the consumer wait for the connection to be restored, for up to their timeout, before they open one.
- **A connection closed while a reconnect is due** would open again: closing it doesn't cancel the reconnect rhea scheduled. The connection turns reconnecting off, and cancels the one that is due, before it closes.

## 20. Changes to existing packages

| Package                           | Change                                                                                                                                                                                                                                                             | Files                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `@tessere/amqp`                   | New                                                                                                                                                                                                                                                                | `packages/components/amqp`                                                  |
| `@tessere/connector-amqp`         | Implemented, in place of its scaffold, on `@tessere/amqp`; its manifest redrafted                                                                                                                                                                                  | `packages/components/connector-amqp`                                        |
| `@tessere/listener-amqp`          | New                                                                                                                                                                                                                                                                | `packages/components/listener-amqp`                                         |
| `@tessere/tessere`, `@tessere/qa` | Both components, wired; an end-to-end test in `qa`                                                                                                                                                                                                                 | `services.yaml`, `package.json`, `tsconfig.json`, `src/Amqp.test.ts`        |
| The repository                    | The packages among the root's references, and the lockfile                                                                                                                                                                                                         | `tsconfig.json`, `package-lock.json`                                        |
| Examples                          | `examples/hello-amqp`, with a RabbitMQ and an ActiveMQ to run it on; the extended example                                                                                                                                                                          | `examples/hello-amqp`, `examples/extended`                                  |
| Documentation                     | The Reference, the User Guide, in place of its "Not available yet" for AMQP, Testing, the Internals, the tutorial's and the docs' lists, and the logger SPEC's events; the packages of the SPEC's 1.4 and of CONTRIBUTING, and the release proposal's placeholders | `docs/`, `packages/components/logger/SPEC.md`, `SPEC.md`, `CONTRIBUTING.md` |

## 21. Alternatives considered

- **AMQP 0-9-1, with [amqplib](https://github.com/amqp-node/amqplib)**, MIT, at 2.4 in November 2026, without dependencies. It is RabbitMQ's most used protocol, and declares exchanges, queues and bindings itself. But ActiveMQ doesn't speak it, so a service on ActiveMQ would have nothing, and RabbitMQ recommends AMQP 1.0 for new applications. It remains open as a second protocol of the same components (section 23).
- **[rhea-promise](https://github.com/amqp/rhea-promise)**, Apache-2.0, Azure's promises around rhea. It saves little: the components need their own handling of credit, settlement and reconnection, which it leaves to its user, and it adds a layer and `tslib`.
- **[rabbitmq-amqp-js-client](https://github.com/coders51/rabbitmq-amqp-js-client)**, ISC, at 1.0.0, a client for RabbitMQ's AMQP 1.0 in JavaScript, from coders51, on rhea. It declares RabbitMQ's queues and exchanges through RabbitMQ's management address, but works only with RabbitMQ, and depends on rhea from GitHub rather than from npm, which an install from npm's registry alone can't satisfy.
- **A dead-letter address of the listener's own**, to which it sends what it gives up, as the Kafka listener does. Brokers dead-letter messages themselves, where Kafka doesn't, with what they know of each message's queue. A second dead-letter path would leave operators two places to look.
- **Releasing a message no route takes**, so that another consumer can take it. A queue's consumers are alike, so the broker would deliver the message to the same listener again and again.
- **Addresses of the component's own**, such as `queue` and `exchange` with `routingKey`, mapped to each broker's form. They would need the components to know the broker, and to follow each broker's rules, which change: RabbitMQ 4 changed its address format. A script that names its broker's addresses works on any broker, now and later.
- **Letting the broker redeliver every failure** (`requeue` as the default). Without the broker's delays set up, a message that fails comes back at once, and fails again, as fast as the listener can take it.

## 22. Phases

| Phase                        | Contents                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1. The client                | `@tessere/amqp`: the connection, the sender and the receiver, formats and errors, with tests against a broker of their own  |
| 2. The connector             | `AmqpConnector`, with its tests                                                                                             |
| 3. The listener              | `AmqpListener`, its routes and calls, credit, settlement, retries, with its tests                                           |
| 4. Distribution and examples | The Standard Distribution includes both; `examples/hello-amqp`; the extended example; the documentation and the logger SPEC |
| Later                        | Section 23                                                                                                                  |

Phases 1 to 4 are implemented. No test runs against a real RabbitMQ or ActiveMQ yet: that is an open question (section 23).

## 23. Open questions

- **Declaring the topology.** Queues, exchanges and bindings declared by the script, through RabbitMQ's management address over AMQP 1.0, or ActiveMQ's configuration. Today they are the broker's configuration.
- **AMQP 0-9-1**, for RabbitMQ 3, and for what RabbitMQ offers only over it, as a `protocol` setting of the same components.
- **Request and reply**: a step that waits for a reply on a temporary queue, with `replyTo` and `correlationId`.
- **RabbitMQ's streams**, read from an offset, with filters, as a log rather than a queue.
- **Why, on the dead letter.** RabbitMQ's quorum queues take message annotations in the `modified` outcome, which could carry the reason a message was given up into the dead-letter queue.
- **Durable subscriptions** to ActiveMQ's topics, which need a stable container id and link name.
- **A format by content type**, that reads a body as its `contentType` says.
- **Health and readiness** (CONN-006, RT-006), from the connection's state.
- **End-to-end tests against real brokers.** Answered: `npm run test:systems rabbitmq activemq` runs them, with scripts of their own (NFR-018, NFR-024).

## 24. Accepting the proposal

Accepting it would add requirement sections to the SPECs of `@tessere/amqp` (`AMQP-`), `@tessere/listener-amqp` (`LAMQP-`) and `@tessere/connector-amqp` (`CAMQP-`), from sections 4 to 17; and add `@tessere/amqp` and `@tessere/listener-amqp` to the package table of 1.4. LSN-006 and CONN-007 would name the components among what the Standard Distribution includes. DSL-092's scopes gain `message` for the AMQP listener, as for Kafka's; Appendix B gains AMQP among the protocols that carry the trace, and the logger SPEC the components' events. The open questions of section 23 become open questions of the specification.
