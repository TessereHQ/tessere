# @tessere/listener-openapi

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A request's spans mirror the script, as the HTTP listener's do. Its server span is named for the listener, `OpenApiListener(orders-api)`, where it was named for its operation's path, `POST /orders`, which its `http.request.method` and `http.route` still give: sampling rules, queries and alerts keyed on the old span names must move to them, or to `tessere.operation.id`. Views built from server spans, such as Jaeger's Monitor tab, now show one operation for each listener rather than one for each route: choose its internal spans to see the `Route` spans, or break Tessere's metrics, such as `http.server.request.duration`, down by `http.route`. Inside it, the `Route` that implements the operation, each handler and responder tried, and a responder that replaces a response of the listener's own have spans of their own, named as the script writes them; one of the listener's own `Handlers` that a route reaches through an alias keeps its `@`, as `Handler(@check-token)`. A request for an operation without a `Route` has no span of a route.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A listener takes `Telemetry`, values of your own, each an expression of `request`, `session` and `config`, which go on the span of each request as `tessere.telemetry.<name>`, and a `Route` takes `Telemetry` for its own span. A value that fails adds nothing and is reported once as the `telemetry.failed` warning. While the operator captures `requests`, the span of a request carries its query, with values such as `token` as `REDACTED`, the headers the operator names, and the bodies of the request and the response, a stream by its type: on a request that failed, or that a route took and answered with a 4xx, under `failed`, and on every request under `always`.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** An `OpenApiListener` no longer takes a `traced = [...]` list of the session's values: every span of a request's run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.

### Patch Changes

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - The description of `Session`, in the manifest and the skill's chapter, says that its values go on every span of the request's run while telemetry is on, so that credentials stay out of it.

## 0.4.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - **Breaking:** In TypeScript, `new OpenApiListener(...)`, `new McpListener(...)`, `new ScheduleListener(...)` and `new FilesystemListener(...)` now take what may be left out, such as `description`, `session`, `traced`, `telemetry` and `debug`, in one last object, `OpenApiListenerOptions`, `McpListenerOptions`, `ScheduleListenerOptions` and `FilesystemListenerOptions`, as an `HttpListener` takes its own, rather than by position. A schedule listener's `config`, and a filesystem listener's `fileWatcherFactory`, are in it too. Scripts are not affected.

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#517](https://github.com/TessereHQ/tessere/pull/517) [`cb34e0d`](https://github.com/TessereHQ/tessere/commit/cb34e0dea2432b873ebcd23ab202d4f2542c8d65) Thanks [@northern](https://github.com/northern)! - A request whose client goes away before it is answered now ends as `request.cancelled`, sends nothing, and starts no further handler, workflow or agent, as a stream already did. `request.failed` for a replacing responder that fails no longer carries the `problems`, `status` or `allow` of the response it was replacing.

- [#512](https://github.com/TessereHQ/tessere/pull/512) [`56c55ac`](https://github.com/TessereHQ/tessere/commit/56c55ac24d43bd5639c454e6739a994f86e91707) Thanks [@northern](https://github.com/northern)! - A listener-level responder that replaces one of the listener's own answers, such as `bad-request`, is no longer checked against an operation's `default` response: where an operation documents only `default` for its status, the response is sent as written, instead of turning every refused request into a 500.

- [#522](https://github.com/TessereHQ/tessere/pull/522) [`dc473f4`](https://github.com/TessereHQ/tessere/commit/dc473f4521b1fe79a5282d461a35cf66da7999a9) Thanks [@northern](https://github.com/northern)! - A path with a bad percent escape, such as `/a/%zz`, gets the listener's own 400, `{ "message": "Bad Request" }`, which a `bad-request` responder replaces, and is logged as `request.malformed`, rather than the HTTP server's own answer, which nothing logged. A path parameter longer than 100 characters gets the listener's 414 the same way.

## 0.3.0

### Minor Changes

- [#410](https://github.com/TessereHQ/tessere/pull/410) [`6231e30`](https://github.com/TessereHQ/tessere/commit/6231e30a9037a4bb8619c65aa38625a851cd8831) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent serves and calls APIs from their OpenAPI documents, with what the document checks and what it leaves to the script, and tests them.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
