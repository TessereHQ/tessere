---
'@tessere/agent': minor
---

**Breaking:** A `map(...)` in an agent's or a prompt step's `Result`, or an object with `additionalProperties = true`, now reaches the model open, so that it may give the keys, rather than closed to every key. A model type you wrote for a provider whose structured output takes only closed objects has its requests refused for such a `Result`: check `isOpen` on the schema, and put a `Result` that is open in the instructions instead.
