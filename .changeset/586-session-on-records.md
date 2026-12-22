---
'@tessere/sink-otel': minor
'@tessere/telemetry-otel': minor
---

Exported log records now carry every value of their session, as `tessere.session.<name>`, beside `tessere.session.id`, as the spans of the run do, so a backend finds a request's records and its trace by the same attribute without a layout. A record takes at most 16 values and 4 KiB of their text, with the script's secrets masked, and counts those it leaves out in `tessere.session_dropped`. A layout's field named `tessere.session.<name>` or `tessere.session_dropped` is now left out of the exported record. Review what each `Session` holds before you upgrade: a value kept there for the console, such as a customer's email or a copied credential, now leaves the process with every exported record.
