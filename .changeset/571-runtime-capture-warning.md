---
'@tessere/runtime': minor
---

A service warns at start when its distribution's telemetry provider can't record the values of events while telemetry is on, and `TESSERE_TELEMETRY_CAPTURE` is set or a block of the script has `Telemetry`, since its spans then hold none of them.
