---
'@tessere/core': minor
---

`Secrets`, which masks the values of a script's secrets as `‹secret›` in a text or in every string of a value, is Core's, so that a telemetry provider can mask them as the debug session does. A provider's `start` may be given the secrets as `TelemetryService.secrets`, which it reads when it records, since they are read as the service is built; a provider that ignores them keeps working.
