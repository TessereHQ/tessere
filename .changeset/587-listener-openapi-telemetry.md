---
'@tessere/listener-openapi': minor
---

**Breaking:** An `OpenApiListener` no longer takes a `traced = [...]` list of the session's values: every span of a request's run holds them all, as `tessere.session.<name>`, so delete the line, as `tessere validate`'s fix does. The telemetry provider sets them once the span has started, so in library mode an application's own sampler no longer sees them, and a distribution's own provider that ignores `TelemetryService.session` no longer puts them there. Values of your own for its span are written in `Telemetry`, a block of Tessere's, as `Session` is.
