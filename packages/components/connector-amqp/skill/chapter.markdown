---
description: >-
  Read it before you send messages to RabbitMQ or ActiveMQ: the address of an exchange or a queue, what is certain once
  the step has succeeded and when it fails, message ids, several messages in one step, what is refused only when it
  runs, and why a mock doesn't see it.
---

# Sending messages to RabbitMQ or ActiveMQ

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type AmqpConnector` lists its settings, what a step's `options` take, and what the step stores.

```tess
AmqpConnector(broker)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}
    // For each step. It is 30 seconds by default, which a client won't wait.
    timeout = 5_000
```

```tess
ConnectorStep(finished)
  connector = @broker
  options
    address = {{ config.amqp.finished }}
    // The same when the order is sent again, so that a reader can tell.
    messageId = "{{ params.order }}-finished"
    subject = "order.finished"
    // Texts, numbers and booleans, to choose messages by.
    properties
      parcels = {{ params.parcels.length }}
    // Sent as JSON, without the note if there is none.
    value
      order = {{ params.order }}
      customer = {{ params.customer }}
      note = {{ params.note }}
```

## The broker and its addresses

It speaks **AMQP 1.0, not the AMQP 0-9-1 of most RabbitMQ clients**: RabbitMQ from 4.0, and ActiveMQ Classic and Artemis. All three have it on by default, at port 5672. Programs that speak 0-9-1 can read the same messages from RabbitMQ.

| Broker           | `address`                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| RabbitMQ         | `/exchanges/print/order.finished`, for the exchange `print` with the routing key `order.finished`, `/exchanges/print` without one, or `/queues/print.labels` |
| ActiveMQ Classic | `queue://print.labels` or `topic://print.orders`                                                                                                             |
| ActiveMQ Artemis | `print.labels`                                                                                                                                               |

- **There is no setting for an exchange or a routing key:** both are in the address, which the connector sends as it is. RabbitMQ wants each name in it percent-encoded, so the routing key `order/7` is `order%2F7`. Expressions have no `encodeURIComponent`, so let a `pattern`, such as `[A-Za-z0-9._-]+`, check a value that goes into an address.
- **No block declares an exchange, a queue or a binding.** On RabbitMQ they must exist, so tell the user which ones the script expects. ActiveMQ makes a queue when it is first used, if its settings allow it.
- `brokers` holds `host:port`, or several with commas between them. **An `amqp://` address validates, and stops the service from starting.** The user, the password and RabbitMQ's `vhost` have settings of their own.
- The connection isn't encrypted unless you say so, with `ssl = "verify"`. `"require"` doesn't check whose certificate it is.
- The service doesn't start without the broker, unless `verify = false`. A wrong address shows only when a step sends to it.

## When the step succeeds, and when it fails

Once it succeeds, the broker has the message, on RabbitMQ in each queue that the exchange routed it to. That says nothing about who reads it: `replyTo` and `correlationId` are only sent, and no step waits for an answer.

- **A message that RabbitMQ routes to no queue fails the step,** with the code `AMQP_RELEASED`, where a client of AMQP 0-9-1 would hear nothing. So an event that nobody listens to yet fails its workflow: tell the user that a queue must be bound first.
- An address that the broker doesn't have fails it with `AMQP_NOT_FOUND`, one that the user has no right to with `AMQP_NOT_AUTHORIZED`, at once, and a message that it refuses with `AMQP_REJECTED`. RabbitMQ refuses such an address by ending the session that the connector's links share, so a step sending to another address at that moment fails too: with that `AMQP_NOT_AUTHORIZED` while its link is still being attached, otherwise with `AMQP_CONNECTION`, after which a message already sent may have arrived or not.
- **A failed step fails the workflow, and nothing can catch that.** What earlier steps sent or changed stays.
- **After `AMQP_TIMEOUT` or `AMQP_CONNECTION`, the broker may have the message or not.** The connector never sends it again, so whoever called the workflow has to. Make the `messageId` from what the caller sent: without one, each run makes a new UUID, and a reader can't see that it is the same message.
- While the broker is down, each step waits for up to `timeout` before it fails.

## What is refused only when it runs

`validate` and a test with a mock accept all of these from an expression, and each fails the step, or sends something else:

- **`null` as `messageId`, `correlationId`, `subject` or `replyTo`,** or a number there. `undefined` leaves it out: `{{ params.ticket ?? undefined }}`. In `properties` and `annotations`, `null` is left out too.
- An object or a list in `properties`, and a name in `annotations` that doesn't start with `x-`.
- `undefined` as the whole `value`, or in a list in it. A property that is `undefined` is left out.
- An object as `value` with `format = "text"`.
- **`value = {{ JSON.stringify(order) }}`** sends a JSON string that holds JSON. Give the value itself.

## Several messages

```tess
// One message for each parcel, in one step.
ConnectorStep(labels)
  connector = @broker
  options
    address = {{ config.amqp.labels }}
    messages = {{ params.parcels.map((parcel, index) => ({
      messageId: `${params.order}-label-${index + 1}`,
      value: { order: params.order, grams: parcel.grams }
    })) }}
```

- Each has its own `value`, `messageId`, `correlationId`, `subject` and `properties`, which the step then can't give. The rest, such as `replyTo` and `ttl`, the step gives for all: in a message, it is ignored without a word.
- **They aren't a transaction.** If the broker refuses one, the step fails, and the others stay sent. Only the error's text says how many.
- An empty list fails the step, so give it a `condition` if there may be none.

## In tests

```tess
Connector(@broker)
  Call(finished)
    times = 1
    // As the step's options write it.
    request
      address = "/exchanges/print/order.finished"
      messageId = "P-1-finished"
      subject = "order.finished"
      properties
        parcels = 2
      value
        order = "P-1"
        customer = "ada"
    // As the connector gives it.
    response
      address = "/exchanges/print/order.finished"
      messageId = "P-1-finished"
```

- The `response` needs the `address` and the `messageId`. Its `messages` are `[]` if you leave them out.
- Mock a failure as an `error` with one of the codes above, such as `code = "AMQP_RELEASED"`.
- **A mock takes whatever the step writes,** also an address that doesn't exist and all that the list above says is refused. Run the script against a broker, or tell the user that you didn't.
