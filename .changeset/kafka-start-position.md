---
'@tessere/listener-kafka': patch
'@tessere/kafka': patch
---

A `KafkaListener` whose group is new to a topic no longer skips messages after a restart. With `startFrom = "latest"`, the default, the group keeps its place from the moment it first gets a partition, so a message that was being retried when the service stopped, or that came while it was down, is handled at the next start. If Kafka can't say where the group starts, or doesn't take that place, the listener tries again, and the system log says so.
