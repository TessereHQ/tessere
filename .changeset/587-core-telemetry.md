---
'@tessere/core': minor
---

**Breaking:** `sessionAttributes(session)` gives only the session's id, `tessere.session.id`: its second parameter, the names of the session's values to add, is gone, since the telemetry provider gives every span all of them. Call it with the session alone, and put none of the session's values on a span yourself.
