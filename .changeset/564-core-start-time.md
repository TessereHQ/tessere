---
'@tessere/core': patch
---

`SpanOptions.startTime`, and the time a span is ended at, are documented on the performance clock, `performance.timeOrigin + performance.now()`, on which the telemetry times its spans, and `RecordingTelemetry` starts its spans on it, and never ends one before its start.
