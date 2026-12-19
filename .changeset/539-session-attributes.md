---
'@tessere/core': minor
---

`sessionAttributes(session, traced)` gives the attributes of a session for a span: its id, as `tessere.session.id`, and each of its values that `traced` names, as `tessere.session.<name>`, so that a listener of your own puts a `Session`'s values on its spans as Tessere's listeners do.
