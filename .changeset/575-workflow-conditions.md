---
'@tessere/workflow': minor
---

With `conditions` captured, the span of a step with a condition, and of an `AssertStep`, holds what its condition read, as `tessere.condition.reads`, such as `{"state.order.status":"awaiting stock"}`, also when the condition fails, and a `SwitchStep`'s span the value it switched on, as `tessere.switch.value`, each masked as the step's `Telemetry` values are: `‹sensitive›` where a schema marks what it reads `sensitive`.
