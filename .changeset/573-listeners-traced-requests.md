---
'@tessere/listener-kafka': minor
'@tessere/listener-amqp': minor
'@tessere/listener-schedule': minor
'@tessere/listener-filesystem': minor
'@tessere/app': minor
---

Kafka and AMQP listeners, schedule and filesystem listeners and an app's commands take `traced` as a map of your own values for their spans, as their routes, `Schedule`, `Watcher` and `Command` blocks do, and, while the operator captures `requests`, `params` or `results`, a span records the message, the change or the command's arguments and output, on a message that a route rejects or a run that fails.
