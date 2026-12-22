# @tessere/listener-kafka

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A message's spans mirror the script. Its consumer span is named for the listener, `KafkaListener(orders)`, where it was named for its topic, `process shop.orders`, which its `messaging.destination.name` still gives: sampling rules, queries and alerts keyed on the old span names must move to it. The routes of its topic are now tried inside it, each in a span of its own, `Route(placed)`, with the result of its condition as `tessere.condition`, and the route that takes the message holds the runs of the workflow or agent it calls, a run again after a failure beside the one before it. A message that no route takes now has a span too, with `tessere.outcome` `skipped` and a false `Route` for each route of its topic. Each span gives its block as `tessere.block.type` and `tessere.block.id`, and where it is written as `code.file.path` and `code.line.number`. `tessere.route.id` stays on the consumer span, but is set only once its routes have been tried, no longer when the span starts, so a sampler that read it then no longer sees it: sample by `messaging.destination.name` instead. The listener's events are emitted in the consumer span.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - Kafka and AMQP listeners, schedule and filesystem listeners and an app's commands take `Telemetry`, values of your own for their spans, as their routes, `Schedule`, `Watcher` and `Command` blocks do, and, while the operator captures `requests`, `params` or `results`, a span records the message, the change or the command's arguments and output, on a message that a route rejects or a run that fails.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.

- [#584](https://github.com/TessereHQ/tessere/pull/584) [`2a6f1da`](https://github.com/TessereHQ/tessere/commit/2a6f1dae0780e096f5dd0a7402d86bc342bcc9a8) Thanks [@northern](https://github.com/northern)! - While the operator captures `conditions`, the span of a route whose condition was tested carries what its condition read, as `tessere.condition.reads`, on a route that rejects its message, or on every route under `always`, with the headers that hold credentials and `vars` as `REDACTED`.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `KafkaListener` no longer takes a `traced = [...]` list of the session's values: every span of a message's run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.

### Patch Changes

- [#567](https://github.com/TessereHQ/tessere/pull/567) [`d64128e`](https://github.com/TessereHQ/tessere/commit/d64128e06abf6ce4458bd96658fcb7c40da53534) Thanks [@northern](https://github.com/northern)! - The span of a message, a request or a call starts on the same clock as the spans under it, so that it never starts after them in a trace.

- [#568](https://github.com/TessereHQ/tessere/pull/568) [`b7d7331`](https://github.com/TessereHQ/tessere/commit/b7d7331fc8d6cc7eec02bdffa24ccb51afc42720) Thanks [@northern](https://github.com/northern)! - A message rejected because its call's parameters can't be mapped, or because the workflow refuses them, now has `mapping` or `parameters` as the `error.type` of its `messaging.process.duration`, as on its span, instead of the kind of its call.

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - The description of `Session`, in the manifest and the skill's chapter, says that its values go on every span of the message's run while telemetry is on, so that credentials stay out of it.

## 0.4.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#524](https://github.com/TessereHQ/tessere/pull/524) [`3e639e7`](https://github.com/TessereHQ/tessere/commit/3e639e7f9c1ed7010cd5630155bd950531bc9fd3) Thanks [@northern](https://github.com/northern)! - A Kafka connector or listener whose password Kafka refuses now stops the service's start at once with `KAFKA_AUTHENTICATION`, rather than with `KAFKA_CONNECTION` once its timeout or its retries end.

- [#521](https://github.com/TessereHQ/tessere/pull/521) [`227304e`](https://github.com/TessereHQ/tessere/commit/227304e66c170c3d6127141c7b368c3ce96c9872) Thanks [@northern](https://github.com/northern)! - `tessere validate` now reports a Kafka route's failure settings that don't go together, which stopped the service from starting: a `retryCount` with `onFailure = "retry"`, a `deadLetter` without `onFailure = "dead-letter"`, and `dead-letter` without a `deadLetter`.

## 0.3.0

### Minor Changes

- [#387](https://github.com/TessereHQ/tessere/pull/387) [`4b683bc`](https://github.com/TessereHQ/tessere/commit/4b683bc065dce8f6f7256b4838d381a89e888051) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes services that read Kafka topics without losing messages or stopping at a bad one, steps that send messages, and their tests.

### Patch Changes

- [#391](https://github.com/TessereHQ/tessere/pull/391) [`4af4912`](https://github.com/TessereHQ/tessere/commit/4af4912d19f13b41fe506dd72fbb1fbc8d2492de) Thanks [@northern](https://github.com/northern)! - A `KafkaListener` whose group is new to a topic no longer skips messages after a restart. With `startFrom = "latest"`, the default, the group keeps its place from the moment it first gets a partition, so a message that was being retried when the service stopped, or that came while it was down, is handled at the next start. If Kafka can't say where the group starts, or doesn't take that place, the listener tries again, and the system log says so.

- [#392](https://github.com/TessereHQ/tessere/pull/392) [`dabd21c`](https://github.com/TessereHQ/tessere/commit/dabd21c2664397cee53bdc24913ba6d7b595bf08) Thanks [@northern](https://github.com/northern)! - A `KafkaListener` that stops waits for the runs in progress once, for `drainTimeout` in all, where it could wait twice as long, and commits each message whose run has ended by the time it leaves its group. A message whose run ends later is handled again at the next start, as before. When Kafka doesn't answer, the listener gives its last commit 5 seconds before it goes on to leave its group.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
