---
'@tessere/workflow': minor
'@tessere/tessere': minor
'tessere': minor
---

**Breaking:** The step `CollectionStep` is now `ForEachStep`: write `ForEachStep(users)` where a script wrote `CollectionStep(users)`. Its settings, and what it does, are the same. Its events, spans and debug frames give its type as `ForEachStep`.
