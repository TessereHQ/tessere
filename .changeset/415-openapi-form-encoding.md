---
'@tessere/openapi': minor
'@tessere/connector-openapi': minor
---

The OpenAPI connector writes a form body as the document's `encoding` says: a list as `tags=a&tags=b`, an object by its keys, each property with its own `style` and `explode`, or as JSON where its `contentType` is JSON. A list or an object inside a property, and a value that its style can't carry, fail the step with `OPENAPI_INVALID_REQUEST`, where they were sent as `a%2Cb` and `[object Object]`.
