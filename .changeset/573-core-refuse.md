---
'@tessere/core': minor
---

A listener can say that its protocol refused an event, such as a request answered with a 4xx, with `refuse(span)`, which leaves the span's status as it is, but makes it capture what it holds under `failed`, as a span that failed does; `RecordingTelemetry` records it as `refused`. Components evaluate their `traced` maps alike with `TracedMaps`, which counts and reports a value that fails once for each block and name, and a listener records a value that reads a header, a query parameter or another value holding credentials, such as a parsed cookie, or that may read one since what it reads can't be told, as `REDACTED` with `headerMask`; `readsCredentialHeader`, `readsRedactedQueryParameter` and `readsCredentials` tell such a read.
