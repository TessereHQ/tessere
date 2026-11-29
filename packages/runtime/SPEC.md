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

A service can run on several workers, processes on one machine that each run the whole service, as `tessere run` does with `TESSERE_WORKERS` ([the distro SPEC](../distro/SPEC.md#4-the-tessere-command), [the draft proposal](../../docs/proposals/workers.md)). `Runtime.start` takes the worker, its number and the count, 1 of 1 by default, and refuses one that is not of its count. The first worker starts every listener. Each other one starts only the listeners whose type declares `workers: all` in its manifest; a listener type that declares `one`, or nothing, runs in the first only. `Runtime.listeners` gives, for the service model of a validated script, each listener of its root with its id, its type and the workers it runs in, without building anything, so that the process that starts the workers can tell. On several workers, the runtime's own records of the system log, from `The service is starting` to the service's stop, name the `worker`. `Runtime.log` is the system log, which the distribution's `Logger` writes.

A distribution's telemetry provider, the shared service its service definition names under `telemetry`, from [the draft proposal for OpenTelemetry](../../docs/proposals/opentelemetry.md), takes part in these steps:

- `ServiceLocator.create` checks that `telemetry` names a shared service that implements `ITelemetryProvider` (CORE-047), and fails to load the definition otherwise. The service locator gives each instance whose type names `$telemetry` a handle of its own, from the provider's `forComponent`, with the type, the id, and the name and version of its package, and `NOOP_TELEMETRY` in a distribution without a provider (FW-016). `ExecutionContextStore.trace()` asks the provider for the trace of the code running now, and gives nothing if it fails.
- `Runtime.start` starts the provider once the script is validated, before it is built, so that what components do while they are built is recorded too, with the `title` and `version` of the script's root block, when they are given as text, the distribution's name and version, and the worker, and gives it the system log (FW-017). A provider that can't start stops the service starting. `validate`, `bundle` and `test` never start it. `Runtime.startTelemetry` lets the primary of a service on several workers start it for its own records, without building anything. `Runtime.telemetry` is the provider.
- On stop, `ServiceLocator.close` flushes every other shared service first, the logger among them, and the provider last, since what they deliver may go through it. A provider that fails to flush is reported on stderr, and doesn't stop the service from stopping.

On stop, the listeners drain, and the shared services are flushed, so the log delivers what it holds (LOG-012). A build that fails flushes them too. `%env(NAME)%` and `%secret(NAME)%` are both read from environment variables for now.

`Runtime.validate` and `Runtime.bundle` carry out the first two steps without starting anything. `Runtime.test` checks each test file of a path as part of its script, and runs each of its tests in a build session of its own, as [section 3](#3-status) describes.

## 3. Status

`Runtime` and `readDistribution` are implemented, and `@tessere/distro`'s `tessere` command, and with it the Standard Distribution, `@tessere/tessere`, are built on them. `validate`, `run` and `bundle` work end to end. `Runtime.test.ts` shows it with scripts of its own (NFR-018), on a free port, on a distribution of its tests' own, [test/services.yaml](test/services.yaml): an HTTP route, a workflow with a data step, and a responder. The app log works: by default with the system log, or as a script's `Logger` block configures it. A project of several files bundles into one file that runs on its own. A script runs workflows on a timetable, through the schedule listener. The service locator reads the shared service the service definition names under `process` (CORE-045) into the wiring, whose schema the DSL checks scripts against (DSL-130), and `Builder` reads its values once for each build, before the `Config`, checks them against the schema, and gives them to every expression evaluated at instantiation as `process`.

`Runtime.test` runs the test files of a path, as `tessere test` (CLI-004) does with `--path`: a directory's `*.test.tess` files, at any depth, or one test file; and only the tests `only` names. `TestFileFinder` ([src/TestFiles.ts](src/TestFiles.ts)) finds the scripts of each test file, `quote.test.tess`: the main files of the nearest directory, from its own up and not above the project root, that has any, that hold `quote.tess`, by importing it or being it, or all of them if there is no `quote.tess`; or the script it is given. `Runtime.test` checks each script once, then each test file attached to it (the DSL's `attach`, with the test root the service definition names as `testRoot`), and runs each test of `@tessere/test` in a build session of its own, with its mocks in place, every other connector and model replaced by one that refuses every call, and its `env` as the only environment of the build, and its `process` in place of the distribution's values with the same names. It records the app log of each test, and gives the results, which the `tessere` command reports. `ScriptTests.test.ts` runs it end to end, as [the draft proposal](../../docs/proposals/testing.md) describes.

Telemetry works as section 2 describes. `Runtime.test.ts` runs scripts on a distribution of its own with Core's `RecordingTelemetry` as its provider, [test/telemetry.yaml](test/telemetry.yaml), and `ServiceLocator.test.ts` checks the handles, the `telemetry` key and the order of the flushes.

A service on several workers works as section 2 describes: `Runtime.start` with a worker, `Runtime.listeners`, and `Processor.start` with which of the project's listeners to start. The service locator refuses a manifest whose type declares `workers` other than `all` or `one`, or declares it on a type that is not a listener. `Runtime.test.ts` starts a script with an HTTP and a schedule listener as the first and the second of two workers, and as one of one.
