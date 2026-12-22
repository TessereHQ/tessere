# @tessere/framework

## 0.4.0

### Minor Changes

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - While telemetry is on, every span of a run now carries every value of its session, as `tessere.session.<name>`, beside `tessere.session.id`: the spans of routes, workflows, steps, agents and connectors' calls too, not only the listener's, so a trace can be found from any of its spans. A span takes at most 16 values and 4 KiB of their text, and counts those it leaves out in `tessere.session_dropped`. Review what each `Session` holds before you upgrade: a value kept there for the logs, such as a customer's email or a copied credential, now leaves the process with every trace.

## 0.3.0

### Minor Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** `Service` is now `Tessere`, whose `start` and `run` take a `Service` of `@tessere/service`, in place of a `Project` of `@tessere/project`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
