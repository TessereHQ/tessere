---
'@tessere/listener-http': minor
---

With `TESSERE_TELEMETRY_CAPTURE=conditions`, the span of a responder or a validator with a `condition`, in an HTTP or an OpenAPI listener, records what its condition read, as `tessere.condition.reads`, so that a trace shows why a request got the answer it did: values of `vars`, credential headers and query parameters, and cookies are `REDACTED`, and what a workflow's or an agent's `Result` marks `sensitive` is `‹sensitive›`. A responder that answers a request with a status from 400 to 499 is refused, as its route is, so that under the default `failed` its span shows what its condition read.
