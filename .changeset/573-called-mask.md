---
'@tessere/core': minor
'@tessere/schema': minor
'@tessere/workflow': minor
'@tessere/agent': minor
---

A workflow's signature says whether any of its schemas, or a workflow or an agent that one of its steps calls, at any depth, marks a value `sensitive`, as `holdsSensitive`, and `@tessere/schema`'s `calledMask` and `callees` give a block's `Telemetry` values the mask of a value that reads the result of a workflow or an agent it calls, by that callee's `Result`.
