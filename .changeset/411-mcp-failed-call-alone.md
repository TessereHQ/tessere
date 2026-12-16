---
'@tessere/connector-mcp': patch
---

A call of an `McpConnector` that fails, such as one that runs out of time, whose caller gives up, or that gets an HTTP error status, no longer fails the other calls that use the connection at the same time with `Connection closed`. The connector opens a new connection only when the old one is broken, and the calls still running on it finish first.
