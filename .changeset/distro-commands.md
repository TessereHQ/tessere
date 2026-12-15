---
'@tessere/distro': minor
---

**Breaking:** The commands of a distribution's maintainer are now part of the `tessere` command of every distribution: `tessere distro init`, `tessere distro update` and `tessere distro check`, with `--dir` as before, and the `tessere-distro` command is gone. Set a distribution up with `npx @tessere/tessere distro init`, with no need to install `@tessere/distro` first, and keep it in step with its own command, such as `node bin/tessere.js distro update`.
