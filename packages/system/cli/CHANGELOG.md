# @tessere/cli

## 0.5.0

### Minor Changes

- [#523](https://github.com/TessereHQ/tessere/pull/523) [`d3a72e7`](https://github.com/TessereHQ/tessere/commit/d3a72e729cab3d976e85071c8fb48d75511bd165) Thanks [@northern](https://github.com/northern)! - `answersWithoutCommand(args)` tells whether `runProgram` answers a line without running a command, as for `--help`, `--version` and an empty line, so that a program can answer it without what its commands need.

## 0.4.0

### Minor Changes

- [#397](https://github.com/TessereHQ/tessere/pull/397) [`7afe52f`](https://github.com/TessereHQ/tessere/commit/7afe52ff51e972d035eba1b0fd3a5475d8ac1c76) Thanks [@northern](https://github.com/northern)! - `--help` after the name of a command shows that command's help, with its description and its options, such as `tessere run --help`, where it showed the general help. After a group, it shows the group's help.

- [#397](https://github.com/TessereHQ/tessere/pull/397) [`7afe52f`](https://github.com/TessereHQ/tessere/commit/7afe52ff51e972d035eba1b0fd3a5475d8ac1c76) Thanks [@northern](https://github.com/northern)! - **Breaking:** A command can sit in a group, as `export skills`: a `CommandGroup` has a `name`, a `description` and its own `commands`, and `runProgram` follows the line through the groups, shows the help of a group that a line ends at, and gives `run` the command's `path`, such as `['export', 'skills']`. `Interpreter` gains `getSelection()`. A `Program`'s `commands` are now `(Command | CommandGroup)[]`, so code that reads `program.commands` as `Command[]` no longer compiles: it must allow for a `CommandGroup`.

## 0.3.0

### Minor Changes

- [#343](https://github.com/TessereHQ/tessere/pull/343) [`119ec12`](https://github.com/TessereHQ/tessere/commit/119ec12894b3a990585951b9a47f9052dfecd2bc) Thanks [@northern](https://github.com/northern)! - `runProgram` runs a CLI definition for a command line, answering `--help`, `--version` and a line it can't read itself, and gives the exit code; `standardOptions` gives the `--quiet`, `--nocolor`, `--version` and `--help` that every program built on the CLI has.

## 0.2.1

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - The package's homepage and repository links lead to its new folder in the repository, `packages/system`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
