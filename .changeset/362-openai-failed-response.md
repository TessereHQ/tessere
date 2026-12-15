---
'@tessere/model-openai': patch
---

An `OpenAIModel` call whose response fails, is cancelled, or stops before its end for a reason other than its length now fails with `MODEL_CALL_FAILED` and the provider's message, rather than give the text that had arrived as a complete answer. A response that OpenAI's content filter stopped is read as a refusal.
