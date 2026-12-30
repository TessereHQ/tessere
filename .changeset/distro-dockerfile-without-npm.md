---
'@tessere/distro': patch
---

The `Dockerfile` that `tessere distro init` writes leaves npm, whose own packages have known vulnerabilities, corepack and yarn out of the image. `init` keeps a `Dockerfile` that is there, so add the `RUN rm -rf` of its last stage to one you have.
