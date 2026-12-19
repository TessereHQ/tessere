---
'@tessere/sink-otel': minor
---

**Breaking:** An `OpenTelemetrySink` now exports what a log's `layout` gives for each record as attributes of the record, beside its own `tessere.*` attributes, so that a script chooses what of a request, such as its correlation id, reaches an OTLP backend. A layout field written as `"tessere.session.correlationId" = {{ session?.correlationId }}` gives the log records the name that a listener's `traced` gives its spans. A script whose app log, or a distribution whose system log, already has a layout and an `OpenTelemetrySink` now exports that layout's fields too. Without a layout, a record still carries only its session's id.
