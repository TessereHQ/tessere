---
'@tessere/dsl': minor
---

**Breaking:** `tessere validate` refuses a `traced` on a block that takes `Telemetry`, with a fix. A listener's or a command's list of the session's values is removed, since every span of a run now holds them all: a script that wrote `traced = ["requestId"]` deletes the line. A map of values is written `Telemetry`, a block of Tessere's, with the same values below it. `Telemetry`'s names are checked wherever it is written. A component that declares a `traced` of its own keeps it.
