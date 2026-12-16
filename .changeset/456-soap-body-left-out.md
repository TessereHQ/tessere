---
'@tessere/soap': patch
'@tessere/connector-soap': patch
'@tessere/listener-soap': patch
---

A SOAP connector's step, or a SOAP listener's responder, without a `body` now sends the empty message for an operation whose element has no content or only optional elements, as `body = {}` does, instead of failing with `body is required`. An element that needs content is still refused.
