---
'@tessere/connector-http': patch
---

The agent skill's chapter encodes a value in a call's `path` with `util.std.url.encode`, and still lets a `pattern` refuse `..`, which encoding leaves as it is.
