---
'@tessere/distro': minor
---

**Breaking:** `tessere-distro init` writes `root: Service`, and depends on `@tessere/service` in place of `@tessere/project`. A distribution that wires `@tessere/project` replaces it with `@tessere/service` in its `package.json`, writes `root: Service` in its `services.yaml`, and runs `tessere-distro update`.
