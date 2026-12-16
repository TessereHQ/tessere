---
'@tessere/listener-amqp': patch
---

`tessere validate` reports a route's `retryCount` with `onFailure` `retry`, the default, or `requeue`, which stopped the service from starting. The docs say that `requeue` ignores `retryDelay` and `maxRetryDelay`.
