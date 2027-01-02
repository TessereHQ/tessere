# @tessere/listener-schedule

## 0.6.1

### Patch Changes

- [#616](https://github.com/TessereHQ/tessere/pull/616) [`9fa741e`](https://github.com/TessereHQ/tessere/commit/9fa741ea959a571290156e8e5824b4753d25a331) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `croner` to `^11.2.1`.

## 0.6.0

### Minor Changes

- [#594](https://github.com/TessereHQ/tessere/pull/594) [`ec91e78`](https://github.com/TessereHQ/tessere/commit/ec91e78e8560874652031c7bfcb2a94455d8b2ab) Thanks [@dependabot](https://github.com/apps/dependabot)! - **Breaking:** A cron expression with a stepped range that ends outside its field, such as `1-60/10 * * * *` or `0 1-24/2 * * *`, is now refused when the service starts, where it used to be accepted. End the range within the field, as `1-59/10` or `1-23/2`. Updates `croner` to `^11.2.0`.

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A schedule's run is traced as the script is written: in the listener's span, `ScheduleListener(jobs)`, rather than `schedule nightly`, with the schedule's span inside it, `Schedule(nightly)`, which holds the run of what it calls, each with `tessere.block.type`, `tessere.block.id`, and where its block is written, as `code.file.path` and `code.line.number`. `tessere.schedule.id` stays on the listener's span, for sampling rules, queries and alerts that used the old name.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - Kafka and AMQP listeners, schedule and filesystem listeners and an app's commands take `Telemetry`, values of your own for their spans, as their routes, `Schedule`, `Watcher` and `Command` blocks do, and, while the operator captures `requests`, `params` or `results`, a span records the message, the change or the command's arguments and output, on a message that a route rejects or a run that fails.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `ScheduleListener` no longer takes a `traced = [...]` list of the session's values: every span of a run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.

### Patch Changes

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - The description of `Session`, in the manifest and the skill's chapter, says that its values go on every span of the run's run while telemetry is on, so that credentials stay out of it.

## 0.4.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - **Breaking:** In TypeScript, `new OpenApiListener(...)`, `new McpListener(...)`, `new ScheduleListener(...)` and `new FilesystemListener(...)` now take what may be left out, such as `description`, `session`, `traced`, `telemetry` and `debug`, in one last object, `OpenApiListenerOptions`, `McpListenerOptions`, `ScheduleListenerOptions` and `FilesystemListenerOptions`, as an `HttpListener` takes its own, rather than by position. A schedule listener's `config`, and a filesystem listener's `fileWatcherFactory`, are in it too. Scripts are not affected.

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#549](https://github.com/TessereHQ/tessere/pull/549) [`7250068`](https://github.com/TessereHQ/tessere/commit/7250068a77ebddda3abc1a02ea3dc909ecb9bc5c) Thanks [@northern](https://github.com/northern)! - Expressions work with dates and times with Tessere's own helpers, in every distribution and every engine, so a distribution needs no date library of its own: `util.std.date` takes a date as ISO 8601 text, epoch milliseconds or a `Date`, such as a database's driver gives, and gives ISO text of the same kind, a plain date, a plain time, a plain date-time, an instant or a date-time in a time zone. It adds and subtracts durations, given as `P1D` or `{ days: 1 }`, across summer time, counts the whole units between two dates with `diff` and gives the duration with `between`, compares with `compare`, `isBefore`, `isAfter` and `isSame`, moves to the start or end of a unit, rounds and sets fields, converts between time zones and kinds, gives the parts of a date, such as its day of the week and ISO week, and epoch milliseconds, writes a date with the tokens of Day.js, as `util.std.date.format(time, "YYYY-MM-DD HH:mm", "Europe/Amsterdam")`, or for a locale with `formatLocale`. There is no current time. Text that isn't a date, such as `2026-02-30`, an unknown time zone, unit or token, and a value a function can't take fail the expression with a clear error; `isValid` asks first. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

## 0.3.0

### Minor Changes

- [#410](https://github.com/TessereHQ/tessere/pull/410) [`6231e30`](https://github.com/TessereHQ/tessere/commit/6231e30a9037a4bb8619c65aa38625a851cd8831) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes schedules and their tests that run when they should, in the time zone they should, and templates in Mustache and expressions in CoffeeScript that give what they should.

## 0.2.1

### Patch Changes

- [#307](https://github.com/TessereHQ/tessere/pull/307) [`80005f6`](https://github.com/TessereHQ/tessere/commit/80005f6cc273d1efe125e167f1a8562558c74477) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `croner` to `^11.1.0`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
