# @tessere/app

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A command's run is traced as the script is written: its span is named `Command(hello)`, rather than `command hello`, with `tessere.block.type`, `tessere.block.id`, and where the command is written, as `code.file.path` and `code.line.number`, and each output tried has a span inside it, `Output(done)`, or `Output(@json)` for one of the app's that a command reaches through a reference, with its condition's result as `tessere.condition`. `tessere.command.id` stays on the command's span, for sampling rules, queries and alerts that used the old name.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - Kafka and AMQP listeners, schedule and filesystem listeners and an app's commands take `Telemetry`, values of your own for their spans, as their routes, `Schedule`, `Watcher` and `Command` blocks do, and, while the operator captures `requests`, `params` or `results`, a span records the message, the change or the command's arguments and output, on a message that a route rejects or a run that fails.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.

- [#584](https://github.com/TessereHQ/tessere/pull/584) [`2a6f1da`](https://github.com/TessereHQ/tessere/commit/2a6f1dae0780e096f5dd0a7402d86bc342bcc9a8) Thanks [@northern](https://github.com/northern)! - While the operator captures `conditions`, the span of an output whose condition was tested carries what its condition read, as `tessere.condition.reads`, on an output that fails, or on every output under `always`, with what the command's workflow or agent marks `sensitive` as `‹sensitive›` and `vars` as `REDACTED`. The failed output written for a command whose arguments were refused is refused too, as the command is, so that under the default `failed` its span shows what its condition read.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `Command` no longer takes a `traced = [...]` list of the session's values: every span of its run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.

### Patch Changes

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - The description of `Session`, in the manifest and the skill's chapter, says that its values go on every span of the command's run while telemetry is on, so that credentials stay out of it.

## 0.4.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.

### Patch Changes

- [#523](https://github.com/TessereHQ/tessere/pull/523) [`d3a72e7`](https://github.com/TessereHQ/tessere/commit/d3a72e729cab3d976e85071c8fb48d75511bd165) Thanks [@northern](https://github.com/northern)! - An app answers `--help`, `--version` and an empty line even when a variable that its `Config` needs isn't set. A line that runs a command still fails, naming the variable.

## 0.3.0

### Minor Changes

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes command-line apps and SQL that work.

- [#346](https://github.com/TessereHQ/tessere/pull/346) [`b8a62d9`](https://github.com/TessereHQ/tessere/commit/b8a62d9f072e689a315c0ddc9d035548b536c2ce) Thanks [@northern](https://github.com/northern)! - Tests can run an app's commands: `Command(@id)` with its `args`, the command line after the command's name, runs the command as its app runs that line, and `Expect`'s `reply` checks its `exitCode`, and what it wrote to `stdout` and `stderr`, without color.

### Patch Changes

- [#397](https://github.com/TessereHQ/tessere/pull/397) [`7afe52f`](https://github.com/TessereHQ/tessere/commit/7afe52ff51e972d035eba1b0fd3a5475d8ac1c76) Thanks [@northern](https://github.com/northern)! - The skill's chapter on apps says that `--help` after the name of a command shows that command's help, with its options.

## 0.2.0

### Minor Changes

- [#343](https://github.com/TessereHQ/tessere/pull/343) [`119ec12`](https://github.com/TessereHQ/tessere/commit/119ec12894b3a990585951b9a47f9052dfecd2bc) Thanks [@northern](https://github.com/northern)! - `App`, the root of a script that describes a command-line app: its commands map a command line's arguments and options to a workflow or an agent, and write what it gives to stdout or stderr, with an exit code, and their help, `--version` and mistakes work as the `tessere` command's.
