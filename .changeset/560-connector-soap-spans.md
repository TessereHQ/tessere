---
'@tessere/connector-soap': minor
---

**Breaking:** Each attempt of a call is a client span named after the connector as the script reaches it, such as `SoapConnector(@crm)` for a step's `connector = @crm`, where it was the service and the operation, `CustomerService/GetCustomer`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `rpc.service` and `rpc.method` still say what was called, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `SoapConnector(@crm)`.
