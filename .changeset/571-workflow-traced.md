---
'@tessere/workflow': minor
---

A workflow and each of its steps take `Telemetry`, values such as `order = {{ params.id }}`, which go on their spans in a trace as `tessere.telemetry.<name>` while telemetry is on, so that a trace can be found by what it was about and explains what happened. A step reads its own value under its id, also when it failed. A value that reads what a schema marks `sensitive` is recorded as `‹sensitive›`, and one that fails records nothing, never fails the step, and is reported once as a `telemetry.failed` warning and counted in `tessere.telemetry.failures`. With `TESSERE_TELEMETRY_CAPTURE`, a run's span captures its parameters (`params`) and its result (`results`), and each step's span its output (`outputs`), masked by their schemas, also those that a schema refused.
