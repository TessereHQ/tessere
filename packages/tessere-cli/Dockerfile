# syntax=docker/dockerfile:1

# The image of the CLI Distribution (RT-001, DIST-013): Node.js and the
# distribution's npm package, with its `tessere-cli` command as the
# entrypoint. It is the Standard Distribution's Dockerfile,
# packages/tessere/Dockerfile, with this entrypoint and a note on app images
# at the end: change the two together (src/Dockerfile.test.ts checks that
# they differ only there).
#
# Build it from a context whose packages/ directory holds the tarballs that
# `npm pack` wrote: the distribution's, and those of any package it depends on
# that isn't on a registry the build can reach:
#
#   mkdir -p image/packages
#   npm pack --pack-destination image/packages
#   docker build --file Dockerfile --tag acme/tessere-cli:1.0.0 image
#
# To install the distribution from the registry instead, name it, with any
# context:
#
#   docker build --build-arg DISTRIBUTION=@tessere/tessere-cli@1.0.0 --file Dockerfile .

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-slim AS install
# What npm installs: by default every tarball in the context's packages/.
ARG DISTRIBUTION=/context/packages/*.tgz
WORKDIR /opt/tessere
# Install scripts don't run, but those of the packages that the installed
# packages name, below.
RUN --mount=type=bind,target=/context \
    --mount=type=cache,target=/root/.npm \
    echo '{ "private": true }' > package.json \
 && npm install --omit=dev --ignore-scripts --no-audit --no-fund ${DISTRIBUTION}
# The install scripts of exactly the packages that a component names, as
# "tessere": { "installScripts": [...] } in its package.json, such as the
# script of Kafka's client that downloads its native binary, and of no other
# package. npm runs them once they are allowed (allowScripts).
RUN --mount=type=cache,target=/root/.npm <<'SCRIPTS'
set -eu
names="$(node --input-type=module -e "
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
const names = new Set();
const folders = existsSync('node_modules') ? readdirSync('node_modules') : [];
for (const folder of folders.flatMap((name) => name.startsWith('@') ? readdirSync('node_modules/' + name).map((entry) => name + '/' + entry) : [name])) {
  const file = 'node_modules/' + folder + '/package.json';
  if (existsSync(file)) {
    for (const name of JSON.parse(readFileSync(file, 'utf8')).tessere?.installScripts ?? []) {
      names.add(name);
    }
  }
}
const project = JSON.parse(readFileSync('package.json', 'utf8'));
project.allowScripts = Object.fromEntries([...names].map((name) => [name, true]));
writeFileSync('package.json', JSON.stringify(project));
console.log([...names].join(' '));
")"
if [ -n "$names" ]; then
  # shellcheck disable=SC2086
  npm rebuild --no-audit --no-fund $names
fi
SCRIPTS
# Without what Node doesn't load when it runs the distribution, which is half
# of what npm installs: type declarations, source maps, TypeScript sources,
# which Node doesn't run from node_modules, and Markdown, except licences and
# notices, such as LICENSE.md, which an image that is handed on must hold.
RUN find node_modules -type f \
      \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \
         -o -name '*.ts' -o -name '*.mts' -o -name '*.cts' \
         -o \( -name '*.md' ! -iname 'license*' ! -iname 'licence*' ! -iname 'copying*' ! -iname 'notice*' \) \) \
      -delete

FROM node:${NODE_VERSION}-slim
# Without the base image's package managers for Node: npm, whose own packages have
# known vulnerabilities, corepack and yarn (RT-009). Only the stage above needs
# npm. An image built on this one that needs npm packages installs them in a
# stage of its own, and copies them in.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*
# tini runs as PID 1 and passes signals on, so that SIGTERM and Ctrl+C stop
# every command, as they do on a host.
RUN apt-get update \
 && apt-get install --yes --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir /work \
 && chown node:node /work
COPY --from=install /opt/tessere /opt/tessere
ENV PATH=/opt/tessere/node_modules/.bin:$PATH
# Not root (RT-004).
USER node
# Where `docker run -v "$PWD:/work"` puts the host's files (RT-013), and the
# working folder a .env file is read from.
WORKDIR /work
ENTRYPOINT ["/usr/bin/tini", "--", "tessere-cli"]
# An app's image copies its script to /app/script (RT-002), and runs it with
# the command line that `docker run` gives after the image, so that the image
# is the app:
#
#   FROM ghcr.io/tesserehq/tessere-cli:0
#   COPY . /app/script
#   ENTRYPOINT ["/usr/bin/tini", "--", "tessere-cli", "run", "--script", "/app/script/index.tess", "--"]
#   CMD []
#
# `run` validates the script first, and stops with its errors if it has any
# (RT-003). Without a command line, the app shows its help.
CMD ["run", "--script", "/app/script/index.tess"]
