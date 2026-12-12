---
'@tessere/distro': minor
---

`tessere run` and `tessere debug` run a command-line app once, with the command line after `--`, and exit with its exit code. The command's help names it after the distribution's bin, such as `tessere-cli`, and `tessere-distro update` sets the root to `App` for a distribution that depends on `@tessere/app` and not on `@tessere/service`.
