---
'@tessere/listener-amqp': patch
'@tessere/listener-graphql': patch
'@tessere/listener-grpc': patch
'@tessere/listener-kafka': patch
'@tessere/listener-soap': patch
---

The span of a message, a request or a call starts on the same clock as the spans under it, so that it never starts after them in a trace.
