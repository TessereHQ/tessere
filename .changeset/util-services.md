---
'@tessere/runtime': minor
---

A distribution mounts the helpers its expressions find on `util` in its `services.yaml`, under `util` on an expression engine's service: each the export of a module of Node.js, of a package or of a file of its own, as `slugify: './lib/util.js#slugify'`, with `varies: true` for one whose value differs between runs. `tessere components --json` describes each engine's helpers, without their code. Loading a definition fails, and says why, for a helper that isn't there, an async one, or `util` on a service that takes none.
