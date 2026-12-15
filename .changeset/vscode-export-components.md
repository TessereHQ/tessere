---
'tessere': minor
---

**Breaking:** The extension reads a distribution with `tessere export components --json`, in place of `tessere components --json`, so it needs a distribution whose `@tessere/distro` has `tessere export`. For an older one, it says that the distribution needs a newer `@tessere/distro`.
