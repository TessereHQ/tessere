---
'@tessere/core': minor
---

A component can put the values of an event on its spans, for troubleshooting: the values a script names for a block, with `traced(span, values)`, and the kinds of values the operator captures, `params`, `results`, `outputs` and the others of `CaptureKind`, with `captures(telemetry, kind)` and `capture(span, kind, values)`, which the span builds only when it ends, if it qualifies. They record nothing with a telemetry provider that doesn't capture, which keeps working. `tracedAttributes` and `capturedAttributes` are how a provider writes these values: with the script's secrets masked before the value is written, cut to valid JSON that marks what was cut, and within a budget of 32 attributes and 32 KiB a span. `RecordingTelemetry` takes the kinds to capture, and when, so that a component's tests check what it captures, and that it builds nothing for what isn't captured. A resolver says what its value reads, as `reads` and `readsComplete`.
