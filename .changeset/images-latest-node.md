---
'@tessere/tessere': patch
'@tessere/tessere-cli': patch
---

The Docker image is built on the latest release of Node.js 24, with its security fixes, and no longer has npm, whose own packages have known vulnerabilities, corepack or yarn. An image built on it that needs npm packages installs them in a build stage of its own, from `node:24-slim`, and copies them in.
