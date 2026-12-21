---
'@tessere/connector-http': minor
---

**Breaking:** Each attempt of a call is a client span named after the connector as the script reaches it, such as `HttpConnector(@shop)` for a step's `connector = @shop`, where it was `GET` or `GET /stock/{item}`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `http.request.method` and `url.template` still say what was called, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `HttpConnector(@shop)`. A connector built on this one names the spans of its calls for itself, with `HttpConnectorOptions.spanType`, and those of one call, with `HttpCallOptions.span`.
