---
'@tessere/listener-amqp': patch
'@tessere/amqp': patch
---

A message that an `AmqpListener` handles while the service stops is no longer delivered again once it was handled. The listener used to close its connection before it told the broker how the run ended, so the broker took the message back. Now the broker hears of every run that ends within `drainTimeout`, and only the message of a run that needs longer comes again.
