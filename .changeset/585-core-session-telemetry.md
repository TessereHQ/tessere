---
'@tessere/core': minor
---

A telemetry provider can give each span the session it starts in: `TelemetryService.session` gives the session of the code running now, and `sessionTelemetry` writes its attributes, masked, cut and capped by `SESSION_BUDGET`. `RecordingTelemetry` records each span's session as `session`, so that a component's tests check that it starts its spans in the execution's context.
