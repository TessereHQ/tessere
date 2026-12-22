---
'@tessere/manifest': minor
---

A type's `span` can name the paths of its blocks' scope that hold an event's headers and its query, with `span: { headers: [request.headers], query: [request.query] }`, and those whose every value holds credentials, such as parsed cookies, with `credentials: [request.cookies]`, so that the DSL refuses a `Telemetry` value that reads one holding credentials.
