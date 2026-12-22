---
'@tessere/listener-graphql': minor
---

With `TESSERE_TELEMETRY_CAPTURE=conditions`, the span of an `Error` whose condition was tested records what the condition read, as `tessere.condition.reads`, so that a trace shows why a field was answered with an error, or wasn't: a value of `vars` and a header that holds credentials are `REDACTED`, and what a workflow's or an agent's `Result` marks `sensitive` is `‹sensitive›`. An `Error` that answers a field is refused, as the field is, so that under the default `failed` its span shows what its condition read.
