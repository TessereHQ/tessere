---
'@tessere/connector-neo4j': patch
---

A `database` that Neo4j doesn't have now stops the service from starting, naming the database, also when the connector has no `Queries`, rather than failing the first step.
