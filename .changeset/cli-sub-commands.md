---
'@tessere/cli': minor
---

**Breaking:** A command can sit in a group, as `export skills`: a `CommandGroup` has a `name`, a `description` and its own `commands`, and `runProgram` follows the line through the groups, shows the help of a group that a line ends at, and gives `run` the command's `path`, such as `['export', 'skills']`. `Interpreter` gains `getSelection()`. A `Program`'s `commands` are now `(Command | CommandGroup)[]`, so code that reads `program.commands` as `Command[]` no longer compiles: it must allow for a `CommandGroup`.
