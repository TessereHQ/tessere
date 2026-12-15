---
'@tessere/distro': minor
---

A distribution can have a command of its own name: name its bin before `tessere distro init`, as `npm pkg set "bin.acme=bin/acme.js"`, and `init` writes that file and a `Dockerfile` that starts `acme`, and adds no `tessere` beside it. A bin given as a path is no longer refused.
