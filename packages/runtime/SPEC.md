# @tessere/runtime specification

This document specifies `@tessere/runtime`, the Standard Distribution, in detail. It is part of the Tessere specification: read [section 5 of the top-level SPEC.md](../../SPEC.md#5-runtime) first, which explains the runtime's role and holds its requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a skeleton. The runtime will be specified here as it is designed.

## 1. Service definition

The Standard Distribution's service definition is [services.yaml](services.yaml) (CORE-022, DIST-007). It lists the component packages the runtime includes, which DIST-003 requires at minimum, and the shared services injected into them. Which further components it includes is open ([OQ-6](../../SPEC.md#oq-6-licensing-model)).

Someone who runs `tessere run` in a terminal, with a script that does not configure its log, should be able to read what the service writes. A production service writes to a file, a pipe or a container's log, whose collector needs JSON lines. The system log's sink tells the two apart.

- **RT-016** (MUST) The Standard Distribution's system log MUST go to stdout through a `ConsoleSink` in the format that the environment variable `LOG_FORMAT` names, `json`, `pretty` or `auto`, and in `auto` when it is not set (SCON-005, SCON-006). Until a script configures its app log, the app log MUST go there too (LOG-027). An operator who runs the service in a container with a terminal attached sets `LOG_FORMAT=json`.

## 2. CLI definition

The `tessere` command is [src/bin.ts](src/bin.ts), built on the CLI component (RT-014). The CLI component takes no positional values, so a script is named with `--script`:

| Command                                                 | Does                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `tessere validate --script <file>`                      | Reports the script's diagnostics, and exits with 1 if any is an error (CLI-001).                       |
| `tessere run --script <file>`                           | Starts the service, and stops it on `SIGINT` or `SIGTERM` (CLI-002, FW-005).                           |
| `tessere bundle --script <file> --target <file or dir>` | Validates the script and, if it has no errors, writes it to the target as one file (CLI-011, DSL-125). |

Each command takes `--root <dir>`, the project root, which the script's imports and files may not leave (DSL-123). It defaults to the script's directory. `bundle` writes into a target that is a directory, or ends with a separator, under the script's file name. It refuses a target that is one of the script's own files, and creates the target's directory.

Global options are `--quiet` and `--nocolor`. Before a command runs, a `.env` file in the working folder, if there is one, sets environment variables that are not already set. Diagnostics that are errors go to stderr, and other diagnostics to the log stream (CLI-008).

## 3. Starting a service

`Runtime` ([src/Runtime.ts](src/Runtime.ts)) carries out the steps of the runtime engine:

1. `ServiceLocator.create` reads `services.yaml`, the manifests of the packages it lists and their exports, and creates the shared services and expression engines.
2. `Dsl.process` turns the script into a service model, with the project root, which `Builder` is given too. If any diagnostic is an error, nothing starts (RT-015).
3. `Builder.build` evaluates the project's `Config`, then builds every component from its manifest's `construct`, and returns the `Project`.
4. `Processor.start` starts each listener with a `WorkflowResolver` over the project's workflows and the config.

On stop, the listeners drain, and the shared services are flushed, so the log delivers what it holds (LOG-012). `%env(NAME)%` and `%secret(NAME)%` are both read from environment variables for now.

## 4. Docker image

To be specified: the image build, its entrypoint and default command, and its script location (RT-001 to RT-005, RT-013).

## Status

`validate`, `run` and `bundle` work end to end. `Runtime.test.ts` shows it with scripts of its own (NFR-018), on a free port: an HTTP route, a workflow with a data step, and a responder, as in [examples/hello](../../examples/hello/index.tess). The app log works: by default with the system log, or as a script's `Logger` block configures it. The system log is written in the format `LOG_FORMAT` names, by default for reading on a terminal and as JSON lines elsewhere (RT-016). A project of several files, such as [examples/tea-shop](../../examples/tea-shop), bundles into one file that runs on its own. A script runs workflows on a timetable, as [examples/hello-schedule](../../examples/hello-schedule/index.tess) does, through the schedule listener of [the draft proposal](../../docs/proposals/schedule-listener.md); `tessere run` keeps the process alive until it is stopped, even when no listener holds anything open. Not yet done: the other commands (CLI-003 to CLI-009) and the Docker image (RT-001 to RT-005, RT-013).

`tessere test` (CLI-004) runs the test files of `--path`, which it requires: a directory's `*.test.tess` files, at any depth, or one test file; and only the tests `--only` names. `TestFileFinder` finds the scripts of each test file, `quote.test.tess`: the main files of the nearest directory, from its own up and not above `--root`, that has any, that hold `quote.tess`, by importing it or being it, or all of them if there is no `quote.tess`; or the script `--script` names. `Runtime.test` checks each script once, then each test file attached to it (the DSL's `attach`, with the test root the service definition names as `testRoot`), and runs each test of `@tessere/test` in a build session of its own, with its mocks in place, every other connector and model replaced by one that refuses every call, and its `env` as the only environment of the build. It records the app log of each test, and prints the report to stdout, exiting with 1 when a test fails or a file can't run. `ScriptTests.test.ts` runs it end to end, as [the draft proposal](../../docs/proposals/testing.md) describes.
