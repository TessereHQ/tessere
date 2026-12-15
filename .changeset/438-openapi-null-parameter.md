---
'@tessere/openapi': patch
'@tessere/connector-openapi': patch
---

A `null` for a parameter whose schema doesn't allow null, such as `query = { q: null }` for a `type: string`, now fails the step with `OPENAPI_INVALID_REQUEST`, such as `q must be a string`, instead of being sent as an empty text that the check took for a string. A parameter whose schema allows null, with `null` among its types or OpenAPI 3.0's `nullable`, still sends it as an empty text. The same holds for the items of a list and the properties of an object.
