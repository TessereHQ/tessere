---
'@tessere/model-anthropic': minor
---

With `TESSERE_TELEMETRY_CAPTURE=prompts`, experimental, the span of each call to the model carries its instructions, the messages it was sent and its reply, as OpenTelemetry's `gen_ai.system_instructions`, `gen_ai.input.messages` and `gen_ai.output.messages`.
