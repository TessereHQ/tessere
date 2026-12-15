# @tessere/tessere-cli specification

This document specifies `@tessere/tessere-cli`, the CLI Distribution, in detail. It is part of the Tessere specification: read [section 5 of the top-level SPEC.md](../../SPEC.md#5-distributions) first, which explains distributions and holds its requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

The CLI Distribution is a distribution of command-line apps (DIST-013): its scripts' root is `App`, of [`@tessere/app`](../components/app/SPEC.md), and its command, `tessere-cli`, runs an app once for each command line. The runtime engine is `@tessere/runtime`'s, and the command is `@tessere/distro`'s, as for every distribution. This package holds only what makes the CLI Distribution: its service definition, its dependencies, the helpers its expressions find on `util`, its bin and its image. It is built as the Standard Distribution is, and the two can be installed side by side, since their commands have different names (DIST-014).

## 1. Service definition

The CLI Distribution's service definition is [services.yaml](services.yaml) (CORE-022, DIST-007). It names the distribution Tessere CLI Distribution, the name its command shows (DIST-011), names `App` as the root of its scripts and `TestSuite` as the root of their tests, and lists its components: those of the Standard Distribution that an app uses, the workflow engine, the connectors, agents and their models, the logger and its sinks, and the tests, with `@tessere/app` in place of `@tessere/service`, and without listeners, since an app's commands are its entry points.

- **The system log** goes to stderr through a `ConsoleSink`, in the format `LOG_FORMAT` names, as in the Standard Distribution (RT-016), so that stdout holds only what the app writes (CLI-008). Its level is `LOG_LEVEL`'s, and `warn` when it is not set, `%env(LOG_LEVEL, "warn")%` (CORE-024), so that a run of an app writes nothing but its output unless something is wrong. Until a script configures its app log, the app log goes there too (LOG-027).
- **The rest** is the Standard Distribution's: the expression engines, with the same helpers on `util` (RT-020 to RT-025), from [src/util.ts](src/util.ts), `ProcessValues` as `process` (RT-018), the OpenTelemetry engine, which `TESSERE_TELEMETRY` turns on (OBS-005), and the debug session of `@tessere/debugger-dap` (DBG-012).

## 2. The package

The package depends on `@tessere/distro` and on exactly the component packages its service definition names (DIST-001), and is kept in step with them with `tessere-distro update`, which the `distributions` step of `npm run lint` checks (DIST-010). Its tests use `@tessere/runtime`, a devDependency. It imports only the public exports of its dependencies, as a distribution outside this repository would (RT-012).

- [src/index.ts](src/index.ts) exports `distribution`, the `Distribution` that `readDistribution` reads from this package: its name and version, its command, `tessere-cli`, from its bin (DIST-014), and its `services.yaml`.
- [src/util.ts](src/util.ts) exports the helpers that `services.yaml` mounts, which the package exports as `@tessere/tessere-cli/util`.
- [skill/chapter.markdown](skill/chapter.markdown) is its chapter of the agent skill (SKILL-002), which says what the Standard Distribution's does, for apps. The scripts that its code is taken from are beside it, and aren't published.
- [src/bin.ts](src/bin.ts), the package's `tessere-cli` bin, runs `main`, the command of `@tessere/distro`, with that distribution, and sets the exit code of the process to what it gives.

## 3. Running an app

`tessere-cli run --script <script> -- <line>` validates the script, and runs the app it describes once, with the line after `--`, writing to the process's stdout and stderr, and exits with the app's exit code (CLI-002). `tessere-cli debug` does the same in debug mode, with the distribution's debug session (CLI-005). `--watch` and `--workers` are refused for an app, which runs once, in one process. `validate`, `bundle`, `test` and the group `export`, with `export components` and `export skills`, work as for any distribution ([packages/distro/SPEC.md, section 4](../distro/SPEC.md#4-the-tessere-command)).

## 4. Docker image

The image is built from the package as npm installs it, by [Dockerfile](Dockerfile), the Standard Distribution's, whose entrypoint is `tessere-cli` in place of `tessere`, since an exec-form entrypoint can't take a build argument ([packages/tessere/SPEC.md, section 4](../tessere/SPEC.md#4-docker-image)). `src/Dockerfile.test.ts` checks that the two differ only there. `npm run image tessere-cli` builds it as `ghcr.io/tesserehq/tessere-cli:<version>` and `:latest`.

An app's image copies its script to `/app/script`, as a service image does (RT-002), and makes the app its entrypoint, with the line that `docker run` gives after the image:

```dockerfile
FROM ghcr.io/tesserehq/tessere-cli:latest
COPY ./app /app/script
ENTRYPOINT ["/usr/bin/tini", "--", "tessere-cli", "run", "--script", "/app/script/index.tess", "--"]
CMD []
```

## Status

The CLI Distribution holds only its wiring: `services.yaml`, its dependencies, the helpers it mounts, a bin that runs the command of `@tessere/distro`, which names it, its command and its version (DIST-004, DIST-011, DIST-014), and its Dockerfile. Its tests cover only what it adds (NFR-019): `CliDistribution.test.ts` its name, version, command and service definition, its root types, that it has no listeners, that its log goes to stderr from `warn` up, `LOG_FORMAT` and `TESSERE_TELEMETRY`, its helpers and its debug session; `util.test.ts` those helpers; `bin.test.ts` its bin; and `Dockerfile.test.ts` its Dockerfile. Apps are tested end to end in [packages/qa](../qa), on a distribution of the tests' own. CI publishes its image as it does the Standard Distribution's, and releases its npm package with the others (CONTRIBUTING.md, "Releasing"); `npm run test:image` checks only the Standard Distribution's image. No release is published yet. Not yet done: a script that runs the image as the `tessere-cli` command, as `docker/tessere` does for `tessere` (RT-017), and shipping an app as a package of its own (the proposal's third phase).

## License

[Apache-2.0](LICENSE)
