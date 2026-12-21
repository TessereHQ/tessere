---
'@tessere/model-anthropic': minor
---

**Breaking:** Each call's span is named after the model as the script reaches it, such as `AnthropicModel(@claude)` for a step's `model = @claude`, where it was `chat <model>`, and says where the model is written, as `code.file.path` and `code.line.number`. It is the child of the agent's run or of the prompt step that calls the model. Sampling rules, saved queries and alerts on the old name move to `gen_ai.request.model`. In the debugger, a prompt step's calls of the model are in the frame `AnthropicModel(@claude)`.
