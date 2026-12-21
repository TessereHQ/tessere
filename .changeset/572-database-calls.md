---
'@tessere/connector-postgres': minor
'@tessere/connector-mysql': minor
'@tessere/connector-neo4j': minor
'@tessere/connector-mongodb': minor
'@tessere/connector-redis': minor
---

While the operator captures `calls`, the span of each attempt of a call records the values of its query's parameters by name, as `db.query.parameter.<name>`, and what the database or its driver said of an error the attempt failed with, as `tessere.error.causes`. No rows or documents are recorded, and a Redis command records only the causes of its error, never a key or a value.
