# @tessere/framework specification

This document specifies `@tessere/framework` in detail. It is part of the Tessere specification: read [section 4 of the top-level SPEC.md](../../SPEC.md#4-framework) first, which explains the framework's role and holds its requirements, and [section 5](../../SPEC.md#5-runtime), whose runtime engine and `tessere` command the framework holds for every distribution. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a skeleton. The service locator, the builder and the processor are described in [section 4.8 of the top-level SPEC.md](../../SPEC.md#48-status) for now; they will be specified here as they are designed.

## 1. Distributions

A distribution is described to the framework by a `Distribution` ([src/Distribution.ts](src/Distribution.ts)): the name and version of its npm package, which it reports (DIST-004), and the path of its service definition, `services.yaml` (DIST-007). The service locator resolves the component packages and shared services the definition names from the definition's own path, so they are the distribution's own dependencies, and a package the distribution doesn't depend on can't be loaded (RT-008).

`readDistribution(directory)` reads a distribution from the directory of its package: the name and version from its `package.json`, and the `services.yaml` beside it. A distribution's own code calls it with its package's directory, as the Standard Distribution's [src/index.ts](../runtime/src/index.ts) does. It refuses a `package.json` that can't be read, or that gives no name or version.

A distribution's service definition must declare a `Logger` shared service, as `@tessere/logger` provides, since the runtime engine writes the system log through it, and `tessere test` records each test's app log through it.

## 2. The runtime engine

`Runtime` ([src/Runtime.ts](src/Runtime.ts)) carries out the steps of the runtime engine for a distribution:

1. `Runtime.create` has `ServiceLocator.create` read the distribution's `services.yaml`, the manifests of the packages it lists and their exports, and create the shared services and expression engines.
2. `Runtime.start` writes `The service is starting` to the system log, with the distribution's name and version and the script (DIST-004). `Dsl.process` then turns the script into a service model, with the project root, which `Builder` is given too. If any diagnostic is an error, nothing starts (RT-015).
3. `Builder.build` evaluates the project's `Config`, then builds every component from its manifest's `construct`, and returns the `Project`.
4. `Processor.start` starts each listener with a `WorkflowResolver` over the project's workflows and the config.

On stop, the listeners drain, and the shared services are flushed, so the log delivers what it holds (LOG-012). `%env(NAME)%` and `%secret(NAME)%` are both read from environment variables for now.

`Runtime.validate` and `Runtime.bundle` carry out the first two steps without starting anything. `Runtime.test` checks each test file of a path as part of its script, and runs each of its tests in a build session of its own, as [section 4](#4-status) describes.

## 3. The `tessere` command

The `tessere` command is `main(distribution, args)` ([src/Cli.ts](src/Cli.ts)), built on the CLI component (RT-014). A distribution's bin calls it with the distribution, and sets the exit code of its process to what it resolves with; it reads the command line of the process when it is given no arguments. The CLI component takes no positional values, so a script is named with `--script`:

| Command                                                 | Does                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `tessere validate --script <file>`                      | Reports the script's diagnostics, and exits with 1 if any is an error (CLI-001).                       |
| `tessere run --script <file>`                           | Starts the service, and stops it on `SIGINT` or `SIGTERM` (CLI-002, FW-005).                           |
| `tessere bundle --script <file> --target <file or dir>` | Validates the script and, if it has no errors, writes it to the target as one file (CLI-011, DSL-125). |
| `tessere test --path <dir or file>`                     | Runs the tests of the path (CLI-004), as [section 4](#4-status) describes.                             |

Each command takes `--root <dir>`, the project root, which the script's imports and files may not leave (DSL-123). It defaults to the script's directory. `bundle` writes into a target that is a directory, or ends with a separator, under the script's file name. It refuses a target that is one of the script's own files, and creates the target's directory.

Global options are `--quiet`, `--nocolor`, `--version`, which writes the distribution's name and version (DIST-004), and `--help`. The help's banner names the distribution and its version too. Before a command runs, a `.env` file in the working folder, if there is one, sets environment variables that are not already set. Diagnostics that are errors go to stderr, and other diagnostics to the log stream (CLI-008).

## 4. Status

`Runtime`, `main` and `readDistribution` are implemented, and the Standard Distribution, `@tessere/runtime`, is built on them alone. `validate`, `run` and `bundle` work end to end. `Runtime.test.ts` shows it with scripts of its own (NFR-018), on a free port, on a distribution of its tests' own, [test/services.yaml](test/services.yaml): an HTTP route, a workflow with a data step, and a responder. The app log works: by default with the system log, or as a script's `Logger` block configures it. A project of several files bundles into one file that runs on its own. A script runs workflows on a timetable, through the schedule listener; `tessere run` keeps the process alive until it is stopped, even when no listener holds anything open. `Cli.test.ts` runs every command as a distribution's bin does. Not yet done: the other commands (CLI-003, CLI-005 to CLI-007, CLI-009).

`tessere test` (CLI-004) runs the test files of `--path`, which it requires: a directory's `*.test.tess` files, at any depth, or one test file; and only the tests `--only` names. `TestFileFinder` ([src/TestFiles.ts](src/TestFiles.ts)) finds the scripts of each test file, `quote.test.tess`: the main files of the nearest directory, from its own up and not above `--root`, that has any, that hold `quote.tess`, by importing it or being it, or all of them if there is no `quote.tess`; or the script `--script` names. `Runtime.test` checks each script once, then each test file attached to it (the DSL's `attach`, with the test root the service definition names as `testRoot`), and runs each test of `@tessere/test` in a build session of its own, with its mocks in place, every other connector and model replaced by one that refuses every call, and its `env` as the only environment of the build. It records the app log of each test, and prints the report to stdout, exiting with 1 when a test fails or a file can't run. `ScriptTests.test.ts` runs it end to end, as [the draft proposal](../../docs/proposals/testing.md) describes.
