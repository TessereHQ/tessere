---
'@tessere/schema': minor
---

`readsSensitive(schema, path)` tells whether what an expression reads at a path of a value may be, be inside or hold a value that the schema marks `sensitive`, so that a component can mask a value it records that reads one.
