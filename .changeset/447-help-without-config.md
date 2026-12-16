---
'@tessere/runtime': patch
'@tessere/app': patch
---

An app answers `--help`, `--version` and an empty line even when a variable that its `Config` needs isn't set. A line that runs a command still fails, naming the variable.
