---
'@tessere/telemetry-otel': minor
---

An operator can capture a model's messages and the arguments and results of tool calls, with the kind `prompts` of `TESSERE_TELEMETRY_CAPTURE`, which is experimental, as OpenTelemetry's conventions for generative AI are, and which `all` now includes. A service warns when it starts if `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` or `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` is set, which Tessere ignores: only `TESSERE_TELEMETRY_CAPTURE` decides what its spans hold.
