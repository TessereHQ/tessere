---
'@tessere/connector-kafka': minor
---

**Breaking:** Each send is a producer span named after the connector as the script reaches it, such as `KafkaConnector(@bus)` for a step's `connector = @bus`, where it was `send <topic>`, such as `send orders`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `messaging.operation.name` and `messaging.destination.name` still say what was sent where, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `KafkaConnector(@bus)`.
