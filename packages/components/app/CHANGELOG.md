# @tessere/app

## 0.3.0

### Minor Changes

- [#384](https://github.com/TessereHQ/tessere/pull/384) [`8d7d8e6`](https://github.com/TessereHQ/tessere/commit/8d7d8e65540779ac181f7726f0808095ce7f740d) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes command-line apps and SQL that work.

- [#346](https://github.com/TessereHQ/tessere/pull/346) [`b8a62d9`](https://github.com/TessereHQ/tessere/commit/b8a62d9f072e689a315c0ddc9d035548b536c2ce) Thanks [@northern](https://github.com/northern)! - Tests can run an app's commands: `Command(@id)` with its `args`, the command line after the command's name, runs the command as its app runs that line, and `Expect`'s `reply` checks its `exitCode`, and what it wrote to `stdout` and `stderr`, without color.

### Patch Changes

- [#397](https://github.com/TessereHQ/tessere/pull/397) [`7afe52f`](https://github.com/TessereHQ/tessere/commit/7afe52ff51e972d035eba1b0fd3a5475d8ac1c76) Thanks [@northern](https://github.com/northern)! - The skill's chapter on apps says that `--help` after the name of a command shows that command's help, with its options.

## 0.2.0

### Minor Changes

- [#343](https://github.com/TessereHQ/tessere/pull/343) [`119ec12`](https://github.com/TessereHQ/tessere/commit/119ec12894b3a990585951b9a47f9052dfecd2bc) Thanks [@northern](https://github.com/northern)! - `App`, the root of a script that describes a command-line app: its commands map a command line's arguments and options to a workflow or an agent, and write what it gives to stdout or stderr, with an exit code, and their help, `--version` and mistakes work as the `tessere` command's.
