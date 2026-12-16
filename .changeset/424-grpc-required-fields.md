---
'@tessere/grpc': patch
---

A proto2 message that lacks a `required` field, given to a gRPC connector's step or in a gRPC listener's response, is refused as a value error that names the missing field and where it is, before anything is sent, rather than failing with `GRPC_UNKNOWN` and "Cannot read properties of undefined". `null` counts as not given.
