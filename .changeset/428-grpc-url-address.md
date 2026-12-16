---
'@tessere/connector-grpc': patch
---

A `GrpcConnector` whose `address` is a URL, such as `http://inventory:50051`, now keeps the service from starting, with an error that names the connector and the address and says to give `host:port`, rather than failing each call with `GRPC_UNAVAILABLE` and "Last error: undefined".
