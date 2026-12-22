---
'@tessere/telemetry-otel': minor
---

An operator can capture what listeners receive and answer, with the kind `requests` of `TESSERE_TELEMETRY_CAPTURE`, which `all` now includes, and `TESSERE_TELEMETRY_CAPTURE_HEADERS` names the headers it captures too. Under `failed`, a span that its protocol refused, such as a request answered with a 4xx, captures as one that failed does, while its status stays unset.
