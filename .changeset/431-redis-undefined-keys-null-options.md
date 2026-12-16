---
'@tessere/connector-redis': patch
---

With `format = "json"`, a key of an object whose value is `undefined`, such as a missing param, is now left out, as JSON leaves it out, instead of failing the step; a value that still isn't JSON data, such as `undefined` in a list, fails naming where it is, such as `value.items.2` or `fields.note`. A `by`, `reverse`, `withScores` or `format` that is `null` now fails with `REDIS_INVALID_REQUEST`, as a `ttl` does, instead of counting as left out.
