---
'@tessere/connector-mysql': patch
---

When MySQL 8 refuses to sign a user in without TLS, the `MysqlConnector`'s error says so, and to set `ssl = "require"`, or `"verify"`. It used to say that the database can't be reached, and to name settings that the connector doesn't have. The editor's description of `ssl` and the README say when it is needed.
