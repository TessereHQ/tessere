---
'@tessere/connector-mcp': minor
---

**Breaking:** Each attempt of a listing or a call is a client span named after the connector as the script reaches it, such as `McpConnector(@github)` for a step's `connector = @github` or an agent's `Connector(@github)`, where it was `tools/call <tool>` or `tools/list`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `mcp.method.name` and `gen_ai.tool.name` still say what was called, for sampling rules, queries and alerts that used the old names. A call of a tool by an agent is the agent's tool's span, which carries the attributes the agent gives it, such as `gen_ai.operation.name = execute_tool` and `gen_ai.tool.call.id`. In the debugger, a call's frame now reads `McpConnector(@github)`.
