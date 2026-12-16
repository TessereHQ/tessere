---
'@tessere/model-anthropic': minor
'@tessere/model-openai': minor
---

**Breaking:** The `timeout` of an `AnthropicModel` and an `OpenAIModel` is now the longest silence, before the reply begins and within it, rather than the time one call may take, as a `BedrockModel`'s already is. A reply that stops halfway now fails the call after `timeout` milliseconds, with `MODEL_CALL_FAILED`, instead of holding it for as long as the connection lasts, while a long reply that keeps coming is never cut off. A reply that stalls before a client following the run was shown any of its text is tried again, up to `retryCount` times.
