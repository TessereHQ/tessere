# @tessere/amqp specification

This document specifies `@tessere/amqp`, the package that the AMQP listener and the AMQP connector share. It is part of the Tessere specification. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the AMQP proposal](../../../docs/proposals/amqp.md), a draft. Its requirements get ids, under the prefix `AMQP-`, when it is accepted; until then, this document describes what is implemented. The package provides no types to scripts: what it does shows through the [listener](../listener-amqp/SPEC.md) and the [connector](../connector-amqp/SPEC.md).

## 1. The client

- **Which.** [rhea](https://github.com/amqp/rhea) 3.0, the Apache Qpid project's client of AMQP 1.0, written in JavaScript, whose only dependency is `debug`. It speaks AMQP 1.0, as RabbitMQ 4, ActiveMQ Classic and ActiveMQ Artemis do, and not AMQP 0-9-1. It has no install script.
- **Loading** (`Client`). It is a CommonJS module, loaded with `require` through `createRequire`.
- **Types.** No declaration the package publishes holds a type of the client's, or of Node.js's.
- **Settling around rhea 3.0.5** (`Settler`). rhea writes the dispositions of the deliveries settled in one turn of the event loop together, as ranges of consecutive deliveries, and gives the second delivery of a range the outcome of the first, whatever its own: a message that was rejected can be accepted, and lost. So the consumer settles through a `Settler`, which settles accepts together, and any other outcome alone, each batch in a turn of its own.

## 2. Connecting (`Settings`, `Connection`)

`amqpConnection(settings, what)` checks the settings, and gives the brokers, TLS's settings, the SASL mechanism and warnings. Its errors start with `what`, the component, such as `AmqpConnector 'events'`.

- **`brokers`**, a list, or a text split at its commas, each entry trimmed, and the empty ones left out (`parseBrokers`). It must name at least one broker, and each must be a host name, an IPv4 address or an IPv6 address in brackets, with a port from 1 to 65535 or without one: 5672, or 5671 with `ssl`.
- **`ssl`**: `disable`, the default, connects over TCP; `require` over TLS, without checking the broker's certificate; `verify` over TLS, checking the certificate, and that it names the host, against `sslCa`, or else the authorities Node.js trusts. A host name, never an address, is sent as TLS's server name (SNI).
- **`sslCa`** only with `verify`, and a certificate in PEM that Node.js reads. **`sslCert`** and **`sslKey`** together, and with `require` or `verify`: a certificate, and a private key without a passphrase, in PEM.
- **`sasl`**: `plain`, the default when `user` is given, with `user` and `password`, which are given only with it; `anonymous`, the default without them; or `external`, which signs in by the client's certificate, so needs `sslCert` and `sslKey`. The client always signs in with SASL, since RabbitMQ refuses a connection without it. `sasl = "plain"` without `ssl` gives a warning, which the component writes to the system log.
- **`vhost`**, a name that isn't empty, is sent as the open frame's host name, as `vhost:<name>`, which RabbitMQ reads as the virtual host.

`AmqpConnection`, which the package doesn't export, keeps one connection for the producer or the consumer that owns it:

- **Opening.** Its container id is `tessere-<name>-<8 hexadecimal digits>`. Each attempt goes to the next broker of the list. Opening fails once each broker has been tried, or after the timeout, 30000 milliseconds by default, with the error of the last attempt, such as `AMQP_AUTHENTICATION` for a broker that refused the user, or `AMQP_CONNECTION` for one that couldn't be reached. `close` ends an opening in progress.
- **Reconnecting.** A connection lost after it opened is opened again, to the next broker, after a delay that starts at 100 milliseconds and grows to a minute, for as long as it is wanted. Its watchers, the producer or the consumer, are told when it is lost and when it is restored, and so is the system log, each problem at most once a minute.
- **Ready** (`ready`). rhea drops the attach of a link opened while its connection is down, so that the link is never attached. The producer and the consumer wait, before they open a link, for the connection to be restored, for up to the timeout.
- **Closing** stops the reconnecting, cancels a reconnect that is due, and closes the connection, waiting for the broker's close for up to the timeout. A socket that never answered is destroyed.

## 3. Formats (`Formats`)

- **Writing** (`writeBody`). `json` writes `JSON.stringify` of a value that is JSON data: no `undefined` but as an object's property, which is left out, no function, symbol or bigint, and no number that isn't finite. `text` writes a text as UTF-8, and `base64` the bytes of a text in Base64; both refuse anything else. Each gives its content type: `application/json`, `text/plain; charset=utf-8` and `application/octet-stream`. A `FormatError` names where the value is, such as `messages.2.value`, and what it is, such as `an object`, never what it holds.
- **Simple values** (`writeSimpleValues`), of application properties and message annotations: texts, finite numbers and booleans, by name; `null` and `undefined` are left out. Message annotations must be named `x-…`.
- **Reading** (`readBody`), of a body as `consumedMessage` gives it: bytes, of one data section or several, joined; an AMQP value; an AMQP sequence; or none, which is `null` in every format. `json` reads bytes as JSON in UTF-8, strictly, and empty bytes as `null`; a text value as JSON; binary as bytes; and any other value, and a sequence, as values of the script. `text` reads bytes as UTF-8, strictly, and a text value as it is. `base64` reads bytes, or binary, in Base64, and a text value's UTF-8. Anything else throws `FormatError`, which says why, never with the bytes.
- **Values of the script** (`scriptValue`): a long as a number when it is within 2<sup>53</sup>, and as its digits beyond; a timestamp in ISO 8601; binary in Base64; a map as an object, with its keys as texts; and a number that isn't finite as `null`.

## 4. Producing (`Producer`)

- **Links.** `AmqpProducer` sends to each address on a sender link of its own, attached by the first send there, and keeps up to 100 of them, closing the one used longest ago for a new one. A link is opened with `treat_modified_as_released: false`, so that a `modified` outcome is the broker's, rather than rhea's `released`. A link the broker refuses, which rhea reports as an attach without a target and a detach with the error, fails the sends that wait for it, and is forgotten.
- **Messages.** Each has its message id, its content type, a creation time, now, its durability, and its body as one data section; and, when they are given, its correlation id, subject, reply-to address, priority, time to live, application properties and message annotations. A whole number within 2<sup>53</sup> is written as an AMQP long, and any other number as a double.
- **Sending.** `send` sends the messages of a call at once, on the address's link, as its credit allows, and waits for the outcome of each: `accepted` resolves, `rejected` fails as `AMQP_REJECTED`, with the broker's reason, and `released` and `modified` fail as `AMQP_RELEASED`. When one fails, it throws the first failure, whose message says, for more than one message, how many the broker accepted. A message the broker hasn't settled within the timeout, 30000 milliseconds by default from the send's start, fails as `AMQP_TIMEOUT`, as does a send that gets no credit in time; one whose connection is lost before its outcome fails as `AMQP_CONNECTION`. No message is sent again.
- **Connecting** on first use, or with `connect`, within the timeout.
- **Closing** waits for the sends in progress, each of which ends within its timeout, and then closes the links and the connection. A producer that is closed sends nothing.

## 5. Consuming (`Consumer`)

- **Starting.** `start` connects, attaches a receiver link to each address, and resolves once the broker has attached them all. An address the broker refuses, as RabbitMQ refuses a queue that doesn't exist with `amqp:not-found`, fails the start, which closes what it opened.
- **Credit.** A link gets no credit by itself: it is opened with `credit_window: 0`, since rhea would otherwise give credit back as messages arrive rather than as they are settled. The consumer gives each link the credit its `prefetch` leaves, less the deliveries it holds and the credit the broker hasn't used, when it attaches, after each settlement, and when it resumes.
- **Deliveries.** Each message is handed to `handlers.message` at once, as an `AmqpDelivery`: its message, as `consumedMessage` gives it, a `signal` and `settle`. `consumedMessage` gives its properties; its ids as texts, a UUID in its usual form, and other bytes in Base64; its creation time in milliseconds; its application properties and message annotations as values of the script; its durability; its priority, 4 if it has none; its delivery count, 0 if it has none; and the size of a body of bytes.
- **Settling.** `settle` accepts; rejects, with the error `amqp:internal-error`, whose description is the reason given; releases; or requeues, as `modified` with `delivery_failed` and without `undeliverable_here`, so that the broker counts the failed delivery, and may deliver the message here again. It gives whether it settled: a delivery that was settled once, or whose signal is aborted, isn't settled again. Settlements go through the `Settler` (section 1).
- **Deliveries that go.** A delivery's signal is aborted when its connection is lost, after which the broker delivers the message again, and when the broker settles the delivery itself, as RabbitMQ's quorum queues release one that a consumer held longer than their consumer timeout, from RabbitMQ 4.3. Its credit is given back.
- **Detached links.** A link the broker detaches while the consumer runs, as when its queue is deleted, is attached again, after a delay that starts at 100 milliseconds and doubles, up to a minute. Both are written to the system log.
- **Pausing** gives no more credit, though what the broker has credit for still comes. **Resuming** gives credit again.
- **Stopping** closes the links, which gives the broker back what wasn't settled, and the connection. A delivery that comes while it stops is released.

## 6. Errors (`Errors`)

`toAmqpError(error, about)` turns an error of the client, of the broker or of a socket into an `AmqpError`, read by its shape, since it may come from another realm, with the message `about: description`, and, as `condition`, AMQP's name for the error, when it has one. Neither the client's messages nor the broker's descriptions hold a message's data.

| Code                                             | When                                                                                                                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AMQP_NOT_FOUND`                                 | `amqp:not-found`                                                                                                                                      |
| `AMQP_NOT_AUTHORIZED`                            | `amqp:unauthorized-access`                                                                                                                            |
| `AMQP_TOO_LARGE`                                 | `amqp:link:message-size-exceeded`                                                                                                                     |
| `AMQP_CONNECTION`                                | `amqp:connection:forced`, `amqp:connection:framing-error` and `amqp:connection:redirect`; Node.js's errors of sockets and TLS, such as `ECONNREFUSED` |
| `AMQP_AUTHENTICATION`                            | A SASL outcome that refuses the client, which rhea reports as `Failed to authenticate`. The message gives the outcome                                 |
| `AMQP_ERROR`                                     | Any other                                                                                                                                             |
| `AMQP_REJECTED`, `AMQP_RELEASED`, `AMQP_TIMEOUT` | The producer's, for a message's outcome or its timeout (section 4)                                                                                    |
| `AMQP_INVALID_REQUEST`                           | None: the connector's, for a request it can't send                                                                                                    |

## Status

Implemented as above. `Settings`, `Formats`, `Errors` and `Settler` are tested on their own. `AmqpConnection`, `AmqpProducer` and `AmqpConsumer` are tested against brokers of the tests' own, which rhea serves on local ports (NFR-017), with PLAIN and ANONYMOUS, and over TLS with a certificate of the tests' own: brokers tried in turn; users and addresses refused; the outcomes `accepted`, `rejected`, `released` and `modified`; credit given as deliveries are settled, and none while paused; deliveries the broker settles itself; connections dropped, and links detached and attached again; timeouts; and closing, which waits for what is being sent. rhea's server isn't RabbitMQ or ActiveMQ, so what those brokers add to AMQP, such as RabbitMQ's addresses and its outcome for a message that no queue is bound for, is described from their documentation, not tested against them. Not offered: sign-in with SCRAM, which rhea doesn't offer, or with Kerberos; OAuth 2.0 works only as a token given as the password. Not yet done: AMQP 0-9-1, and what the [proposal's open questions](../../../docs/proposals/amqp.md#23-open-questions) leave open.
