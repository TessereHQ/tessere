# @tessere/runtime

## 0.6.0

### Minor Changes

- [#346](https://github.com/TessereHQ/tessere/pull/346) [`b8a62d9`](https://github.com/TessereHQ/tessere/commit/b8a62d9f072e689a315c0ddc9d035548b536c2ce) Thanks [@northern](https://github.com/northern)! - Tests can run an app's commands: `Command(@id)` with its `args`, the command line after the command's name, runs the command as its app runs that line, and `Expect`'s `reply` checks its `exitCode`, and what it wrote to `stdout` and `stderr`, without color.

## 0.5.0

### Minor Changes

- [#343](https://github.com/TessereHQ/tessere/pull/343) [`119ec12`](https://github.com/TessereHQ/tessere/commit/119ec12894b3a990585951b9a47f9052dfecd2bc) Thanks [@northern](https://github.com/northern)! - `Runtime.invoke` runs a script whose root is a command-line app once, for one command line, and gives its exit code, and `Runtime.rootType` says whether a distribution's scripts are services or apps. A distribution's `command` is named after its package's bin, and a service definition's `%env(NAME, "default")%` gives a default for a variable that isn't set.

## 0.4.0

### Minor Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** The system log's records of the service starting and stopping name it as `service`, in place of `project`.

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** `Runtime.start` gives the `service` it started, in place of `project`.

## 0.3.0

### Minor Changes

- [#310](https://github.com/TessereHQ/tessere/pull/310) [`8278e2a`](https://github.com/TessereHQ/tessere/commit/8278e2a0de791e3224f0cb7dcd022ba6376a6b04) Thanks [@northern](https://github.com/northern)! - A `Distribution` has a `title`, the name its `services.yaml` gives it to show people, which `readDistribution` reads. Loading a service definition whose `name` isn't text fails, and says why.

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - A distribution mounts the helpers its expressions find on `util` in its `services.yaml`, under `util` on an expression engine's service: each the export of a module of Node.js, of a package or of a file of its own, as `slugify: './lib/util.js#slugify'`, with `varies: true` for one whose value differs between runs. `tessere components --json` describes each engine's helpers, without their code. Loading a definition fails, and says why, for a helper that isn't there, an async one, or `util` on a service that takes none.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
