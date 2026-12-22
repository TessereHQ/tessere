---
'@tessere/core': minor
'@tessere/runtime': minor
'@tessere/framework': minor
'@tessere/telemetry-otel': minor
---

While telemetry is on, every span of a run now carries every value of its session, as `tessere.session.<name>`, beside `tessere.session.id`: the spans of routes, workflows, steps, agents and connectors' calls too, not only the listener's, so a trace can be found from any of its spans. A span takes at most 16 values and 4 KiB of their text, and counts those it leaves out in `tessere.session_dropped`. Review what each `Session` holds before you upgrade: a value kept there for the logs, such as a customer's email or a copied credential, now leaves the process with every trace.
