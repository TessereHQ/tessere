---
'@tessere/connector-redis': minor
---

**Breaking:** Each attempt of a command is a client span named after the connector as the script reaches it, such as `RedisConnector(@cache)` for a step's `connector = @cache`, where it was the command, such as `HGETALL`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `db.operation.name` still says which command ran, for sampling rules, queries and alerts that used the old names, and the metrics don't change. In the debugger, a call's frame now reads `RedisConnector(@cache)`.
