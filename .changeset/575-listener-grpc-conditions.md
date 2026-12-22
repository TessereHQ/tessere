---
'@tessere/listener-grpc': minor
---

With the kind `conditions` of `TESSERE_TELEMETRY_CAPTURE`, a responder's span records what its condition read, as `tessere.condition.reads`, so that a trace shows why a call was answered as it was: a path in `vars` or metadata that holds credentials is `REDACTED`, and what the called workflow's `Result` marks `sensitive` is `‹sensitive›`. A responder that answers with a status that is the client's, such as `NOT_FOUND`, is refused, as its route is, so that under the default `failed` its span shows what its condition read.
