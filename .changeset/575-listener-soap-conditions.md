---
'@tessere/listener-soap': minor
---

With the kind `conditions` of `TESSERE_TELEMETRY_CAPTURE`, a responder's span records what its condition read, as `tessere.condition.reads`, so that a trace shows why a call was answered as it was: a path in `vars`, an HTTP header that holds credentials, or the username token's password is `REDACTED`, and what the called workflow's `Result` marks `sensitive` is `‹sensitive›`. A responder that answers with a fault of the client's, such as `Sender`, is refused, as its route is, so that under the default `failed` its span shows what its condition read.
