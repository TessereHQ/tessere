---
'@tessere/amqp': patch
'@tessere/connector-amqp': patch
'@tessere/listener-amqp': patch
---

An AMQP address that the user has no right to, which RabbitMQ refuses by ending the session, now fails a step or an `AmqpListener`'s start at once with `AMQP_NOT_AUTHORIZED`, rather than with `AMQP_TIMEOUT` after the whole timeout, and the connection is no longer opened again and again; the links to other addresses on that session are attached again, and that address's later refusals no longer interrupt them.
