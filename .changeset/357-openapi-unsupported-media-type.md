---
'@tessere/openapi': patch
'@tessere/connector-openapi': patch
---

A `content-type` that the operation documents but the connector can't send, such as `multipart/form-data`, is now refused with `content-type multipart/form-data isn't supported`, followed by the documented media types it can send, instead of a message that asked for that same media type. A media type the operation doesn't document no longer offers one the connector can't send either. The OpenAPI listener answers a request of such a media type with the same message.
