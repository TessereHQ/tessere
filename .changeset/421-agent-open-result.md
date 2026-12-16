---
'@tessere/agent': minor
---

A `map(...)` in an agent's or a prompt step's `Result`, or an object with `additionalProperties = true`, now reaches the model open, so that it may give the keys, rather than closed to every key. `isOpen` tells a model type whether a schema has such an object, for providers whose structured output takes only closed objects.
