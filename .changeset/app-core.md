---
'@tessere/core': minor
---

The root of a script can be a command-line app, `IApp`, which runs once for each command line, beside a service, `IService`: both extend `IRoot`, and `isApp` and `isService` tell them apart. Breakpoints go on commands, of kind `command`.
