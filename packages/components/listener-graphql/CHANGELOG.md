# @tessere/listener-graphql

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A request's spans mirror the script. Its server span is named for the listener, `GraphqlListener(api)`, where it was named `POST /graphql`, then renamed for the client's operation, `query Orders`, which its `graphql.operation.type` and `graphql.operation.name` still give: sampling rules, queries and alerts keyed on the old span names must move to them. Inside it, each field that a resolver resolves has a span, `Query(orders)`, `Mutation(placeOrder)` or `Field(Order.customer)`, nested as the response nests, which the items of a list share, with how many it resolved as `tessere.field.count`, and how many failed as `tessere.field.failed`. Each handler and error tried for a field has a span too, with `tessere.condition` for an error's condition, and so has an error of the listener's that replaces `internal` or `not-implemented`, where it answers. One of the listener's own `Handlers` or `Errors` that a resolver reaches through an alias keeps its `@`, as `Handler(@check-token)`. Each span gives its block as `tessere.block.type` and `tessere.block.id`, and where it is written as `code.file.path` and `code.line.number`.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - The GraphQL, gRPC, SOAP and MCP listeners take `Telemetry`, values of your own, which go on the span of each request or call as `tessere.telemetry.<name>`, and so do their `Query`, `Mutation` and `Field` blocks, routes and tools. While the operator captures `requests`, the span of a request or call that failed, or that a route took and answered as the client's fault, such as a gRPC `NOT_FOUND`, a SOAP `Sender` fault, a GraphQL `Error` of the script's or an MCP tool's arguments it refused, carries the headers or metadata the operator names and what it received and answered, never a tool's arguments or result.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.

- [#584](https://github.com/TessereHQ/tessere/pull/584) [`2a6f1da`](https://github.com/TessereHQ/tessere/commit/2a6f1dae0780e096f5dd0a7402d86bc342bcc9a8) Thanks [@northern](https://github.com/northern)! - With `TESSERE_TELEMETRY_CAPTURE=conditions`, the span of an `Error` whose condition was tested records what the condition read, as `tessere.condition.reads`, so that a trace shows why a field was answered with an error, or wasn't: a value of `vars` and a header that holds credentials are `REDACTED`, and what a workflow's or an agent's `Result` marks `sensitive` is `‹sensitive›`. An `Error` that answers a field is refused, as the field is, so that under the default `failed` its span shows what its condition read.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `GraphqlListener` no longer takes a `traced = [...]` list of the session's values: every span of a request's run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.

### Patch Changes

- [#567](https://github.com/TessereHQ/tessere/pull/567) [`d64128e`](https://github.com/TessereHQ/tessere/commit/d64128e06abf6ce4458bd96658fcb7c40da53534) Thanks [@northern](https://github.com/northern)! - The span of a message, a request or a call starts on the same clock as the spans under it, so that it never starts after them in a trace.

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - The description of `Session`, in the manifest and the skill's chapter, says that its values go on every span of the request's run while telemetry is on, so that credentials stay out of it.

## 0.4.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#485](https://github.com/TessereHQ/tessere/pull/485) [`280eb91`](https://github.com/TessereHQ/tessere/commit/280eb91dabeafafffae49ab3292b99e1fe471912) Thanks [@northern](https://github.com/northern)! - When the error that replaces `internal` fails itself, `field.failed` no longer carries the `problems` of the parameters or value it was replacing, only the error that failed.

- [#501](https://github.com/TessereHQ/tessere/pull/501) [`231ff48`](https://github.com/TessereHQ/tessere/commit/231ff485fc7940aad11636f54f5d9a2a961e6a8a) Thanks [@northern](https://github.com/northern)! - In `tessere test`, a GraphQL query whose fields run the same workflow at once, such as a field of each item of a list, or workflows that share a definition, is answered as the service answers it, instead of failing with `Internal error` because the workflow "depends on itself". Its chapter of the agent skill no longer says to mock the workflow.

## 0.3.0

### Minor Changes

- [#400](https://github.com/TessereHQ/tessere/pull/400) [`d64823e`](https://github.com/TessereHQ/tessere/commit/d64823ed1484815aa0bbb287895d5febb6d1adc9) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes GraphQL APIs, calls of other systems' GraphQL APIs and their tests that work.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - GraphiQL's page keeps the copyright notice of GraphiQL's example, and carries GraphiQL's MIT licence, in a comment before its markup.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
