---
'@tessere/grpc': patch
'@tessere/connector-grpc': patch
---

With the default settings, a step that calls a method marked safe to repeat rides out an outage of its gRPC server of up to 600 milliseconds: its retries used to fail without reaching the server, even when it was back. After a longer outage, calls work again within about 2 seconds, where it could take two minutes. When the server stays down, such a step fails after about 1.2 seconds, not 0.6, since its last retry waits for the connection.
