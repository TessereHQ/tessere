---
'@tessere/core': minor
'@tessere/logger': minor
---

A sink's `LogEntry` now gives `layoutFailed`, why the stream's layout failed for the record, so that a sink can tell a layout that failed from one that gives a field of that name. For a stream without a layout, `output` is the record itself, the same object as `record`.
