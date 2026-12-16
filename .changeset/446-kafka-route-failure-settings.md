---
'@tessere/listener-kafka': patch
---

`tessere validate` now reports a Kafka route's failure settings that don't go together, which stopped the service from starting: a `retryCount` with `onFailure = "retry"`, a `deadLetter` without `onFailure = "dead-letter"`, and `dead-letter` without a `deadLetter`.
