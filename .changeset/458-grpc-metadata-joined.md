---
'@tessere/grpc': patch
'@tessere/listener-grpc': patch
'@tessere/connector-grpc': patch
---

The docs now say how metadata sent more than once under one name arrives: as one text, its values joined with `, `, such as `"a, b"`, as HTTP/2 gives it, and as a list only under a name that ends in `-bin`. A `GrpcListener`'s `inject`, in a test, now gives a list of texts to the route, and the responder's metadata to the reply, joined the same way, as a real call would.
