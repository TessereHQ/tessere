---
'@tessere/distro': patch
---

`tessere distro init` refuses a `package.json` without a name or a version, which the distribution's command needs to run, and says how to set them, instead of setting up a distribution that can't start.
