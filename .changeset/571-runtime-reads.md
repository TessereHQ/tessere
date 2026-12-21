---
'@tessere/runtime': minor
---

A component can tell what the values it is given read: a resolver of the script carries `reads` and `readsComplete`, from its expressions' engines, nothing for a literal and what its expressions read for a template, so that a value recorded on a span can be masked when it may hold one that a schema marks `sensitive`. The expressions are checked the first time a component asks, once, so the build takes no longer.
