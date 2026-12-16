---
'@tessere/listener-http': patch
'@tessere/listener-openapi': patch
---

A path with a bad percent escape, such as `/a/%zz`, gets the listener's own 400, `{ "message": "Bad Request" }`, which a `bad-request` responder replaces, and is logged as `request.malformed`, rather than the HTTP server's own answer, which nothing logged. A path parameter longer than 100 characters gets the listener's 414 the same way.
