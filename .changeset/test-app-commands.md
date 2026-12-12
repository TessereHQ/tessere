---
'@tessere/test': minor
'@tessere/app': minor
'@tessere/runtime': minor
---

Tests can run an app's commands: `Command(@id)` with its `args`, the command line after the command's name, runs the command as its app runs that line, and `Expect`'s `reply` checks its `exitCode`, and what it wrote to `stdout` and `stderr`, without color.
