---
'@tessere/connector-filesystem': minor
---

**Breaking:** Each operation is a span named after the connector as the script reaches it, such as `FilesystemConnector(@files)` for a step's `connector = @files`, where it was `fs <operation>`, such as `fs read`, with `tessere.block.type`, `tessere.block.id`, and where the connector is written, as `code.file.path` and `code.line.number`. `tessere.file.operation` still says which operation it was, for sampling rules, queries and alerts that used the old names. In the debugger, a call's frame now reads `FilesystemConnector(@files)`.
