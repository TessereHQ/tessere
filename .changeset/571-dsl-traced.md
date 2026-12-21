---
'@tessere/dsl': minor
---

`tessere validate` checks a `traced` map: it refuses a name with a dot and a value that reads `vars`, and warns of a value that reads what a schema marks `sensitive`, which the trace records as `‹sensitive›`, and of a name that gets two different types across the script, which a trace view wouldn't find by one.
