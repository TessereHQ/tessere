---
'@tessere/connector-mysql': patch
'@tessere/connector-mongodb': patch
---

When the service starts and the check of the queries fails for a reason other than a query that is not valid or a database that can't be reached, the error no longer says that the queries are not valid. An error the connector has no code for says that the check failed unexpectedly, with the driver's message, and one with a code of its own, such as a user that may not read a table or list the collections, says that the connector can't check the query, and why.
