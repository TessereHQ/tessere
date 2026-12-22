# @tessere/runtime

## 0.8.0

### Minor Changes

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - A service warns at start when its distribution's telemetry provider can't record the values of events while telemetry is on, and `TESSERE_TELEMETRY_CAPTURE` is set or a block of the script has `Telemetry`, since its spans then hold none of them.

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - A component can tell what the values it is given read: a resolver of the script carries `reads` and `readsComplete`, from its expressions' engines, nothing for a literal and what its expressions read for a template, so that a value recorded on a span can be masked when it may hold one that a schema marks `sensitive`. The expressions are checked the first time a component asks, once, so the build takes no longer.

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - `tessere test` runs each test with telemetry on, through a recording that exports nothing, so that the `Telemetry` values of what it runs are evaluated, and a test fails when one of them fails, pointing at its expression.

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - While telemetry is on, every span of a run now carries every value of its session, as `tessere.session.<name>`, beside `tessere.session.id`: the spans of routes, workflows, steps, agents and connectors' calls too, not only the listener's, so a trace can be found from any of its spans. A span takes at most 16 values and 4 KiB of their text, and counts those it leaves out in `tessere.session_dropped`. Review what each `Session` holds before you upgrade: a value kept there for the logs, such as a customer's email or a copied credential, now leaves the process with every trace.

### Patch Changes

- [#579](https://github.com/TessereHQ/tessere/pull/579) [`952c637`](https://github.com/TessereHQ/tessere/commit/952c63706a2cc16140d857f9c8d67df2ae4bc5a7) Thanks [@northern](https://github.com/northern)! - The telemetry provider of a service or an app is given the script's secrets as the build reads them, so that it can mask them in what it records on a span.

## 0.7.0

### Minor Changes

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - **Breaking:** A distribution's `services.yaml` can no longer mount a `util` helper named `std`, which is Tessere's own: the service definition doesn't load, and `tessere distro check` refuses it. Give such a helper another name. Every expression engine that takes helpers now has `util`, also one the distribution mounts nothing on, so an expression there can no longer declare a variable named `util` of its own.

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - Expressions find Tessere's own helpers on `util.std`, in every distribution and every engine, also one that the distribution mounts no helpers on: `util.std.url.encode(text)` and `util.std.url.decode(text)` percent-encode a value for a URL and decode it, as `encodeURIComponent` and `decodeURIComponent` do, `util.std.url.query(object)` gives an encoded query string, without `undefined` and `null` values and with a key for each item of a list, and `util.std.base64.encode(text)` and `util.std.base64.decode(text)` give the Base64 of text and the text again. Malformed text fails the expression with a clear error. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

### Patch Changes

- [#501](https://github.com/TessereHQ/tessere/pull/501) [`231ff48`](https://github.com/TessereHQ/tessere/commit/231ff485fc7940aad11636f54f5d9a2a961e6a8a) Thanks [@northern](https://github.com/northern)! - In `tessere test`, a GraphQL query whose fields run the same workflow at once, such as a field of each item of a list, or workflows that share a definition, is answered as the service answers it, instead of failing with `Internal error` because the workflow "depends on itself". Its chapter of the agent skill no longer says to mock the workflow.

- [#523](https://github.com/TessereHQ/tessere/pull/523) [`d3a72e7`](https://github.com/TessereHQ/tessere/commit/d3a72e729cab3d976e85071c8fb48d75511bd165) Thanks [@northern](https://github.com/northern)! - An app answers `--help`, `--version` and an empty line even when a variable that its `Config` needs isn't set. A line that runs a command still fails, naming the variable.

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
