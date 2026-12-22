---
'@tessere/app': minor
---

While the operator captures `conditions`, the span of an output whose condition was tested carries what its condition read, as `tessere.condition.reads`, on an output that fails, or on every output under `always`, with what the command's workflow or agent marks `sensitive` as `‹sensitive›` and `vars` as `REDACTED`. The failed output written for a command whose arguments were refused is refused too, as the command is, so that under the default `failed` its span shows what its condition read.
