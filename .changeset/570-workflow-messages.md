---
'@tessere/workflow': patch
---

A condition that gives neither `true` nor `false`, and a `LogStep` message that isn't text, fail with a message that says what kind of value they gave, such as `text` or `a number`, rather than the value, which could be personal data or a secret, and reached the logs and the trace.
