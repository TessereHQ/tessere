---
'@tessere/listener-amqp': minor
---

While the operator captures `conditions`, the span of a route whose condition was tested carries what its condition read, as `tessere.condition.reads`, on a route that rejects its message, or on every route under `always`, with the application properties that hold credentials and `vars` as `REDACTED`.
