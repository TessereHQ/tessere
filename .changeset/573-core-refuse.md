---
'@tessere/core': minor
---

A listener can say that its protocol refused an event, such as a request answered with a 4xx, with `refuse(span)`, which leaves the span's status as it is, but makes it capture what it holds under `failed`, as a span that failed does; `RecordingTelemetry` records it as `refused`. Components evaluate their blocks' `Telemetry` alike with `TracedMaps`, which counts each value that fails in `tessere.telemetry.failures`, by `tessere.telemetry_name`, and reports it once for each block and name, as the component's `telemetry.failed` event, and a listener records a value that reads a header, a query parameter or another value holding credentials, such as a parsed cookie, or that may read one since what it reads can't be told, as `REDACTED` with `headerMask`; `readsCredentialHeader`, `readsRedactedQueryParameter` and `readsCredentials` tell such a read.
