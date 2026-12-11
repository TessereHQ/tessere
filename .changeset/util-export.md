---
'@tessere/dsl': minor
---

`readExport` reads the helpers that an engine's expressions find on `util`, as `util` on each engine of the export, and a workflow's expression that can reach a helper that varies is refused with a message that no longer assumes it is `util.uuid()`.
