---
'@tessere/kafka': patch
'@tessere/connector-kafka': patch
'@tessere/listener-kafka': patch
---

A Kafka connector or listener whose password Kafka refuses now stops the service's start at once with `KAFKA_AUTHENTICATION`, rather than with `KAFKA_CONNECTION` once its timeout or its retries end.
