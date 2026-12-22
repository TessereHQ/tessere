---
'@tessere/listener-http': minor
'@tessere/listener-openapi': minor
---

A listener's `traced` can be a map of values of your own, each an expression of `request`, `session` and `config`, which go on the span of each request as `tessere.traced.<name>`, and a `Route` takes such a map for its own span; a `traced` list keeps naming `Session` values. A value that fails adds nothing and is reported once as the `traced.failed` warning. While the operator captures `requests`, the span of a request carries its query, with values such as `token` as `REDACTED`, the headers the operator names, and the bodies of the request and the response, a stream by its type: on a request that failed, or that a route took and answered with a 4xx, under `failed`, and on every request under `always`.
