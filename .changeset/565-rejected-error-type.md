---
'@tessere/listener-kafka': patch
'@tessere/listener-amqp': patch
---

A message rejected because its call's parameters can't be mapped, or because the workflow refuses them, now has `mapping` or `parameters` as the `error.type` of its `messaging.process.duration`, as on its span, instead of the kind of its call.
