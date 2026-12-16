---
'@tessere/listener-mcp': patch
---

A tool whose `Result` is an object with `nullable = true` can be used now: it is listed without an output schema, so that clients take its answers, an object or `null`, instead of refusing every one.
