# @tessere/distro specification

This document specifies `@tessere/distro`, the base of every distribution: the `tessere` command, and `tessere-distro`, the tool for building distributions. It is part of the Tessere specification: read [section 5.4 of the top-level SPEC.md](../../SPEC.md#54-building-a-distribution) first, which explains what a distribution is, [section 5.3](../../SPEC.md#53-the-tessere-command), which holds the requirements of the `tessere` command, and [the Core SPEC, section 8](../core/SPEC.md#8-service-definition), which specifies the service definition. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

## 1. Purpose

A distribution is built on `@tessere/distro` (DIST-001, DIST-006). Its bin runs this package's `tessere` command with the distribution (RT-014), and its maintainer sets it up and keeps it in step with `tessere-distro`. The distribution depends on it as one of its `dependencies`, not as a devDependency, because its bin imports it whenever it runs, and a distribution's image installs no devDependencies.

A distribution chooses its components twice: as dependencies in its `package.json`, which decide what is installed with it, and in its service definition, `services.yaml`, which decides what scripts can use (DIST-001). The two must agree, since the service locator resolves each package the definition names from the distribution's folder. `tessere-distro` makes `package.json` the place where the choice is made: it sets a distribution up, and brings the parts of `services.yaml` that follow from the dependencies in step with them. A distribution's maintainer runs it apart from the distribution's own `tessere` command, which DSL authors use.

`@tessere/distro` depends on `@tessere/runtime`, on whose runtime engine the `tessere` command runs scripts, and whose service locator `tessere-distro` loads a definition with, and on the CLI component and its console. It exports `readDistribution` and the `Distribution` type of `@tessere/runtime` too, so that a distribution's own code imports only this package. Nothing depends on it, except distributions.

## 2. Setting a distribution up

- **DIST-008** (MUST) `tessere-distro init` MUST set up a distribution in a folder that holds a `package.json`, without changing anything that is there: a dependency, a field or a file that exists is kept. It MUST add:
  - to `dependencies`, the bare minimum: `@tessere/distro`, `@tessere/project`, `@tessere/config`, `@tessere/workflow`, `@tessere/logger`, `@tessere/sink-console`, `@tessere/expression-javascript` and `@tessere/test`, each with a range of the tool's own version (VER-004, VER-008). The one change it MUST make to what is there is to move `@tessere/distro` from `devDependencies` to `dependencies`, with its range, since the bin needs it when it runs;
  - `"type": "module"`, a bin named `tessere`, `./bin/tessere.js`, `files` that include `bin` and `services.yaml`, and `engines.node`;
  - the files `bin/tessere.js`, which runs the `tessere` command of `@tessere/distro` with the distribution that `readDistribution` reads from the package (RT-014); `services.yaml`, which wires the bare minimum, with the system log on stdout (RT-016) and `@tessere/config`'s `ProcessValues` as what gives `process` (CORE-045); and the `Dockerfile` of the Standard Distribution, which has nothing particular to it (RT-001).

  It MUST refuse a folder without a `package.json`, a package of type `commonjs`, and a bin given as a path.

## 3. Keeping services.yaml in step

`tessere-distro update` reads the distribution's `dependencies`, not its devDependencies, resolves each from its folder, and reads the manifest of each that is a Tessere package: one whose `package.json` names `tessere.manifest` (CORE-016). Then it brings these parts of `services.yaml` in step:

- `components` lists every Tessere package whose manifest declares at least one type. Entries that are there keep their place and their form, such as `{ package, exclude }`; a new one comes after them, in the order of `package.json`; one whose package is no longer a dependency is removed.
- `root` is set to `Project` if it is missing and a component provides it. A `root` no component provides is an error. `testRoot` is set to `TestSuite` if it is missing and a component provides it, and removed when none does.
- A shared service that a dependency declares in its manifest (CORE-044) and that `services` doesn't have is added, as `<package>#<export>` with its `args` and `scope`. If it is an expression engine, it is registered under its indicator, unless another engine has it, and becomes the default if there is none; if it is a subscriber, it is added to `events.subscribers`; if it gives `process`, it is named in `process`, unless another service is, which `update` warns about. A service that is there is never changed, and nor is `process` once it names one.
- A shared service whose `class` names a package that is no longer a dependency is removed, with its entries in `expressions.engines` and `events.subscribers`, and `process`, if it names the service.

Everything else in the file is the maintainer's, and kept as it is written, comments included.

- **DIST-009** (MUST) `tessere-distro update` MUST bring the parts of a distribution's `services.yaml` listed above in step with its `dependencies`, and MUST keep the rest of the file as it is written. It MUST NOT write a definition that would refer to a removed service, remove the default expression engine, have no shared service named `Logger`, which the runtime engine writes the system log through, or that doesn't load in the service locator, and MUST say why. It MUST refuse when a dependency isn't installed. It MUST NOT rewrite a definition that is in step, and SHOULD warn about a Tessere component that is a devDependency, which isn't wired, and about `@tessere/distro` as a devDependency, which the distribution's image wouldn't have.
- **DIST-010** (MUST) `tessere-distro check` MUST fail when `update` would change the definition, listing the changes, or when the definition doesn't load, without changing anything, so that CI can check a distribution.

## 4. The `tessere` command

The `tessere` command is `main(distribution, args)` ([src/TessereCli.ts](src/TessereCli.ts)), built on the CLI component and the runtime engine of `@tessere/runtime` (RT-014). A distribution's bin calls it with the distribution, and sets the exit code of its process to what it resolves with; it reads the command line of the process when it is given no arguments. The CLI component takes no positional values, so a script is named with `--script`:

| Command                                                 | Does                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `tessere validate --script <file>`                      | Reports the script's diagnostics, and exits with 1 if any is an error (CLI-001).                       |
| `tessere run --script <file>`                           | Starts the service, and stops it on `SIGINT` or `SIGTERM` (CLI-002, FW-005), on one or more workers.   |
| `tessere bundle --script <file> --target <file or dir>` | Validates the script and, if it has no errors, writes it to the target as one file (CLI-011, DSL-125). |
| `tessere test --path <dir or file>`                     | Runs the tests of the path (CLI-004), as [the runtime's SPEC](../runtime/SPEC.md#3-status) describes.  |

Each command takes `--root <dir>`, the project root, which the script's imports and files may not leave (DSL-123). It defaults to the script's directory. `bundle` writes into a target that is a directory, or ends with a separator, under the script's file name. It refuses a target that is one of the script's own files, and creates the target's directory. `test` requires `--path`, and takes `--script`, the script every test file is checked against, and `--only`, the tests to run.

`run` takes `--workers <count>`, which takes the place of the environment variable `TESSERE_WORKERS`: how many workers run the service, as [the draft proposal](../../docs/proposals/workers.md) describes. Not set, empty or `1` is one; a whole number above 0 is that many; `0` is one for each CPU, `os.availableParallelism()`; and a percentage from `1%` to `100%` is that share of the CPUs, rounded down, and at least one ([src/Workers.ts](src/Workers.ts)). Any other value fails the command before it starts anything, naming the variable or the option. A count above the CPUs is allowed, and the system log warns about it.

With one worker, `run` starts the service in its own process. With more, its process is their primary ([src/Cluster.ts](src/Cluster.ts)), on the cluster module of Node.js, which shares each listener's port between the workers and hands each new connection to the next one:

1. The primary validates the script and reports its diagnostics; a script with errors exits with 1. A script none of whose listeners runs in every worker, by its type's `workers` in its manifest, runs in the primary's own process, as one worker, and the system log warns that it does.
2. It writes `The service is starting` with the number of workers, and forks each, with the arguments the command was given and its environment, in which `TESSERE_WORKER` is the worker's number, from 1, and `TESSERE_WORKERS` the count. A worker runs the distribution's bin again, which runs the service with `Runtime.start` as that worker, reports no diagnostics, and says `started`, or `failed` with why, over the cluster's channel.
3. Once every worker has started, the primary writes `The service started` with the count. If one can't start, it stops the others, writes `Worker <n> could not start: <why>` to stderr, and exits with 1.
4. On `SIGINT` or `SIGTERM`, it says `stop` to every worker, each of which stops its service as one process does, and exits with 0 once each has exited. A worker ignores those signals, which Ctrl+C sends to every process of the command; one whose primary has gone exits, as the cluster module has it.
5. A worker that exits otherwise has crashed: the primary writes `A worker crashed` to the system log, with its number and how it exited, and forks a new one with the same number. When workers crash five times within 60 seconds, counting a new one that can't start, it stops the others, writes why to stderr, and exits with 1.

Global options are `--quiet`, `--nocolor`, `--version`, which writes the distribution's name and version (DIST-004), and `--help`. The help's banner names the distribution and its version too. Before a command runs, a `.env` file in the working folder, if there is one, sets environment variables that are not already set. Diagnostics that are errors go to stderr, and other diagnostics to the log stream (CLI-008). `test` prints its report to stdout, and exits with 1 when a test fails or a file can't run.

## Status

`init`, `update` and `check` are implemented, in [src/Distro.ts](src/Distro.ts), with the `tessere-distro` command in [src/DistroCli.ts](src/DistroCli.ts). The expression engines declare their shared services in their manifests (CORE-044), and so does `@tessere/config`, whose `Process` gives `process` (CORE-045); no other package declares one yet, so the logger and the system log's sink are the ones `init` writes. The Standard Distribution, `@tessere/tessere`, depends on `@tessere/distro`, as every distribution does, and the `distributions` step of `npm run lint` runs `check` on it. Not yet done: declarations for the system log's sinks and the logger, so that `update` can wire them too, and creating a distribution without a `package.json`.

The `tessere` command is implemented with `validate`, `run`, `bundle` and `test`, and the Standard Distribution is built on it alone. `tessere run` keeps the process alive until it is stopped, even when no listener holds anything open, and runs a service on several workers, as section 4 describes. `TessereCli.test.ts` runs every command as a distribution's bin does, on a distribution of its tests' own, [test/services.yaml](test/services.yaml), and `run` on several workers with a bin of its own, in worker processes of the cluster module: each connection reaching the next worker, a crash, a worker that can't start, and a script whose listeners all run in one. `Cluster.test.ts` tests the primary with stand-ins for the workers' processes, and a worker with a stand-in for its channel. Not yet checked: how `os.availableParallelism()` counts the CPUs of a container with a CPU limit, such as `docker run --cpus 2`. Not yet done: the other commands (CLI-003, CLI-005 to CLI-007, CLI-009).
