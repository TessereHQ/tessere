# @tessere/runtime specification

This document specifies `@tessere/runtime`, the Standard Distribution, in detail. It is part of the Tessere specification: read [section 5 of the top-level SPEC.md](../../SPEC.md#5-runtime) first, which explains the runtime's role and holds its requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a skeleton. The runtime will be specified here as it is designed.

## 1. Service definition

The Standard Distribution's service definition is [services.yaml](services.yaml) (CORE-022, DIST-007). It lists the component packages the runtime includes, which DIST-003 requires at minimum, and the shared services injected into them. Which further components it includes is open ([OQ-6](../../SPEC.md#oq-6-licensing-model)).

## 2. CLI definition

The `tessere` command is [src/bin.ts](src/bin.ts), built on the CLI component (RT-014). The CLI component takes no positional values, so a script is named with `--script`:

| Command                            | Does                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `tessere validate --script <file>` | Reports the script's diagnostics, and exits with 1 if any is an error (CLI-001). |
| `tessere run --script <file>`      | Starts the service, and stops it on `SIGINT` or `SIGTERM` (CLI-002, FW-005).     |

Global options are `--quiet` and `--nocolor`. Before a command runs, a `.env` file in the working folder, if there is one, sets environment variables that are not already set. Diagnostics that are errors go to stderr, and other diagnostics to the log stream (CLI-008).

## 3. Starting a service

`Runtime` ([src/Runtime.ts](src/Runtime.ts)) carries out the steps of the runtime engine:

1. `ServiceLocator.create` reads `services.yaml`, the manifests of the packages it lists and their exports, and creates the shared services and expression engines.
2. `Dsl.process` turns the script into a service model. If any diagnostic is an error, nothing starts (RT-015).
3. `Builder.build` evaluates the project's `Config`, then builds every component from its manifest's `construct`, and returns the `Project`.
4. `Processor.start` starts each listener with a `WorkflowResolver` over the project's workflows and the config.

On stop, the listeners drain, and the shared services are flushed, so the log delivers what it holds (LOG-012). `%env(NAME)%` and `%secret(NAME)%` are both read from environment variables for now.

## 4. Docker image

To be specified: the image build, its entrypoint and default command, and its script location (RT-001 to RT-005, RT-013).

## Status

`validate` and `run` work end to end for [examples/hello](../../examples/hello/index.tess): an HTTP route, a workflow with a data step, and a responder. `Runtime.test.ts` runs it on a free port. Not yet done: the other commands (CLI-003 to CLI-009), connectors in a running service (the HTTP connector still has its earlier constructor), the app log, and the Docker image (RT-001 to RT-005, RT-013).
