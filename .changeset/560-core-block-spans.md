---
'@tessere/core': minor
---

Components can name the span of a script's block as the script writes it: `blockSpan(type, id, { reference, source })` gives its name, as `debugName` does, and its `tessere.block.type`, `tessere.block.id`, `code.file.path` and `code.line.number`, counted from 1. `debugName` names a block that the script reaches through a reference with its `@`, such as `HttpConnector(@shop)`, given `{ reference: true }`. `TOOL_CALL` is the key under which an agent gives the span of a tool it calls the tool call's attributes.
