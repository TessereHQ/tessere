---
'@tessere/connector-graphql': minor
---

**Breaking:** A call's spans are named as the script reaches the connector and its queries, where they were `POST /graphql`. A call of one of the connector's queries, `query = @orders`, is a span `GraphqlConnector(@api)`, which covers its retries and fails with the call, and holds a client span `Query(@orders)` for each attempt; a call of a document of the step's own is a client span `GraphqlConnector(@api)` for each attempt. Each has `tessere.block.type`, `tessere.block.id`, and where the connector or the query is written, as `code.file.path` and `code.line.number`. `http.request.method`, `url.template` and `graphql.operation.*` stay on the client spans, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `GraphqlConnector(@api)`.
