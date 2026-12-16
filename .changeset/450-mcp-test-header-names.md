---
'@tessere/listener-mcp': patch
---

In a test, the `headers` of an `McpListener`'s event are named in lower case, as over HTTP, so that a `Session` or a tool's `params` that reads `request.headers["x-member-key"]` finds a header written `X-Member-Key`. A header with a list keeps it.
