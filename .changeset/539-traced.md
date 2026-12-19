---
'@tessere/listener-http': minor
'@tessere/listener-openapi': minor
'@tessere/listener-graphql': minor
'@tessere/listener-grpc': minor
'@tessere/listener-soap': minor
'@tessere/listener-mcp': minor
'@tessere/listener-kafka': minor
'@tessere/listener-amqp': minor
'@tessere/listener-schedule': minor
'@tessere/listener-filesystem': minor
'@tessere/app': minor
---

A listener, and an app's `Command`, take `traced`, the names of values of its `Session` that also go on the span of each event, as `tessere.session.<name>`, such as `traced = ["correlationId"]`, so that a trace can be found by a request's correlation id. Without it, a span carries only the session's id.
