---
'@tessere/telemetry-otel': minor
---

An operator can capture the values that workflows and steps handle on their spans, to troubleshoot an incident: `TESSERE_TELEMETRY_CAPTURE` names the kinds, `params`, `results` and `outputs`, or `all`, and `TESSERE_TELEMETRY_CAPTURE_WHEN` when, `failed`, on spans that failed, by default, or `always`. Nothing is captured unless a kind is named. Values are recorded with the script's secrets masked, cut to valid JSON, and at most 32 attributes and 32 KiB a span, with `tessere.capture.dropped` counting what was left out. A kind the engine doesn't capture stops the service from starting, the record of the start names what spans capture, and the engine warns when the settings are set while telemetry is off. The values of a block's `Telemetry` are recorded as `tessere.telemetry.<name>`. A service in TypeScript gives the settings as `capture` and `captureWhen` among the engine's options.
