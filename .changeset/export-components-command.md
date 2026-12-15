---
'@tessere/distro': minor
---

**Breaking:** `tessere components` is now `tessere export components`, with the same options, `--type` and `--json`, and so for every distribution's command, such as `tessere-cli export components`: change the scripts and the CI jobs that call `components`, which is now an unknown command. `tessere export` lists the commands that export the distribution.
