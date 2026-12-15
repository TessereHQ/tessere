---
'@tessere/connector-neo4j': patch
---

A query that returns a ByteArray gives it as Base64 text, as the README says, rather than failing with `NEO4J_INVALID_VALUE`.
