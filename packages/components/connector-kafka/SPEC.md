# @tessere/connector-kafka specification

This document specifies the Kafka connector, which sends messages to Kafka topics for the steps that use it. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the Kafka proposal](../../../docs/proposals/kafka.md), a draft, with the Kafka listener's and that of [`@tessere/kafka`](../kafka/SPEC.md), which both build on. Its requirements get ids, under the prefix `CKAF-`, when it is accepted; until then, this document describes what is implemented.

## 1. Manifest

| Script type      | Export           | Kind        | Constructed as                                                                             |
| ---------------- | ---------------- | ----------- | ------------------------------------------------------------------------------------------ |
| `KafkaConnector` | `KafkaConnector` | `connector` | `(id, Config, @Logger, $events, { description, telemetry: $telemetry })`, then `connect()` |

Its `Config` holds the connection settings of `@tessere/kafka`, `brokers`, which is required, `ssl`, `sslCa`, `sslCert`, `sslKey`, `sasl`, `user` and `password`, and `clientId`, `compression` (`none`), `timeout` (30000 milliseconds) and `verify` (true), each an expression evaluated at instantiation. Its manifest declares the request a `ConnectorStep` gives it in `options` (CONN-008): `topic`, which is required, `key`, `value`, `headers`, `partition`, `format` (`json`), `keyFormat` (`text`) and `messages`, each a run-time expression, with exactly one of `value` and `messages`. It declares its `response` too, which a test's mock of it is checked against (TEST-009): `topic`, `partition` and `offset`, which are required, and `messages`.

## 2. Behavior

- **Building.** The constructor checks the connection with `kafkaConnection`, writes its warnings, such as a password sent unencrypted, to the system log, and makes its producer, with `clientId`, the connector's id by default, `compression` and `timeout`. It connects nothing.
- **Connecting.** `connect`, which the builder calls when the service starts, connects and signs in, within `timeout`, so that a broker that can't be reached, or credentials Kafka refuses, stop the start, naming the connector. With `verify = false`, it does nothing, and the first step connects.
- **`do(request)`**, for a `ConnectorStep` (CORE-007). A request that isn't one the connector can send fails with `KAFKA_INVALID_REQUEST` before anything is sent: no topic; a format it doesn't know; both or neither of `value` and `messages`; `messages` that aren't a list of at least one object with a `value`; a `key`, `headers` or `partition` beside `messages`; a partition that isn't a whole number, 0 or more; and a key, a value or a header that its format can't write (`writeBytes`, `writeHeaders`), named by where it is, such as `messages.2.key`. The connector then sends each message as a record of its own, all at once, with its producer, which checks first that the topic exists, and stores `{ topic, partition, offset, messages }`: the partition and offset of the first record, and those of each, in order.
- **Delivery.** The producer is idempotent, with `acks=all`, and partitions by key as Kafka's Java client does (`@tessere/kafka`). Its timeout is `timeout` (CONN-002). The client tries a record again within it, which can't write it twice; the connector never tries a step again (CONN-003), since after `KAFKA_TIMEOUT` whether Kafka has the record isn't known.
- **Failures** throw a `KafkaError`, with its `code`, librdkafka's name for the error, as `kafkaError`, and a message that names the connector and the topic, never a key, a value, a header or a setting. Anything else that fails is `KAFKA_ERROR`, with its cause.
- **Closing** (CONN-005). `close` waits for the records being sent, for up to `timeout`, and disconnects.
- **Events**: `call.completed` (debug), with the topic, the first record's partition and offset, how many records the step sent, and the duration; and `call.failed` (warn), with the topic, the code, `kafkaError`, the error's message and the duration, as the manifest declares them. None holds a key, a value or a header.

## 3. Debugging

The connector reports no debug points of its own (DBG-011): its calls are reported by the code that makes them, a workflow's `ConnectorStep` (WF-040) and an agent's tools, as [section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging) gives connectors, so that it has them without code of its own. Each call runs in a frame named after the connector as scripts write it, such as `KafkaConnector(orders)`, which its `getType()` gives, with a point before the operation, `call`, exposing the `request`, and one after it, `response`, exposing the `response`, or the `error` of a call that failed. A script's `KafkaConnector`, of kind `connector`, takes no breakpoint: one on the step that calls it pauses before the step, and step into goes to the call. The connector masks nothing in what the points expose, since its manifest marks nothing `sensitive` (WF-024); the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002).

While an execution is paused at one of these points, the connector is not in the middle of an operation for it, since the points come before and after one: its producer stays connected to the brokers, and the other executions send through it as usual.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014). Both follow OpenTelemetry's conventions for messaging, which are still in development.

- **Each send** is in a span of kind `producer`, `send <topic>`, with `messaging.system` (`kafka`), `messaging.operation.name` and `messaging.operation.type` (`send`), `messaging.destination.name`, `messaging.destination.partition.id`, the first record's, and `messaging.batch.message_count` for more than one record. The span's trace goes on in each record, whose `traceparent` and `tracestate` headers take the place of any the step gives, so that a listener that reads it continues the trace. A send that fails fails the span with its code. A request the connector can't send fails before the span starts.
- **`messaging.client.operation.duration`**, a histogram of how long each send took, with `error.type` for one that failed, and **`messaging.client.sent.messages`**, a counter of the records Kafka has, both with `messaging.system`, `messaging.operation.name`, `messaging.destination.name` and `tessere.component.id`.

## Status

Implemented as above. The connector is tested with a stand-in for the producer of `@tessere/kafka`: its settings and their checks, connecting with and without `verify`, a message with its formats, its key, headers and partition, several messages, the trace in each, the duration and count of what it sent, each request it refuses before anything is sent, the codes of Kafka's failures, other failures, and closing. The producer is tested against librdkafka's mock cluster ([`@tessere/kafka`](../kafka/SPEC.md)), and the runtime runs the connector end to end in [`packages/qa`](../../qa/src/Kafka.test.ts), on that cluster (NFR-019), and, with `npm run test:systems kafka`, [against Kafka itself](../../qa/systems/Kafka.test.ts) (NFR-024). Not yet done: transactions, the Schema Registry's formats and health; see the [proposal's open questions](../../../docs/proposals/kafka.md#22-open-questions).
