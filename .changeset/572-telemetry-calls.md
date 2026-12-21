---
'@tessere/telemetry-otel': minor
---

An operator can capture what connectors send and get back, with the kind `calls` of `TESSERE_TELEMETRY_CAPTURE`, which `all` now includes. `TESSERE_TELEMETRY_CAPTURE_HEADERS` names the headers it captures, comma-separated, in any case, one list for both directions; none by default. Headers that hold credentials or a client's address, such as `authorization`, `cookie` and `x-forwarded-for`, are never captured, even when named, and the engine warns of those it leaves out. The record of the start names the headers, and a service in TypeScript gives them as `captureHeaders` among the engine's options. A header's values and the causes of an error are recorded as lists of strings, with the script's secrets masked.
