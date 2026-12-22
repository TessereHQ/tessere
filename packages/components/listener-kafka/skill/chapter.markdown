---
description: >-
  Read it before you write a service that reads Kafka topics: which messages a new consumer group gets, which route
  takes a message, checking one, what a failure does to the messages behind it, dead letters, why a message is handled
  twice, and how to test a route.
---

# Reading Kafka topics

`tessere export components --type KafkaListener` names the listener's settings, and `--type KafkaListener.Route` lists what a route takes. This one charges the rides of a bicycle rental, and keeps where each bike is:

```tess
KafkaListener(rental)
  Config
    brokers = {{ config.brokers }}
    groupId = {{ config.group }}
    // Also what was sent before the service first ran.
    startFrom = "earliest"
  Routes
    Route(ended)
      topic = "rental.rides"
      condition = {{ message.headers.type === "RideEnded" }}
      // After retries in 1, 2 and 4 seconds, it goes to this topic.
      onFailure = "dead-letter"
      deadLetter = "rental.rides.dead"
      Workflow(@charge-ride)
        params
          ride = {{ message.value.ride }}
          member = {{ message.value.member }}
          minutes = {{ message.value.minutes }}
          ended = {{ message.timestamp }}

    // By default, a message that fails is tried until it succeeds, and
    // those after it wait: the last one says where the bike is.
    Route(withdrawn)
      topic = "rental.bikes"
      // No value: a tombstone.
      condition = {{ message.value === null }}
      Workflow(@remove-bike)
        params
          bike = {{ message.key }}
    Route(moved)
      topic = "rental.bikes"
      Workflow(@move-bike)
        params
          bike = {{ message.key }}
          station = {{ message.value.station }}
```

## Where a group starts

- **Choose `startFrom` by the old messages.** The default, `latest`, gives a new group only what is sent once it has joined, and `"earliest"` also what its topics still hold from before. If the user doesn't say which, ask. Neither misses what comes later, even if the service stops before it has handled anything.
- After that, the group goes on where it was. Another `groupId` starts anew.
- **Each listener has a `groupId` of its own.** Two with the same one each get a part of the messages. So does a run on your own machine, if it reaches the cluster of the real service: take the group from the environment.
- The topics, `deadLetter` too, must exist, or the service doesn't start. The listener makes none, so say which ones the script expects.

## What a route reads

`message` has `key`, `value`, `headers`, `timestamp`, `topic`, `partition` and `offset`. Nothing checks the names that you read of them.

- **`value` is data already,** parsed from JSON, and `key` is text. For another text, write `format = "text"` in each route of the topic, and for bytes `"base64"`. Nothing here decodes Avro or Protobuf.
- **Both are `null` when the message has none,** and `message.value.ride` fails then, in a `condition` too. Where a topic has tombstones, take them in its first route.
- **Headers are text,** and their names keep their case. One that was sent twice is a list, which equals no text.
- A workflow has no clock, so pass it `message.timestamp`, when the message was sent.
- A value of the listener's `Session`, such as `correlationId` from a header, is in each log record of the message's run, and, while telemetry is on, on every span of it, each as `tessere.session.<name>`. Keep credentials, and personal data you don't want in traces, out of the `Session`. A `Telemetry` block puts values of your own on the message's span, as `tessere.telemetry.<name>`, such as `type = {{ message.headers.type }}` below it, and a `Route` takes one for its own span, such as `order = {{ message.value.orderId }}`. Neither reads `authorization` or a header like it, which `validate` refuses.
- **A message that no route takes is done,** and shows in the log only at `debug`. A misspelt header in a `condition` drops all of them that way, so test each route with a message as its sender really writes it.

## Checking a message

**The `Params` of the workflow are the check,** as there is no validator here. What they refuse isn't tried again: it goes at once where `onFailure` says.

```tess
Params
  ride: string
  member: string
  minutes: integer
    minimum = 0
  ended: date-time
```

- Pass the values that you need, not `message.value`: an object refuses what it doesn't declare, so once a sender adds a property, all its messages are. An object inside it needs `additionalProperties = true`.
- A `Rule` in `Params` refuses at once too. A step that fails, such as an `AssertStep`, is retried first.
- Nothing reads the result. A workflow that gives `outcome = "refused"` has handled the message. To be tried again, or to become a dead letter, it has to fail, as with an `AssertStep` on the status that another system answered.

## When it goes wrong

A message **fails** when its workflow does. It is **rejected** when it isn't JSON, when the `condition` or the `params` fail, or when the `Params` refuse it. `onFailure` decides about both:

- **By default, `retry`, one bad message blocks its partition.** A rejected one stops it until a changed script can handle the message, and one that fails is tried again without end, after a minute at most. All later messages of the partition wait, whatever their key, while other partitions go on. Only the log says so, with `message.rejected` and `message.retried`.
- **So write `dead-letter`,** unless a message must not overtake the one before. It gives up a rejected message at once, and one that fails after 3 retries, or your `retryCount`. Its partition waits for these too, 7 seconds here. Later messages with the same key are then handled without it.
- **The first route of a topic gets each message that can't be read,** since no `condition` is tried. Its `onFailure` decides, also for what another route would have taken. If others put text in the topic that isn't JSON, give all its routes `format = "text"`, and the `params` `{{ JSON.parse(message.value).ride }}`, which rejects what isn't JSON.
- A dead letter is the message as it was, with headers such as `tessere.reason`, `tessere.error` and `tessere.original.offset`. Nothing reads that topic by itself: tell the user.

## Handled twice

**Every workflow here has to bear a second run for the same message:**

- A retry starts again at the first step. If another system then answers that it did this already, the steps after it still have to run.
- A service that is killed reads again what it was handling, and what it finished in the last second.
- One that is told to stop gives the run in progress `drainTimeout`, 10 seconds, and reads the rest after its next start. So let whatever stops it, such as Docker, wait longer before it kills it. A run that needs more isn't stopped, and its message comes again, even if the log says that it was handled. The same happens when another instance starts and takes the partition over, so that both may handle it at once.

So let what a workflow changes depend on an id that the sender gave, as a unique column, or as the idempotency key that an API takes. Here, `ride` is the key of the table, and a second charge changes nothing. The `offset` is no such id: a sender that sends twice gives two.

## Order and speed

- One message of a partition runs at a time, in order, and at most `concurrency` partitions at once, 10 by default. A higher one does nothing for a topic with fewer partitions.
- Instances of the service share the partitions, and one beyond their number gets none. A run may take many minutes without losing its partition.
- There are no batches, no topics by pattern and no start from a time.

## The connection

- `brokers` is a list, or a text with commas, each as `host:port`, without `kafka://`.
- It is neither encrypted nor signed in unless you say so: `ssl = "verify"`, and `sasl = "plain"`, `"scram-sha-256"` or `"scram-sha-512"` with `user`, and `password` from a `%secret(NAME)%`. There is no OAuth, Kerberos or IAM.
- The service doesn't start if Kafka can't be reached (`KAFKA_CONNECTION`), or refuses the password (`KAFKA_AUTHENTICATION`, at once).

## In tests

```tess
// The first run and three retries.
Test(last-attempt)
  Mocks
    Workflow(@charge-ride)
      Call
        error
          message = "The database can't be reached"
  Listener(@rental)
    event
      topic = "rental.rides"
      headers
        type = "RideEnded"
      value
        ride = "r-1"
        member = "m-7"
        minutes = 30
      attempt = 4
  Expect
    reply
      outcome = "failed"
      action = "dead-letter"
      deadLetter = "rental.rides.dead"
```

- The message is handled once, and `action` says what would come next: `commit`, also when no route takes it, `retry` after a `delay`, `stop` for the partition, `skip` or `dead-letter`. Give `attempt` to see what follows the last retry.
- An object as `value` is sent as JSON, and a text as it is, so `value = "no JSON"` can't be read. Leave it out for a tombstone.
- Test for each topic a message that isn't JSON, and one that the `Params` refuse. Neither should `stop`, unless you mean it.
- No test sees whether the topics exist, or where the group starts: run the service once against a Kafka, or say that you didn't.
