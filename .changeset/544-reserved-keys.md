---
'@tessere/manifest': minor
'@tessere/dsl': minor
---

A manifest can name the keys of an object that only the runtime sets, with `x-tessere: { reservedKeys: [...] }` on the object's schema, and `tessere validate` and the editor refuse a block, or an object written as a literal, that gives one of them, with `DSL_INVALID_VALUE` at the key.
