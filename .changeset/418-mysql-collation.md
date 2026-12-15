---
'@tessere/connector-mysql': patch
---

Texts that a query makes itself, such as the columns of `JSON_TABLE`, now compare with a table's columns on MySQL 8 without "Illegal mix of collations": each connection takes the server's own collation for `utf8mb4`, so they no longer need `COLLATE`.
