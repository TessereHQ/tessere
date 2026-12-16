---
'@tessere/connector-mcp': patch
---

A `timeout` above 60000 now applies: a call to a tool, a listing of the tools and opening the connection wait as long as `timeout` says, instead of failing after 60 seconds.
