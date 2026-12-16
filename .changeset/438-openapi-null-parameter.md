---
'@tessere/openapi': patch
'@tessere/connector-openapi': patch
---

A `null` for a parameter whose schema doesn't allow null, such as `query = { q: null }` for a `type: string`, now fails the step with `OPENAPI_INVALID_REQUEST`, such as `q must be a string`, instead of being sent as an empty text that the check took for a string. A single value whose schema allows null, such as `type: [string, 'null']` or OpenAPI 3.0's `nullable`, still sends it as an empty text, whether it is the parameter or an item or a property of one.
