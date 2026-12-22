# @tessere/listener-grpc

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A call's spans mirror the script. Its server span is named for the listener, `GrpcListener(api)`, where it was named for its method, `shop.v1.Orders/PlaceOrder`, which its `rpc.service` and `rpc.method` still give: sampling rules, queries and alerts keyed on the old span names must move to them. Inside it, the route that takes the call, `Route(place-order)`, each handler and responder tried, and a responder that replaces an answer of the listener's own, such as `Responder(internal)`, have spans of their own, named as the script writes them, with `tessere.condition` for a responder's condition. One of the listener's own `Handlers` or `Responders` that a route reaches through an alias keeps its `@`, as `Handler(@check-token)`. Each span gives its block as `tessere.block.type` and `tessere.block.id`, and where it is written as `code.file.path` and `code.line.number`.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - The GraphQL, gRPC, SOAP and MCP listeners take `Telemetry`, values of your own, which go on the span of each request or call as `tessere.telemetry.<name>`, and so do their `Query`, `Mutation` and `Field` blocks, routes and tools. While the operator captures `requests`, the span of a request or call that failed, or that a route took and answered as the client's fault, such as a gRPC `NOT_FOUND`, a SOAP `Sender` fault, a GraphQL `Error` of the script's or an MCP tool's arguments it refused, carries the headers or metadata the operator names and what it received and answered, never a tool's arguments or result.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.

- [#584](https://github.com/TessereHQ/tessere/pull/584) [`2a6f1da`](https://github.com/TessereHQ/tessere/commit/2a6f1dae0780e096f5dd0a7402d86bc342bcc9a8) Thanks [@northern](https://github.com/northern)! - With the kind `conditions` of `TESSERE_TELEMETRY_CAPTURE`, a responder's span records what its condition read, as `tessere.condition.reads`, so that a trace shows why a call was answered as it was: a path in `vars` or metadata that holds credentials is `REDACTED`, and what the called workflow's `Result` marks `sensitive` is `‹sensitive›`. A responder that answers with a status that is the client's, such as `NOT_FOUND`, is refused, as its route is, so that under the default `failed` its span shows what its condition read.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `GrpcListener` no longer takes a `traced = [...]` list of the session's values: every span of a call's run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.

### Patch Changes

- [#567](https://github.com/TessereHQ/tessere/pull/567) [`d64128e`](https://github.com/TessereHQ/tessere/commit/d64128e06abf6ce4458bd96658fcb7c40da53534) Thanks [@northern](https://github.com/northern)! - The span of a message, a request or a call starts on the same clock as the spans under it, so that it never starts after them in a trace.

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - The description of `Session`, in the manifest and the skill's chapter, says that its values go on every span of the call's run while telemetry is on, so that credentials stay out of it.

## 0.4.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#497](https://github.com/TessereHQ/tessere/pull/497) [`c902cc4`](https://github.com/TessereHQ/tessere/commit/c902cc4631bf9fee46711c057d61fb68c2e3f357) Thanks [@northern](https://github.com/northern)! - When a responder of the listener that replaces one of its own answers fails itself, `request.failed` no longer carries the `problems` or the `error` of the answer it was replacing, such as parameters a workflow rejected or a message that can't be read, only why the responder failed.

- [#513](https://github.com/TessereHQ/tessere/pull/513) [`5429621`](https://github.com/TessereHQ/tessere/commit/5429621de24cd540c304265888a9a479773afc92) Thanks [@northern](https://github.com/northern)! - The docs now say how metadata sent more than once under one name arrives: as one text, its values joined with `, `, such as `"a, b"`, as HTTP/2 gives it, and as a list only under a name that ends in `-bin`. In a test of a `GrpcListener`, metadata given as a list now reaches the route as one text joined the same way, and the reply's metadata is joined likewise, as a real call gives them.

## 0.3.0

### Minor Changes

- [#400](https://github.com/TessereHQ/tessere/pull/400) [`d64823e`](https://github.com/TessereHQ/tessere/commit/d64823ed1484815aa0bbb287895d5febb6d1adc9) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes gRPC services, calls of them and their tests that work, with the values that a `.proto` file gives.

### Patch Changes

- [#400](https://github.com/TessereHQ/tessere/pull/400) [`d64823e`](https://github.com/TessereHQ/tessere/commit/d64823ed1484815aa0bbb287895d5febb6d1adc9) Thanks [@northern](https://github.com/northern)! - `tessere export components` and the editor say what a `GrpcListener` answers when a workflow's or an agent's `Params` refuse a call's parameters: `INTERNAL`, as a mistake in the script, and not `INVALID_ARGUMENT`.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
