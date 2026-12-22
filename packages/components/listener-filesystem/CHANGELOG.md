# @tessere/listener-filesystem

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** The run of a change to a file is traced as the script is written: in the listener's span, `FilesystemListener(inbox)`, rather than `watch orders`, with the span of the watcher that took the change inside it, `Watcher(orders)`, which holds the run of what it calls, each with `tessere.block.type`, `tessere.block.id`, and where its block is written, as `code.file.path` and `code.line.number`. `tessere.watcher.id` and `tessere.file.event` stay on the listener's span, for sampling rules, queries and alerts that used the old name.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - Kafka and AMQP listeners, schedule and filesystem listeners and an app's commands take `Telemetry`, values of your own for their spans, as their routes, `Schedule`, `Watcher` and `Command` blocks do, and, while the operator captures `requests`, `params` or `results`, a span records the message, the change or the command's arguments and output, on a message that a route rejects or a run that fails.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `FilesystemListener` no longer takes a `traced = [...]` list of the session's values: every span of a run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.

### Patch Changes

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - The description of `Session`, in the manifest and the skill's chapter, says that its values go on every span of the change's run while telemetry is on, so that credentials stay out of it.

## 0.4.0

### Minor Changes

- [#502](https://github.com/TessereHQ/tessere/pull/502) [`1c5d91a`](https://github.com/TessereHQ/tessere/commit/1c5d91ae96be84b482ca5c77fdd5f868d65f0fa0) Thanks [@northern](https://github.com/northern)! - **Breaking:** A deletion is no longer held back for 100 ms and joined with a creation of the same file in that time into one `changed`: it is handled as soon as the listener sees it, so a file removed and written again is `deleted` and then `created` once the listener has seen it go, and a watcher with `on = ["created"]` handles it. A file replaced faster than that may still be one `changed`, so a watcher that must not miss a replaced file takes `changed` too. An editor's temporary files, such as `orders.csv~`, are now reported like any other file: leave them out with `ignore = ["**/*~"]`.

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - **Breaking:** In TypeScript, `new OpenApiListener(...)`, `new McpListener(...)`, `new ScheduleListener(...)` and `new FilesystemListener(...)` now take what may be left out, such as `description`, `session`, `traced`, `telemetry` and `debug`, in one last object, `OpenApiListenerOptions`, `McpListenerOptions`, `ScheduleListenerOptions` and `FilesystemListenerOptions`, as an `HttpListener` takes its own, rather than by position. A schedule listener's `config`, and a filesystem listener's `fileWatcherFactory`, are in it too. Scripts are not affected.

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#511](https://github.com/TessereHQ/tessere/pull/511) [`8f06954`](https://github.com/TessereHQ/tessere/commit/8f06954f0ecd80b93ae6824627240d1f9b90a580) Thanks [@northern](https://github.com/northern)! - A file that is already there when the listener starts, and is still being written, is now handled once its size has stayed the same for `settle`, as a file that arrives later is, instead of at once, half-written: as one `created` for a watcher with `existing`, and as one `changed` for a watcher without, which takes the rest of its write as before. The listener starts without waiting for such a file.

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `chokidar` to `^6.0.1`.

## 0.3.0

### Minor Changes

- [#410](https://github.com/TessereHQ/tessere/pull/410) [`6231e30`](https://github.com/TessereHQ/tessere/commit/6231e30a9037a4bb8619c65aa38625a851cd8831) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes services that handle each file dropped in a folder once, read and write files with the options of each operation, and test them.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
