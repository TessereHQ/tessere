---
'@tessere/listener-kafka': patch
'@tessere/kafka': patch
---

A `KafkaListener` that stops waits for the runs in progress once, for `drainTimeout` in all, where it could wait twice as long, and commits each message whose run has ended by the time it leaves its group. A message whose run ends later is handled again at the next start, as before. When Kafka doesn't answer, the listener gives its last commit 5 seconds before it goes on to leave its group.
