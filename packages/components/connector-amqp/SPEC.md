# @tessere/connector-amqp specification

This document specifies the AMQP connector, which sends messages to brokers that speak AMQP 1.0, such as RabbitMQ and ActiveMQ, for the steps that use it. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the AMQP proposal](../../../docs/proposals/amqp.md), a draft, with the AMQP listener's and that of [`@tessere/amqp`](../amqp/SPEC.md), which both build on. Its requirements get ids, under the prefix `CAMQP-`, when it is accepted; until then, this document describes what is implemented.

## 1. Manifest

| Script type     | Export          | Kind        | Constructed as                                                                             |
| --------------- | --------------- | ----------- | ------------------------------------------------------------------------------------------ |
| `AmqpConnector` | `AmqpConnector` | `connector` | `(id, Config, @Logger, $events, { description, telemetry: $telemetry })`, then `connect()` |

Its `Config` holds the connection settings of `@tessere/amqp`, `brokers`, which is required, `ssl`, `sslCa`, `sslCert`, `sslKey`, `sasl`, `user`, `password` and `vhost`, and `timeout` (30000 milliseconds) and `verify` (true), each an expression evaluated at instantiation. Its manifest declares the request a `ConnectorStep` gives it in `options` (proposed CONN-008): `address`, which is required, `value`, `format` (`json`), `contentType`, `messageId`, `correlationId`, `subject`, `replyTo`, `properties`, `annotations`, `durable` (true), `priority` (0 to 255), `ttl` and `messages`, each a run-time expression, with exactly one of `value` and `messages`. It declares its `response` too, which a test's mock of it is checked against ([the draft proposal for testing scripts](../../../docs/proposals/testing.md)): `address` and `messageId`, which are required, and `messages`.

## 2. Behavior

- **Building.** The constructor checks the connection with `amqpConnection`, and a `timeout` that isn't a whole number, 1 or more, writes the connection's warnings, such as a password sent unencrypted, to the system log, and makes its producer, with `timeout`. It connects nothing.
- **Connecting.** `connect`, which the builder calls when the service starts, connects and signs in, within `timeout`, so that no broker it can reach, or a user the broker refuses, stops the start, naming the connector. With `verify = false`, it does nothing, and the first step connects.
- **`do(request)`**, for a `ConnectorStep` (CORE-007). A request that isn't one the connector can send fails with `AMQP_INVALID_REQUEST` before anything is sent: no address; a format it doesn't know; a `contentType` or `messageId` that isn't a text with something in it, or a `correlationId`, `subject` or `replyTo` that isn't a text; a `durable` that isn't a boolean; a `priority` that isn't a whole number from 0 to 255, or a `ttl` one, 1 or more; properties or annotations that aren't texts, finite numbers and booleans, by name, or annotations not named `x-…` (`writeSimpleValues`); both or neither of `value` and `messages`; `messages` that aren't a list of at least one object with a `value`; a `messageId`, `correlationId`, `subject` or `properties` beside `messages`, since each message gives its own; and a value that its format can't write (`writeBody`), named by where it is, such as `messages.2.value`. Each message gets a new UUID as its message id when it gives none, and its format's content type when the request gives none. The connector then sends the messages to the address, all at once, with its producer, and stores `{ address, messageId, messages }`: the message id of the first, and that of each, in order.
- **Delivery.** A step completes once the broker has accepted each message (CONN-002, with `timeout`). The connector never sends a message again (CONN-003): after `AMQP_TIMEOUT`, or `AMQP_CONNECTION` for a connection lost before the outcome, whether the broker has the message isn't known. A message the broker rejects fails as `AMQP_REJECTED`; one it releases, as RabbitMQ releases one it routed to no queue, as `AMQP_RELEASED`.
- **Failures** throw an `AmqpError`, with its `code`, AMQP's name for the error, as `condition`, when it has one, and a message that names the connector and the address, never a body, a property, an annotation or a setting. Anything else that fails is `AMQP_ERROR`, with its cause.
- **Closing** (CONN-005). `close` waits for the messages being sent, each for up to `timeout`, and closes the links and the connection.
- **Events**: `call.completed` (debug), with the address, the first message's id, how many messages the step sent, and the duration; and `call.failed` (warn), with the address, the code, the `condition`, the error's message and the duration, as the manifest declares them. None holds a body, a property or an annotation.

## 3. Debugging

To be specified (CORE-011, DBG-011).

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014). Both follow OpenTelemetry's conventions for messaging, which are still in development.

- **Each send** is in a span of kind `producer`, `send <address>`, with `messaging.system` (`amqp`), `messaging.operation.name` and `messaging.operation.type` (`send`), `messaging.destination.name`, and, for one message, `messaging.message.id` and `messaging.message.conversation_id`, its correlation id, or, for more than one, `messaging.batch.message_count`. The span's trace goes on in each message, whose application properties `traceparent` and `tracestate` take the place of any the step gives, as [the W3C's draft for AMQP](https://w3c.github.io/trace-context-amqp/) has a publisher set them, so that a listener that reads it continues the trace. A send that fails fails the span with its code. A request the connector can't send fails before the span starts.
- **`messaging.client.operation.duration`**, a histogram of how long each send took, with `error.type` for one that failed, and **`messaging.client.sent.messages`**, a counter of the messages the broker accepted, both with `messaging.system`, `messaging.operation.name`, `messaging.destination.name` and `tessere.component.id`.

## Status

Implemented as above. The connector is tested with a stand-in for the producer of `@tessere/amqp`: its settings and their checks, connecting with and without `verify`, a message with its formats, properties and annotations, several messages, the trace in each, the duration and count of what it sent, each request it refuses before anything is sent, the codes of the broker's failures, other failures, and closing. The producer is tested against a broker of the test's own, which rhea serves ([`@tessere/amqp`](../amqp/SPEC.md)), and the runtime runs the connector end to end in [`packages/qa`](../../qa/src/Amqp.test.ts), on such a broker (NFR-019). Not yet done: debug points and health, and what the [proposal's open questions](../../../docs/proposals/amqp.md#23-open-questions) leave open, such as request and reply.
