---
'@tessere/connector-filesystem': patch
---

A `ConnectorStep` of the filesystem connector no longer fails when it passes an option whose value is `undefined`, such as `mode = {{ params.mode }}` with no `mode` given, to an operation that doesn't take it: the option counts as left out.
