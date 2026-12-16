---
'@tessere/listener-http': patch
'@tessere/listener-openapi': patch
---

A request whose client goes away before it is answered now ends as `request.cancelled`, sends nothing, and starts no further handler, workflow or agent, as a stream already did. `request.failed` for a replacing responder that fails no longer carries the `problems`, `status` or `allow` of the response it was replacing.
