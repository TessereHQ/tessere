---
'@tessere/listener-filesystem': minor
---

**Breaking:** The run of a change to a file is traced as the script is written: in the listener's span, `FilesystemListener(inbox)`, rather than `watch orders`, with the span of the watcher that took the change inside it, `Watcher(orders)`, which holds the run of what it calls, each with `tessere.block.type`, `tessere.block.id`, and where its block is written, as `code.file.path` and `code.line.number`. `tessere.watcher.id` and `tessere.file.event` stay on the listener's span, for sampling rules, queries and alerts that used the old name.
