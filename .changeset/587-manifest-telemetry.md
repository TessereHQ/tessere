---
'@tessere/manifest': minor
---

`Telemetry` is Tessere's: a type's `span` is `true`, or the options of what its blocks' `Telemetry` values read, `scope`, `schemas`, `headers`, `query` and `credentials`, with a `description`, and `readManifest` gives each type marked `span` its `Telemetry`, as `completeManifest` does for a tool that reads a `manifest.yaml` itself. A manifest that declares `Telemetry` itself, a type named `Telemetry`, or `x-tessere.telemetry` is refused with an error that names the package and the type.
