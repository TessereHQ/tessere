# @tessere/tessere specification

This document specifies `@tessere/tessere`, the Standard Distribution, in detail. It is part of the Tessere specification: read [section 5 of the top-level SPEC.md](../../SPEC.md#5-distributions) first, which explains the Standard Distribution's role and holds its requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

The runtime engine is `@tessere/runtime`'s, specified in [packages/runtime/SPEC.md](../runtime/SPEC.md), and the `tessere` command is `@tessere/distro`'s, specified in [packages/distro/SPEC.md](../distro/SPEC.md). This package holds only what makes the Standard Distribution: its service definition, its dependencies, its bin and its image. It is built as any distribution is, so it is also the example of how to build one (RT-012).

## 1. Service definition

The Standard Distribution's service definition is [services.yaml](services.yaml) (CORE-022, DIST-007). It lists the component packages the Standard Distribution includes, which DIST-003 requires at minimum, and the shared services injected into them. Which further components it includes is open ([OQ-6](../../SPEC.md#oq-6-licensing-model)).

Someone who runs `tessere run` in a terminal, with a script that does not configure its log, should be able to read what the service writes. A production service writes to a file, a pipe or a container's log, whose collector needs JSON lines. The system log's sink tells the two apart.

- **RT-016** (MUST) The Standard Distribution's system log MUST go to stdout through a `ConsoleSink` in the format that the environment variable `LOG_FORMAT` names, `json`, `pretty` or `auto`, and in `auto` when it is not set (SCON-005, SCON-006). Until a script configures its app log, the app log MUST go there too (LOG-027). An operator who runs the service in a container with a terminal attached sets `LOG_FORMAT=json`.

A script sizes what it runs to the machine it runs on, such as a pool of connections to its CPUs, or to the workers that run it, and names its instance, such as a client id that a broker sees, from the machine's host name. Its `Config` reads both from `process` (CORE-045, DSL-130).

- **RT-018** (MUST) The Standard Distribution MUST give a script's `Config`, as `process`, `pid`, `arch`, `platform`, `cpus`, `memory` and `hostname`, through `@tessere/config`'s `ProcessValues`, as [its specification](../components/config/SPEC.md#21-process) defines them.

An author debugs a script with `tessere debug` and VS Code (DBG-001, CLI-005). The Standard Distribution names the debug session of [`@tessere/debugger-dap`](../components/debugger-dap/SPEC.md) under `debugger` (CORE-050), which speaks the Debug Adapter Protocol (DBG-012). Only `tessere debug` turns debug mode on, as `tessere test --debug` will (DBG-008), so `tessere run`, and the image's default command, never debug (DBG-008).

## 2. The package

The package depends on `@tessere/distro` and on exactly the component packages its service definition names, as components or as the classes of shared services (DIST-001), as `tessere-distro init` sets up every distribution (DIST-008). Its tests use `@tessere/runtime`, a devDependency. Its `services.yaml` is kept in step with its dependencies with `tessere-distro update`, and the `distributions` step of `npm run lint` checks it with `tessere-distro check` (DIST-010). It imports only the public exports of its dependencies, as a distribution outside this repository would (RT-012).

- [src/index.ts](src/index.ts) exports `distribution`, the `Distribution` that `readDistribution` reads from this package: its name and version, and its `services.yaml`.
- [src/bin.ts](src/bin.ts), the package's `tessere` bin, runs `main`, the `tessere` command of `@tessere/distro`, with that distribution, and sets the exit code of the process to what it gives.

## 3. Starting a service

`tessere run` and the other commands are `@tessere/distro`'s ([packages/distro/SPEC.md, section 4](../distro/SPEC.md#4-the-tessere-command)), run with this distribution, which they name in the system log when a service starts and with `--version` (DIST-004).

## 4. Docker image

The image is built from the package as npm installs it, by [Dockerfile](Dockerfile), which has nothing particular to the Standard Distribution, so a custom distribution can use it as it is (DIST-001, RT-001). `npm run image` packs the package, and the workspace packages it depends on, into the `packages/` directory of a build context, and builds the image with the Node.js version of `.nvmrc`, as `ghcr.io/tesserehq/tessere:<version>` and `:latest`: the name GitHub's container registry gives an image of the package's repository, `ghcr.io/<owner>/<name without scope>`, which the image is labelled with too, so that the registry links it to the repository. The Dockerfile takes the build argument `DISTRIBUTION`, what `npm install` installs: by default every tarball in the context's `packages/`, or a name and version from the registry, such as `@acme/tessere@1.0.0`.

- The image is based on `node:<version>-slim`. The distribution is installed in `/opt/tessere`, without development dependencies and without running install scripts. Then the install scripts of exactly the packages that an installed package names, as `"tessere": { "installScripts": [...] }` in its `package.json`, run, through `npm rebuild`, allowed by an `allowScripts` written for them: `@tessere/kafka` names Kafka's client, `@confluentinc/kafka-javascript`, whose script downloads its native binary ([Install scripts](../components/SPEC.md#install-scripts)). Only the packages at the top of `node_modules` are read for the names. The distribution is then left without the files Node doesn't load when it runs: type declarations, source maps, TypeScript sources, which Node doesn't run from `node_modules`, and Markdown, which are half of what npm installs. Licence and notice files stay, which an image that is handed on must hold. It is installed in a stage of its own, so that neither the build context nor npm's cache reaches the image.
- The entrypoint is `tessere`, run by `tini`, which passes signals on, so that `docker stop` stops a service gracefully, and Ctrl+C stops any command, as on a host (RT-007).
- The image runs as the user `node`, uid 1000, not as root (RT-004).
- The working folder is `/work`, where `docker run -v "$PWD:/work"` puts the host's files, so that every command works on them as an installed `tessere` does (RT-013). A `.env` file there sets environment variables.
- The default command is `run --script /app/script/index.tess`. A service image copies its script to `/app/script` (RT-002); `run` validates it first, and exits with 1 and its errors if it has any (RT-003).
- `LOG_FORMAT` isn't set, so the system log is written as JSON lines, unless the container has a terminal (RT-016).
- For more than one platform, such as `linux/amd64` and `linux/arm64` (RT-005), pass `--platform` to `npm run image`, with a builder that supports it.

### The `tessere` script

[docker/tessere](docker/tessere) is a Bash script that runs the image as the `tessere` command (RT-017), for users who download it, into a folder on their `PATH` or a project's folder, rather than install Node.js. It doesn't depend on where it is: it works on the folder it is run from, and the user's home folder. It is not part of the npm package.

- It runs `docker run --rm` with the user's home folder, and the folder it is run in if it is outside the home folder, mounted at the same paths as on the host, and the folder it is run in as the container's working folder. It passes its arguments to `tessere` as they are, so that a path, relative or absolute, means the same in the container as on the host, and diagnostics name files as the user does. Files outside those folders aren't there, unless `TESSERE_DOCKER_OPTS` mounts them. It refuses to run in a folder whose mount would hide the image's own files, such as `/`, `/usr` or `/opt`, and leaves out a home folder that would. It doesn't use the image's `/work`, which is for `docker run` without it (RT-013). Without arguments, it passes `--help`, as `tessere` shows its help without them, since the image would otherwise run its default command (RT-003).
- It pulls the image first when `docker image inspect` doesn't find it, with the progress on stderr, and otherwise runs the image it has.
- It runs the image `TESSERE_IMAGE` names, `ghcr.io/tesserehq/tessere:latest` by default, which CI publishes and `npm run image` also tags, on the network `TESSERE_NETWORK` names, `host` by default, so that a service's ports are the host's and it reaches the host's services on `localhost`, with the options `TESSERE_DOCKER_OPTS` adds, split on spaces.
- On Linux it runs as the user's uid and gid, so that the files a command writes are the user's. On macOS it runs as the image's user, since Docker Desktop gives shared files the user's ownership. On other systems it stops with exit code 2, naming WSL as the way to run it on Windows.
- It passes the environment on, so that the command gets what an installed `tessere` would: a variable set as in `PORT=8081 tessere run` reaches the script, and takes precedence over `.env`, as it does there. It names each variable that `compgen -e` lists with `--env NAME`, for which docker gives the value it has in its own environment, so that values, such as secrets, stay off the command line, and an empty variable is passed on empty. `HOME` is passed on, since the home folder is at its own path in the container. It leaves out the variables that set up the host's own system, which the container has its own of: `PATH`, which doesn't hold the image's programs, `HOSTNAME`, `TMPDIR`, `TMP` and `TEMP`, which may name a folder the container doesn't have, such as macOS's `/var/folders/...`, `NODE_OPTIONS` and `NODE_PATH`, whose flags and module folders are for the host's Node.js, the `LD_*` variables of its libraries, and its own `TESSERE_IMAGE`, `TESSERE_NETWORK` and `TESSERE_DOCKER_OPTS`. `-e NAME` in `TESSERE_DOCKER_OPTS` passes one on all the same.
- It gives the container a terminal only when stdin, stdout and stderr are all terminals, since a container's terminal joins stdout and stderr (CLI-008). It `exec`s `docker run`, so that the command's exit code is the script's, and the signals it receives reach the container.
- It stops with exit code 127 when Docker isn't installed.

`DockerWrapper.test.ts` runs it with a `docker` and a `uname` of the test's own; `npm run test:image` runs it on the image, and checks with `printenv` that the container gets a variable it is given, and the image's `PATH`.

`npm run test:image` builds the image and checks it with files of its own: `--version`, `validate` on mounted files, its user, that Kafka's client loads, with its native binary, a service image that answers and stops with 0 on `SIGTERM`, and one whose script has errors. CI runs it in a job of its own, since it needs a Docker daemon.

## Status

The Standard Distribution holds only its wiring: `services.yaml`, its dependencies, and a bin that runs the `tessere` command of `@tessere/distro`, which names it and its version (DIST-004). Its tests cover only what it adds (NFR-019): `StandardDistribution.test.ts` its name, version and service definition, that `LOG_FORMAT` reaches its console sink, and `TESSERE_TELEMETRY` its OpenTelemetry engine, and that it debugs with `@tessere/debugger-dap`'s session, which only debug mode starts, `bin.test.ts` its bin, and `DockerWrapper.test.ts` the `docker/tessere` script. What its components do is tested in their packages, and end to end in [packages/qa](../qa). The system log is written in the format `LOG_FORMAT` names, by default for reading on a terminal and as JSON lines elsewhere (RT-016). A script's `Config` reads `process` from `ProcessValues`, and `StandardDistribution.test.ts` checks the names it gives (RT-018).

The Docker image is built from the package, and `npm run test:image` checks RT-001 to RT-004, RT-013 and the `tessere` script (RT-017) in CI. The `publish-image` job of CI publishes it from each push to `main` whose checks pass, for `linux/amd64` and `linux/arm64` (RT-005), to GitHub's container registry, as `ghcr.io/tesserehq/tessere:latest` and `:sha-<commit>`. Images of released versions aren't published yet. Not yet done: liveness and readiness endpoints (RT-006) and a configurable grace period on `SIGTERM` (RT-007).
