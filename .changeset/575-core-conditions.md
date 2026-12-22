---
'@tessere/core': minor
---

A component can capture why a branch was taken, under the kind `conditions`: `captureConditionReads(telemetry, span, condition, context, mask)` gives a block's span what its condition read, as `tessere.condition.reads`, a map from each path to its value, with a path of `vars` as `REDACTED`, each other path masked as the block's `Telemetry` values are, and the whole as `REDACTED` for a condition whose expression engine can't tell all it reads. `conditionReads` and `readValue`, for a value such as a switch's, are the helpers it uses.
