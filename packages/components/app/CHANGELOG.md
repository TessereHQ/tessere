# @tessere/app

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
