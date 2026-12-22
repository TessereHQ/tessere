---
'@tessere/connector-mcp': minor
---

While the operator captures `prompts`, which is experimental, the span of each attempt to call a tool, from an agent or a `ConnectorStep`, carries the arguments it sent, as `gen_ai.tool.call.arguments`, and the result the server gave, as `gen_ai.tool.call.result`: on an attempt that failed, or whose tool reported a failure, under `failed`, and on every attempt under `always`.
