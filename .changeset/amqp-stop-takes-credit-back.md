---
'@tessere/listener-amqp': patch
'@tessere/amqp': patch
---

An `AmqpListener` that stops no longer has the broker send it the same messages over and over. Each message it gave back came straight back, up to `prefetch` times, and RabbitMQ 4.0 to 4.2 count each time towards a quorum queue's delivery limit, so a few restarts could dead-letter or drop a message that never failed. Now the listener first tells the broker to send nothing more, so each message goes back once.
