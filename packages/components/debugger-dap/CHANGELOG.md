# @tessere/debugger-dap

## 0.2.3

### Patch Changes

- [#579](https://github.com/TessereHQ/tessere/pull/579) [`952c637`](https://github.com/TessereHQ/tessere/commit/952c63706a2cc16140d857f9c8d67df2ae4bc5a7) Thanks [@northern](https://github.com/northern)! - The debug session masks the script's secrets with Core's `Secrets`, as the telemetry engine does. What it shows doesn't change.

## 0.2.2

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.1

### Patch Changes

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - The debugger translates paths at once with a `pathMappings` entry that holds a long run of separators.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
