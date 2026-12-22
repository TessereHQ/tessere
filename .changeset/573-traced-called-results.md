---
'@tessere/listener-http': minor
'@tessere/listener-openapi': minor
'@tessere/listener-graphql': minor
'@tessere/listener-grpc': minor
'@tessere/listener-soap': minor
'@tessere/listener-kafka': minor
'@tessere/listener-amqp': minor
'@tessere/listener-schedule': minor
'@tessere/listener-filesystem': minor
'@tessere/app': minor
---

A `Telemetry` value of a route, a field, a schedule, a watcher or a command that reads what the workflow or agent it called gave, such as `workflow.card`, is recorded as `‹sensitive›` where the `Result` of what it calls marks that part `sensitive`, and, for a part that the `Result` doesn't describe, such as one of type `any`, while that workflow holds anything sensitive. A GraphQL `Field`'s value that reads `parent` is masked in the same way, by the `Result` of the call that gave the parent. `tessere validate` warns of such a value where the block holds its call itself, as a command, a schedule, a watcher, a Kafka or AMQP route and a GraphQL field do.
