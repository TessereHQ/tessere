---
'@tessere/listener-graphql': minor
'@tessere/listener-grpc': minor
'@tessere/listener-soap': minor
'@tessere/listener-mcp': minor
---

The GraphQL, gRPC, SOAP and MCP listeners take `traced` as a map of values of your own, which go on the span of each request or call as `tessere.traced.<name>`, and so do their `Query`, `Mutation` and `Field` blocks, routes and tools; a `traced` list keeps naming `Session` values. While the operator captures `requests`, the span of a request or call that failed, or that a route took and answered as the client's fault, such as a gRPC `NOT_FOUND`, a SOAP `Sender` fault, a GraphQL `Error` of the script's or an MCP tool's arguments it refused, carries the headers or metadata the operator names and what it received and answered, never a tool's arguments or result.
