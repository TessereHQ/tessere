---
'@tessere/connector-mcp': minor
---

An McpConnector's `call.failed` and `call.retried` events give the HTTP status of a server that answers with an error status, such as a 401, as `status`, and their `error` starts with it, such as `HTTP 401 Unauthorized`, so that a refusal without a body still says what went wrong.
