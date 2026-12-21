---
'@tessere/listener-http': minor
---

**Breaking:** A request's spans mirror the script. Its server span is named for the listener, `HttpListener(api)`, where it was named for its route, `POST /orders/{orderId}`, which its `http.request.method` and `http.route` still give. Inside it, the route that takes the request, `Route(order)`, each handler, validator and responder tried, and a responder that replaces a response of the listener's own have spans of their own, named as the script writes them, with `tessere.condition` for a responder's condition and `tessere.validator.passed` for a validator's check. One of the listener's own `Handlers`, `Validators` or `Responders` that a route reaches through an alias keeps its `@`, as `Handler(@lookup)`. Each span gives its block as `tessere.block.type` and `tessere.block.id`, and where it is written as `code.file.path` and `code.line.number`.
