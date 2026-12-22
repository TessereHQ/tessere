---
'@tessere/listener-mcp': minor
---

While the operator captures `prompts`, which is experimental, the span of a tool's call carries the client's arguments, as `gen_ai.tool.call.arguments`, and the result of a call that completed, as `gen_ai.tool.call.result`, with what the workflow's or agent's `Params` and `Result` mark `sensitive` masked: on a call that was refused or failed under `failed`, and on every call under `always`.
