# @tessere/kafka specification

This document specifies `@tessere/kafka`, the package that the Kafka listener and the Kafka connector share. It is part of the Tessere specification. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the Kafka proposal](../../../docs/proposals/kafka.md), a draft. Its requirements get ids, under the prefix `KAF-`, when it is accepted; until then, this document describes what is implemented. The package provides no types to scripts: what it does shows through the [listener](../listener-kafka/SPEC.md) and the [connector](../connector-kafka/SPEC.md).

## 1. The client

- **Which.** `@confluentinc/kafka-javascript` 1.11, Confluent's client on librdkafka 2.16. The consumer uses its KafkaJS-style API, and the producer its callback API, which reports each record's delivery.
- **Installing.** The client is an optional dependency, whose install script downloads its native binary. The package names it in its `package.json`, as `"tessere": { "installScripts": ["@confluentinc/kafka-javascript"] }`, so that a distribution's image runs that script ([Install scripts](../SPEC.md#install-scripts)).
- **Loading** (`Client`). The client is loaded with `require`, once, when a producer or a consumer first needs it, never when the package is imported, so that a script without Kafka blocks runs where the client isn't installed. When it can't be loaded, the error says how to run its install script, for a global install and in a project.
- **Types.** No declaration the package publishes holds a type of the client's.

## 2. Connecting (`Settings`)

`kafkaConnection(settings, what)` checks the settings, and gives the brokers, the client's properties and warnings. Its errors start with `what`, the component, such as `KafkaConnector 'events'`.

- **`brokers`**, a list, or a text split at its commas, each entry trimmed, and the empty ones left out. It must name at least one broker, and each must be a host name, an IPv4 address or an IPv6 address in brackets, with a port from 1 to 65535.
- **`ssl`**: `disable`, the default, gives `security.protocol` `plaintext`; `require` gives `ssl`, without checking certificates or host names; `verify` gives `ssl`, with both checked (`ssl.endpoint.identification.algorithm=https`), against `sslCa`, or else the certificate authorities Node.js trusts by default (`tls.getCACertificates('default')`), given to librdkafka as `ssl.ca.pem`, since librdkafka's TLS would otherwise look for the system's, which an image may not have.
- **`sslCa`** only with `verify`, and a certificate in PEM that Node.js reads. **`sslCert`** and **`sslKey`** together, and with `require` or `verify`: a certificate, and a private key without a passphrase, in PEM, given as `ssl.certificate.pem` and `ssl.key.pem`.
- **`sasl`**: `plain`, `scram-sha-256` or `scram-sha-512`, which prefixes the protocol with `sasl_`, with `user` and `password`, which are given only with it. `sasl = "plain"` without `ssl` gives a warning, which the component writes to the system log.

## 3. Formats (`Formats`)

- **Reading** (`readBytes`). `json` decodes UTF-8 strictly, and parses; an empty value is `null`. `text` decodes UTF-8 strictly. `base64` gives any bytes in Base64. A missing key or value is `null` in every format. A key or a value that can't be read throws `FormatError`, whose message says why, never with the bytes.
- **Writing** (`writeBytes`). `null` is written as no value, in every format. `json` writes `JSON.stringify` of a value that is JSON data: no `undefined` but as an object's property, which is left out, no function, symbol or bigint, and no number that isn't finite. `text` writes a text as UTF-8, and `base64` the bytes of a text in Base64; both refuse anything else. A `FormatError` names where the value is, such as `messages.2.key`, and what it is, such as `an object`, never what it holds.
- **Headers.** `readHeaders` decodes each value as UTF-8, with U+FFFD for bytes that aren't, so that a header nobody reads never fails a message, and gives a list of the values of a name that comes more than once, in order. `writeHeaders` writes texts, numbers and booleans as texts, a list as the name once for each of its values, and leaves out `null` and `undefined`; it refuses an object.

## 4. Producing (`Producer`)

- **Settings.** `enable.idempotence` and `acks=all`, so that each record is written once, in order, once every replica that must have it has it; `compression.codec`; `message.timeout.ms` the producer's timeout, 30000 by default, and `request.timeout.ms` the same, at most 30000; `allow.auto.create.topics=false`; and the `murmur2_random` partitioner, so that a keyed record goes to the partition Kafka's Java client would choose, and a record without a key to any. Delivery reports are polled every 50 milliseconds.
- **Connecting** on first use, or with `connect`, within the timeout. A connection that failed is tried again by the next call.
- **Topics.** `hasTopic` asks for the topic's metadata, and remembers a topic that has partitions. `send` asks first, and refuses a topic that doesn't exist with `KAFKA_UNKNOWN_TOPIC`, rather than wait for the timeout.
- **Sending.** `send` produces each record of a call at once, and waits for every delivery report, by its `opaque`. It gives the partition and offset of each, in order. When one fails, it throws the first failure, whose message says, for more than one record, how many were written. A report that doesn't come within the timeout and 10 more seconds fails as `KAFKA_TIMEOUT`, whose outcome isn't known.
- **Errors beside a send**, such as a broker lost, which the client reconnects to itself, go to the system log at `warn`, the same message at most once a minute.
- **Closing** flushes for up to the timeout, fails what is still waiting with `KAFKA_TIMEOUT`, and disconnects. A producer that is closed sends nothing.

## 5. Consuming (`Consumer`)

- **Joining.** `start` connects, retrying as the client does, 5 times by default, subscribes to the topics, and resolves once the group has given the member its first partitions, or after a minute, with a warning in the system log. With the `classic` protocol, it gives the group the session timeout, 45000 milliseconds by default, and the cooperative-sticky assignor; with `consumer`, `group.protocol=consumer` and neither, since the brokers set them. `allow.auto.create.topics` is false, and auto-commit is off.
- **Where it starts.** In a partition for which its group has an offset, there; in any other, at the oldest message Kafka holds with `startFrom` `earliest`, and at the partition's end with `latest`, the default. The client would look for that end again at each start, until a message is handled and committed, and skip what came between. So with `latest`, the rebalance callback asks Kafka which offsets the group has, and where the partitions without one end, as `read_committed` sees it. The client reads from there, and `handlers.assigned` gets it as the partition's `start`, to commit it. While Kafka doesn't answer, the client waits, and Kafka is asked again every second, for up to 30 seconds, with 5 more for a request that is out by then. After that, or when the consumer stops first, the client starts by itself, without a `start`, which the system log says. With `earliest`, a start without an offset skips nothing that Kafka still holds, so nothing is asked. An offset that Kafka no longer holds is replaced by the client, as `startFrom` says.
- **Messages.** Each message is handed to `handlers.message` at once, and the client goes on, so that a long run never stops the client's poll. Offsets and timestamps are numbers; keys and values bytes, or `null`; headers as `readHeaders` gives them.
- **Rebalances.** The rebalance callback reports the partitions assigned, and waits for `handlers.assigned` before the client reads them. For those revoked, it waits for `handlers.revoked` before the client lets them go, saying whether they were lost.
- **Committing** gives the offset of the next message to read for each partition. The client says only whether it could send a commit, not whether Kafka took it. Where the group already has an offset, one that is refused means that messages are read twice. Where it has none, `commit` reads it back, and fails if there is still none after 5 seconds. A consumer that has stopped, or never started, fails to commit, rather than say nothing.
- **Asking for offsets** (`Offsets`). A consumer of the callback API that never joins the group asks for the offsets the group has, and an admin client for the ends of partitions. Two shorter ways are ruled out by mistakes in the client's native code. An admin client made from the consumer, with `dependentAdmin` or `AdminClient.createFrom`, copies the consumer's lock, so that a request made while the consumer reads may never be answered, nor time out, and the listener hangs. And an admin client's `listConsumerGroupOffsets` crashes the process when the broker answers `NOT_COORDINATOR` or `COORDINATOR_NOT_AVAILABLE`, which librdkafka [fixed](https://github.com/confluentinc/librdkafka/pull/5611) after 2.16.0, the version the client has. Each client is made when it is first needed, serves a whole look-up, with all its tries, or a whole commit, and is closed once its last request has ended, which stopping the consumer doesn't wait for.
- **Pausing** a partition and **resuming** it go on from the message after the last one given.
- **Stopping** disconnects, which revokes the member's partitions first, and writes a failure to leave the group cleanly to the system log. The client takes no commit from then on, so one from `handlers.revoked` fails, and so does one that is still reading its offsets back. The client waits for Kafka's answer to the commits it has sent before it leaves. So with a Kafka that is gone, stopping can take as long as the session timeout, and longer with one that takes connections but doesn't answer.
- **The client's log** goes to the system log: its warnings and errors at their level, the rest left out.

## 6. Errors (`Errors`)

`toKafkaError(error, about)` turns an error of the client into a `KafkaError`, read by its shape, since it may come from another realm, with the message `about: message`. Its `kafkaError` is librdkafka's name for the error, without its `ERR_` prefix, such as `UNKNOWN_TOPIC_OR_PART`, or, for one the client raised itself, `_MSG_TIMED_OUT`; an error of the callback API gives only its number, which the client's table of codes names. The codes are:

| Code                    | librdkafka's errors                                                        |
| ----------------------- | -------------------------------------------------------------------------- |
| `KAFKA_UNKNOWN_TOPIC`   | `UNKNOWN_TOPIC_OR_PART`, `_UNKNOWN_TOPIC`, `_UNKNOWN_PARTITION`            |
| `KAFKA_NOT_AUTHORIZED`  | `TOPIC_`, `GROUP_`, `CLUSTER_` and `TRANSACTIONAL_ID_AUTHORIZATION_FAILED` |
| `KAFKA_AUTHENTICATION`  | `_AUTHENTICATION`, `SASL_AUTHENTICATION_FAILED`                            |
| `KAFKA_TOO_LARGE`       | `MSG_SIZE_TOO_LARGE`, `RECORD_LIST_TOO_LARGE`                              |
| `KAFKA_CONNECTION`      | `_TRANSPORT`, `_ALL_BROKERS_DOWN`, `_RESOLVE`, `_SSL`                      |
| `KAFKA_TIMEOUT`         | `_TIMED_OUT`, `_MSG_TIMED_OUT`, `REQUEST_TIMED_OUT`                        |
| `KAFKA_ERROR`           | Any other                                                                  |
| `KAFKA_INVALID_REQUEST` | None: the connector's, for a request it can't send                         |

## Status

Implemented as above. `Settings`, `Formats`, `Errors` and `Client` are tested on their own. `KafkaProducer` and `KafkaConsumer` are tested against librdkafka's mock cluster, `test.mock.num.brokers`, which runs in the test's process, with its brokers on local ports (NFR-017): records written and read back with their keys, values and headers, in the order of their partitions; the partitions keys go to, as Java's murmur2 gives them; several records at once; a partition named, and records without a key or a value; topics that don't exist; records too large; a cluster that can't be reached; a member that takes over the partitions of one that left, from what it committed; a partition paused and resumed; and `latest`, with where it starts, with both protocols, a Kafka that doesn't say it at first, or at all, a request that never ends, a client that reads while Kafka is asked, a commit that Kafka doesn't take, and commits just before it stops, while it stops and after. The mock cluster creates a topic when a record is first sent to it, so the tests create theirs that way. Against Kafka itself, [end-to-end tests](../../qa/systems/Kafka.test.ts) run the connector and the listener, with `npm run test:systems kafka` (NFR-024): signing in with PLAIN and SCRAM, what Kafka refuses, where a group starts and goes on, partitions shared as members join and leave, and messages written in transactions. Not yet done: OAUTHBEARER, GSSAPI and IAM, transactions, and the Schema Registry's formats; see the [proposal's open questions](../../../docs/proposals/kafka.md#22-open-questions).
