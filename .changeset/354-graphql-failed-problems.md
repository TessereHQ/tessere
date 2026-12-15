---
'@tessere/listener-graphql': patch
---

When the error that replaces `internal` fails itself, `field.failed` no longer carries the `problems` of the parameters or value it was replacing, only the error that failed.
