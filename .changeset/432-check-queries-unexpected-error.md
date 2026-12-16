---
'@tessere/connector-mysql': patch
'@tessere/connector-mongodb': patch
---

When the service starts and the check of the queries fails unexpectedly, such as with an error of the driver, the error now says that the check failed unexpectedly, with the driver's message and the code `MYSQL_ERROR` or `MONGODB_ERROR`. It no longer says that the queries are not valid, nor, for MySQL, that the database can't be reached. An error with a code of its own, such as a user that may not read a table or list the collections, says that the connector can't check the queries, and why, and only a query that is not valid is said to be.
