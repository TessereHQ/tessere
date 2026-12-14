---
'@tessere/distro': patch
---

`tessere-distro init` works on the package that `npm init -y` writes, whose type is `commonjs`: it changes the type to `module`, and says so, instead of refusing. It still refuses a `commonjs` package that has `.js` files of its own, and names the first.
