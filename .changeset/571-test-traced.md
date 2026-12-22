---
'@tessere/test': minor
'@tessere/runtime': minor
---

`tessere test` runs each test with telemetry on, through a recording that exports nothing, so that the `Telemetry` values of what it runs are evaluated, and a test fails when one of them fails, pointing at its expression.
