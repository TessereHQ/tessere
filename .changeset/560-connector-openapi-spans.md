---
'@tessere/connector-openapi': minor
---

**Breaking:** Each attempt of a call is a client span named after the connector as the script reaches it, such as `OpenApiConnector(@stock)` for a step's `connector = @stock`, where it was the operation's method and path, `GET /stock/{item}`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `http.request.method`, `url.template` and `tessere.operation.id` still say which operation was called, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `OpenApiConnector(@stock)`.
