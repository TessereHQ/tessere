---
'@tessere/connector-mongodb': minor
---

**Breaking:** A call's spans are named as the script reaches the connector and its queries, where they were `find orders`. A call of one of the connector's queries, `query = @by-id`, is a span `MongodbConnector(@db)`, which covers its retries and fails with the call, and holds a client span `Query(@by-id)` for each attempt; a call of an operation of the step's own is a client span `MongodbConnector(@db)` for each attempt. Each has `tessere.block.type`, `tessere.block.id`, and where the connector or the query is written, as `code.file.path` and `code.line.number`. `db.operation.name`, `db.collection.name` and `tessere.query.id` stay on the client spans, for sampling rules, queries and alerts that used the old names, and the metrics don't change. In the debugger, a call's frame now reads `MongodbConnector(@db)`.
