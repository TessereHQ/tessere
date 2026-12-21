---
'@tessere/telemetry-otel': patch
---

A trace no longer holds the script's secrets: the value of each is recorded as `‹secret›` wherever it appears in a span's attributes, its `error.type` and its status message, such as another system's error that quotes one, or a URL that holds one. A value derived from a secret, such as a header of Basic authentication, or one escaped inside JSON, isn't caught.
