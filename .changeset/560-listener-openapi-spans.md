---
'@tessere/listener-openapi': minor
---

**Breaking:** A request's spans mirror the script, as the HTTP listener's do. Its server span is named for the listener, `OpenApiListener(orders-api)`, where it was named for its operation's path, `POST /orders`, which its `http.request.method` and `http.route` still give. Inside it, the `Route` that implements the operation, each handler and responder tried, and a responder that replaces a response of the listener's own have spans of their own, named as the script writes them; one of the listener's own `Handlers` that a route reaches through an alias keeps its `@`, as `Handler(@check-token)`. A request for an operation without a `Route` has no span of a route.
