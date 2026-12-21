---
'@tessere/connector-grpc': minor
'@tessere/connector-soap': minor
'@tessere/connector-mcp': minor
'@tessere/connector-kafka': minor
'@tessere/connector-amqp': minor
'@tessere/connector-filesystem': minor
---

While the operator captures `calls`, the span of each gRPC, SOAP or MCP call, each Kafka or AMQP send, and each file operation records what it sent and got back: the metadata, HTTP headers, message headers or application properties the operator names, never those that hold credentials; the messages, bodies and values, binary data as its size; an MCP server's URL with its credentials redacted; a file operation's request and response, its path and content among them; and the causes of the error a call or a send failed with. A tool's arguments and result are not among them. Nothing is read again to capture it.
