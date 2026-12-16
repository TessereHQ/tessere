---
description: >-
  Read it before you write a step that sends messages to a Kafka topic: the key and the value, what is certain once the
  step has succeeded and when it fails, several messages in one step, a message without a value, the connection, and
  the mistakes that a test with a mock doesn't see.
---

# Sending to Kafka

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type KafkaConnector` names its settings, and lists what a step sends and stores.

```tess
KafkaConnector(rental)
  Config
    // A list, or a text with commas between them, each as host:port.
    brokers = {{ config.kafka.brokers }}
    // Somebody waits for the answer. It is 30 seconds without this.
    timeout = 5_000
```

```tess
ConnectorStep(sent)
  connector = @rental
  options
    topic = "rental.defects"
    // A text: the number itself fails the step.
    key = "{{ params.bike }}"
    // Sent as JSON, without the note if there is none.
    value
      id = {{ params.id }}
      part = {{ params.part }}
      note = {{ params.note }}
    headers
      type = "DefectReported"
```

## What is sent

- **Give `value` the data itself.** What `JSON.stringify` gives is put in JSON again, so that its readers get a text instead of an object. `format = "text"` sends a text as it is, and fails for an object or a number. Nothing here writes Avro or Protobuf.
- **Messages with one key are read in the order they were sent,** and others in any order. So the `key` is the id of what the message is about, here the bike, also in the messages of other steps.
- **A key must be text,** unless you write `keyFormat = "json"`: a number fails the step. One that is `undefined` sends the message without a key, and in quotes as the key `undefined`. Nothing reports either.
- **`value = null` sends a tombstone,** a message without a value, which says that what the key names is gone. So does an expression that gives `null`, such as the `state` of a step that was skipped.
- `headers` are text: a number or a boolean becomes one, a list gives the header more than once, and `undefined` and `null` leave it out. An object fails the step.

## When the step has succeeded

Kafka has the message, on each replica that must have it, and wrote it once. That says nothing of who reads it, so a workflow can't wait for an answer.

**When it fails, the workflow fails with it,** and nothing can catch that:

- The topic doesn't exist: the connector never makes one, and **a misspelt topic only shows when the step first runs.** Say which topics the script expects.
- Kafka doesn't answer within `timeout`. The connector tries again by itself within that time, and not after it. With the code `KAFKA_TIMEOUT`, Kafka may have the message all the same. So whoever calls the workflow again may send it twice: put an id in it that stays the same then, as `id` here, which comes from the client.
- The message is larger than about 1 MB, which no setting changes, also if the topic takes more.

What earlier steps did stays, as no transaction holds both a database and Kafka. If the user can't miss a message, say that a workflow that saves and then sends can stop in between.

## Several messages

```tess
ConnectorStep(sent)
  connector = @rental
  options
    topic = "rental.bikes"
    messages = {{
      params.bikes.map((bike) => ({
        key: String(bike),
        value: { station: params.station },
        headers: { type: "BikeParked" }
      }))
    }}
```

- They go at once, and those with one key stay in the list's order. `state.sent.messages` has the `partition` and `offset` of each.
- `key` and `headers` stand in each message, while `topic` and `format` hold for all.
- **An empty list fails the step:** put a `HaltStep` before it, or a `condition` on it.
- A message that can't be written, such as one with a number as its key, stops all of them before any is sent. If Kafka refuses one, the others stay sent, and the error says only how many.

## The connection

- It is neither encrypted nor signed in unless you say so: `ssl = "verify"`, and `sasl = "plain"`, `"scram-sha-256"` or `"scram-sha-512"` with `user`, and `password` from a `%secret(NAME)%`. There is no OAuth, Kerberos or IAM.
- The service doesn't start if Kafka can't be reached (`KAFKA_CONNECTION`), or refuses the password (`KAFKA_AUTHENTICATION`, at once). With `verify = false` it does, and each step tries, and fails with the same code.

## In tests

```tess
Connector(@rental)
  Call
    times = 1
    request
      topic = "rental.defects"
      // "81" and not 81, which a mock takes and Kafka's connector doesn't.
      key = "81"
      value
        id = "7f0c5a52-7c1e-4d64-9d2c-0b1a5a1f3c11"
        part = "brake"
      headers
        type = "DefectReported"
    response
      topic = "rental.defects"
      partition = 2
      offset = 41
```

**A mock takes what the connector refuses:** a number as the key, a `value` that is `undefined`, an empty list, a message that is too large. So give the `request` with its `key` and `value` in a test of each step, and test an empty list. No test sees a topic that doesn't exist, or a wrong setting: run the script against a Kafka, or say that you didn't.

The `response` needs `topic`, `partition` and `offset`, and `messages` if a later step reads it. For a failure, give an `error` with its `code`, such as `KAFKA_TIMEOUT`, `KAFKA_CONNECTION` or `KAFKA_UNKNOWN_TOPIC`.
