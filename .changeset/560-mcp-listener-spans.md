---
'@tessere/listener-mcp': minor
---

**Breaking:** The MCP listener names the span of each request as the script writes the listener, `McpListener(assistant)`, rather than `tools/call find-orders` or `tools/list`, with `tessere.block.type`, `tessere.block.id`, and where the listener is written, as `code.file.path` and `code.line.number`. `mcp.method.name` and `gen_ai.tool.name` still say what was called, for sampling rules, queries and alerts that used the old names, and a tool's run, such as `Workflow(@find-orders)`, is the span's child. The debugger names a tool's frame as the script refers to what it calls, `Workflow(@find-orders)` or `Agent(@assistant)`.
