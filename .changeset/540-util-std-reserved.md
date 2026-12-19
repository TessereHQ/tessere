---
'@tessere/runtime': minor
'@tessere/distro': minor
---

**Breaking:** A distribution's `services.yaml` can no longer mount a `util` helper named `std`, which is Tessere's own: the service definition doesn't load, and `tessere distro check` refuses it. Give such a helper another name.
