---
'@tessere/model-anthropic': patch
---

Updates `@anthropic-ai/sdk` to `^1.24.0`. A reply that Claude ends because its output didn't match the schema asked for now fails the call with `MODEL_CALL_FAILED`, rather than being taken as an answer or having its tool calls run.
