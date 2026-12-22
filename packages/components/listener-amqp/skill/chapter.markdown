---
description: >-
  Read it before you write or change a service that reads messages from RabbitMQ or ActiveMQ: what the broker must
  have, which route takes a message, checking it, retries and dead letters, messages that come twice, their order, and
  how to test a route.
---

# Reading messages from RabbitMQ or ActiveMQ

`tessere export components --type AmqpListener` lists what the listener takes, and `--type AmqpListener.Route` what a route does with its messages. This one hands the jobs of a print shop to its press:

```tess
AmqpListener(print-room)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}
    // The press takes two jobs at once.
    concurrency = 2
  // In each log record of the message's run, and on each of its spans while telemetry is on.
  Session
    job = {{ message.value?.job }}
  // On the message's span, as tessere.telemetry.subject.
  Telemetry
    subject = {{ message.subject }}
  Routes
    Route(approved)
      address = {{ config.amqp.jobs }}
      condition = {{ message.subject === "job.approved" }}
      // Runs a job that fails twice more, and then rejects its message.
      onFailure = "reject"
      retryCount = 2
      Workflow(@print-job)
        params
          job = {{ message.value.job }}
          copies = {{ message.value.copies }}
          paper = {{ message.value.paper }}
          // null if the publisher gives none, which a string refuses.
          ticket = {{ message.correlationId ?? undefined }}
    Route(cancelled)
      address = {{ config.amqp.jobs }}
      condition = {{ message.subject === "job.cancelled" }}
      // ...
```

While telemetry is on, every span of the message's run holds the session's values, each as `tessere.session.<name>`, so keep credentials, and personal data you don't want in traces, out of the `Session`. A `Telemetry` block puts values of your own on the message's span, as `tessere.telemetry.<name>`, such as `subject` above, and a `Route` takes one for its own span, such as `job = {{ message.value.job }}`. Never name personal data, nor read a property that holds credentials, such as `authorization`, which `validate` refuses.

## The broker

It speaks **AMQP 1.0, not the AMQP 0-9-1 of most RabbitMQ clients**: RabbitMQ from 4.0, and ActiveMQ Classic and Artemis. All three have it on by default, at port 5672. Programs that speak 0-9-1 can use the same queues of RabbitMQ.

| Broker           | The `address` of the queue `print.jobs`                                                      |
| ---------------- | -------------------------------------------------------------------------------------------- |
| RabbitMQ         | `/queues/print.jobs`, percent-encoded: `/queues/print%2Fjobs` for a queue named `print/jobs` |
| ActiveMQ Classic | `queue://print.jobs`                                                                         |
| ActiveMQ Artemis | `print.jobs`                                                                                 |

- **No block declares a queue, an exchange or a binding.** RabbitMQ refuses a queue that isn't there, or that the user may not read, and the service doesn't start. So tell the user what must exist: the queue, what is bound to it, and where its dead letters go. ActiveMQ makes a queue when it is first used, if its settings allow it.
- `brokers` holds `host:port`, or several with commas between them. **An `amqp://` address validates, and stops the service from starting.** The user, the password and RabbitMQ's `vhost` have settings of their own.
- The connection isn't encrypted unless you say so, with `ssl = "verify"`. `"require"` doesn't check whose certificate it is.
- The service doesn't wait for a broker that isn't up yet: it ends with an error. Once it has started, a lost connection or a deleted queue is only a warning in the log, and the listener tries until it is back.

## Which route takes a message

The first route of its address whose `condition` holds. **One that no route takes is rejected,** so it goes to the dead letters. If the queue also has messages that aren't for this service, let a last route without a `condition` take them, with a workflow that has no `Steps`.

- **Nothing checks the names that you read of `message`.** The body is `value`, what RabbitMQ calls headers is `properties`, and the other names are those of the event that `--type AmqpListener` shows. A condition on `message.body`, `message.headers` or `message.routingKey` never holds, so that its messages are rejected, or go to a later route.
- What the publisher leaves out of these is `null`, which an optional parameter refuses too, so write `?? undefined`.
- **A publisher that speaks AMQP 0-9-1 has no `subject` to set.** On RabbitMQ, choose by `message.annotations["x-routing-key"]` then. Ask the user for a real message if you can't see the publisher's code.
- The body is read as JSON, whatever its `contentType`, unless the route's `format` is `text` or `base64`. The routes of one address must have the same, or the service doesn't start.
- A body that isn't JSON is rejected by the first route of its address, whatever the `condition`. If some messages of the queue are other text, give all its routes `format = "text"`, and the `params` `{{ JSON.parse(message.value).job }}`, which rejects what isn't JSON. An empty body is `null`, of which `message.value.job` fails, so that message is rejected too.

## What becomes of a message

| `onFailure`          | When the workflow fails                                                      | When the message itself is wrong |
| -------------------- | ---------------------------------------------------------------------------- | -------------------------------- |
| `retry`, the default | Runs again after 1 second, then 2, 4 and so on up to 60, until it succeeds   | Rejected at once                 |
| `reject`             | The same, but `retryCount` times at most, 3 by default, and then is rejected | Rejected at once                 |
| `skip`               | The same, but is then taken off the queue, and lost                          | Lost at once                     |
| `requeue`            | Goes back to the broker at once, which counts it and gives it again          | Rejected at once                 |

A message is wrong when its body can't be read, an expression of its route fails, or the workflow's `Params` refuse it.

- **Rejected means that the broker moves it to its dead letters, or drops it** where the queue has none. The log says why, and never holds the body.
- **A workflow that ends with a refusal has handled its message,** which is gone. Let it fail for what may go better later, and end for what is done:

```tess
// Nothing is left to do, so the message may go.
HaltStep(cancelled)
  condition = {{ state.press.status === 410 }}
  resolver
    outcome = "already-cancelled"

// Only a workflow that fails has its message run again.
AssertStep(accepted)
  condition = {{ state.press.status < 300 }}
  message = "The press takes the job"
```

- **Check a message in the workflow's `Params`,** with a `pattern`, a `minimum` or a `Rule`: what they refuse is rejected without a retry. Pass each value by its name, as above. With `params = {{ message.value }}`, a property that the publisher adds later is refused.
- **`retry` never gives up.** That suits a system that is down, but a message that can never succeed holds its place for ever. Use `reject` when the queue has dead letters.
- `requeue` hands the message back at once, without `retryDelay` or `maxRetryDelay`. It comes back until the broker stops it: a quorum queue of RabbitMQ after 20 failures, a classic one never.
- The listener counts its retries in memory, so they start again after a restart. `message.deliveryCount` is the broker's count, which they don't raise.

## Twice, at once and in order

- **A message can come twice,** and the second run may start while the first still goes on: after a crash, a lost connection or a restart. So do what can be repeated, such as a `PUT` with the number of the job, or an insert that does nothing when the id is there. `message.messageId` is such an id only if the publisher sets it, and sends the same one again.
- `concurrency` is how many messages of all its addresses the listener handles at once, and `prefetch` how many of each address it holds, with those that wait. Both are 10 by default, so `concurrency = 20` alone still handles 10 of one queue. They hold for each instance and each worker of the service, so two of them give the press four jobs at once.
- **A message that waits for its next attempt keeps its place.** When every place is taken that way, nothing else runs, of any address. Give a queue that can't wait for another a listener of its own.
- Messages finish in any order. One after another, retries included, takes `concurrency = 1`, `prefetch = 1`, any `onFailure` but `requeue`, and a queue that has one consumer at a time, as RabbitMQ's `x-single-active-consumer` gives.
- On SIGTERM, the listener gives back the messages that wait, and the runs in progress get 10 seconds, or `drainTimeout`, to finish. A run that ends by then settles its message. The message of one that needs longer comes again.

**Nothing answers the publisher.** `replyTo` and `correlationId` do nothing by themselves: pass them to the workflow if it must send an answer.

## In tests

```tess
// After two retries, the third attempt is the last.
Test(gives-up)
  Listener(@print-room)
    event
      address = "/queues/print.jobs"
      subject = "job.approved"
      value = {{ fixtures.job }}
      attempt = 3
  Expect
    reply
      outcome = "failed"
      action = "reject"
```

- A test makes one attempt, the first unless it says which. The `reply` has the `route`, the `outcome`, which is `completed`, `failed`, `rejected` or `unmatched`, and what the listener would do next as `action`: `accept`, `retry` with a `delay`, `requeue`, `reject` or `skip`. A completed one has the workflow's `result` too.
- A text as `value` is the body itself, so `value = "J-17"` is one that isn't JSON. Without a `value`, the body is empty.
- Test a message of each route, one that `Params` refuse, one that no route takes, and the last attempt.
- No test sees the broker: whether the queue exists, how the publisher really writes its messages, or their order. Say so to the user, or run the service against a broker.
