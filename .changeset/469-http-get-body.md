---
'@tessere/connector-http': patch
---

A `GET` or a `HEAD` with a `body` now fails at once, without being sent, with `A GET request can't have a body`, instead of being tried again `retryCount` times, with a `call.retried` for each, before it fails the same way.
