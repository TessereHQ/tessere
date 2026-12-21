---
'@tessere/app': minor
---

**Breaking:** A command's run is traced as the script is written: its span is named `Command(hello)`, rather than `command hello`, with `tessere.block.type`, `tessere.block.id`, and where the command is written, as `code.file.path` and `code.line.number`, and each output tried has a span inside it, `Output(done)`, or `Output(@json)` for one of the app's that a command reaches through a reference, with its condition's result as `tessere.condition`. `tessere.command.id` stays on the command's span, for sampling rules, queries and alerts that used the old name.
