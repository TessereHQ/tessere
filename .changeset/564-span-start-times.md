---
'@tessere/telemetry-otel': patch
---

Spans are timed to a fraction of a millisecond and in order within a trace, so that a child never starts before its parent and siblings keep their order, and each trace is anchored to the wall clock when it starts, so that its spans line up with log records and with other services' spans, however long the service has run.
