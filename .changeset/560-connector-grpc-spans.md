---
'@tessere/connector-grpc': minor
---

**Breaking:** Each attempt of a call is a client span named after the connector as the script reaches it, such as `GrpcConnector(@stock)` for a step's `connector = @stock`, where it was the method's full name, `stock.v1.Inventory/GetStock`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `rpc.service` and `rpc.method` still say what was called, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `GrpcConnector(@stock)`.
