# @tessere/runtime specification

This document specifies `@tessere/runtime` in detail. It is part of the Tessere specification: read [section 4 of the top-level SPEC.md](../../SPEC.md#4-runtime) first, which explains the runtime's role and holds its requirements, and [section 5](../../SPEC.md#5-distributions), whose distributions run their scripts on its runtime engine. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

The `tessere` command, which every distribution runs, is `@tessere/distro`'s, and is specified in [packages/distro/SPEC.md](../distro/SPEC.md#4-the-tessere-command). It is built on the runtime engine this package holds.

> This document is a skeleton. The service locator, the builder and the processor are described in [section 4.9 of the top-level SPEC.md](../../SPEC.md#49-status) for now; they will be specified here as they are designed.

## 1. Distributions

A distribution is described to the runtime by a `Distribution` ([src/Distribution.ts](src/Distribution.ts)): the name and version of its npm package, which it reports (DIST-004), and the path of its service definition, `services.yaml` (DIST-007). The service locator resolves the component packages and shared services the definition names from the definition's own path, so they are the distribution's own dependencies, and a package the distribution doesn't depend on can't be loaded (RT-008).

`readDistribution(directory)` reads a distribution from the directory of its package: the name and version from its `package.json`, and the `services.yaml` beside it. A distribution's own code calls it with its package's directory, as the Standard Distribution's [src/index.ts](../tessere/src/index.ts) does, through `@tessere/distro`, which exports it too. It refuses a `package.json` that can't be read, or that gives no name or version.

A distribution's service definition must declare a `Logger` shared service, as `@tessere/logger` provides, since the runtime engine writes the system log through it, and `tessere test` records each test's app log through it.

## 2. The runtime engine

`Runtime` ([src/Runtime.ts](src/Runtime.ts)) carries out the steps of the runtime engine for a distribution:

1. `Runtime.create` has `ServiceLocator.create` read the distribution's `services.yaml`, the manifests of the packages it lists and their exports, and create the shared services and expression engines.
2. `Runtime.start` writes `The service is starting` to the system log, with the distribution's name and version and the script (DIST-004). `Dsl.process` then turns the script into a service model, with the project root, which `Builder` is given too. If any diagnostic is an error, nothing starts (RT-015).
3. `Builder.build` evaluates the project's `Config`, then builds every component from its manifest's `construct`, and returns the `Project`.
4. `Processor.start` starts each listener with a `WorkflowResolver` over the project's workflows and the config.

On stop, the listeners drain, and the shared services are flushed, so the log delivers what it holds (LOG-012). `%env(NAME)%` and `%secret(NAME)%` are both read from environment variables for now.

`Runtime.validate` and `Runtime.bundle` carry out the first two steps without starting anything. `Runtime.test` checks each test file of a path as part of its script, and runs each of its tests in a build session of its own, as [section 3](#3-status) describes.

## 3. Status

`Runtime` and `readDistribution` are implemented, and `@tessere/distro`'s `tessere` command, and with it the Standard Distribution, `@tessere/tessere`, are built on them. `validate`, `run` and `bundle` work end to end. `Runtime.test.ts` shows it with scripts of its own (NFR-018), on a free port, on a distribution of its tests' own, [test/services.yaml](test/services.yaml): an HTTP route, a workflow with a data step, and a responder. The app log works: by default with the system log, or as a script's `Logger` block configures it. A project of several files bundles into one file that runs on its own. A script runs workflows on a timetable, through the schedule listener. The service locator reads the shared service the service definition names under `process` (CORE-045) into the wiring, whose schema the DSL checks scripts against (DSL-130), and `Builder` reads its values once for each build, before the `Config`, checks them against the schema, and gives them to every expression evaluated at instantiation as `process`.

`Runtime.test` runs the test files of a path, as `tessere test` (CLI-004) does with `--path`: a directory's `*.test.tess` files, at any depth, or one test file; and only the tests `only` names. `TestFileFinder` ([src/TestFiles.ts](src/TestFiles.ts)) finds the scripts of each test file, `quote.test.tess`: the main files of the nearest directory, from its own up and not above the project root, that has any, that hold `quote.tess`, by importing it or being it, or all of them if there is no `quote.tess`; or the script it is given. `Runtime.test` checks each script once, then each test file attached to it (the DSL's `attach`, with the test root the service definition names as `testRoot`), and runs each test of `@tessere/test` in a build session of its own, with its mocks in place, every other connector and model replaced by one that refuses every call, and its `env` as the only environment of the build, and its `process` in place of the distribution's values with the same names. It records the app log of each test, and gives the results, which the `tessere` command reports. `ScriptTests.test.ts` runs it end to end, as [the draft proposal](../../docs/proposals/testing.md) describes.
