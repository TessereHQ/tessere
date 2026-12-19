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

**Breaking:** `tessere validate` and the editor now refuse a listener's or a command's `Session` that gives `id`, which only the runtime sets, with `DSL_INVALID_VALUE` at the line that gives it, and a service or app whose script has one no longer starts, rather than accepting the script and leaving `id` out of every session when it runs, with a `session.unmapped` warning in the log. Remove the attribute, or give the value another name, such as `requestId`.
