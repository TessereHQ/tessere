---
'@tessere/model-anthropic': patch
'@tessere/model-bedrock': patch
---

A `Result` with a `map(...)`, or an object with `additionalProperties = true`, is asked for in the model's instructions, since structured output takes only closed objects, so the model is no longer told that there are no keys to give.
