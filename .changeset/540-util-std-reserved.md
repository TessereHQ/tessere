---
'@tessere/runtime': minor
'@tessere/distro': minor
---

**Breaking:** A distribution's `services.yaml` can no longer mount a `util` helper named `std`, which is Tessere's own: the service definition doesn't load, and `tessere distro check` refuses it. Give such a helper another name. Every expression engine that takes helpers now has `util`, also one the distribution mounts nothing on, so an expression there can no longer declare a variable named `util` of its own.
