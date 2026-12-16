---
'@tessere/listener-openapi': patch
---

A listener-level responder that replaces one of the listener's own answers, such as `bad-request`, is no longer checked against an operation's `default` response: where an operation documents only `default` for its status, the response is sent as written, instead of turning every refused request into a 500.
