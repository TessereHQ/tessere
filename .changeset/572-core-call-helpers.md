---
'@tessere/core': minor
---

A component can capture what a call or a request carries alike: `headerAttributes` gives the headers the operator names, as lists of strings, never those that hold credentials or a client's address; `redactedUrl` and `redactedQuery` record a URL with its user and password, and the values of query parameters such as `token` and `X-Amz-Signature`, as `REDACTED`; `errorCauses` gives the causes of an error, as `tessere.error.causes`; and `capturedBody` gives a body from what the component holds, binary data and streams by their type, without reading them. A telemetry handle may give the headers the operator captures, as `capturedHeaders()`, and `RecordingTelemetry` takes them as `headers`. A `CapturedList` is captured as a list of strings rather than as JSON text.
