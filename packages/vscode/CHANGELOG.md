# tessere

## 0.10.1

### Patch Changes

- Released with the Standard Distribution 0.10.1, whose export it bundles, and with:
  - `@tessere/manifest` 0.5.1

## 0.10.0

### Minor Changes

- Released with the Standard Distribution 0.10.0, whose export it bundles, and with:
  - `@tessere/expression-javascript` 0.4.2

## 0.9.0

### Minor Changes

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - Scripts write `Telemetry`, with its values below it, on a workflow, a step, an agent, a listener, a route or a command: completion offers it and hover describes it. A listener's or a command's `traced = [...]` list of the session's values is refused, with a quick fix that removes it, and so is a `traced` map, with one that renames it to `Telemetry`.

- Released with the Standard Distribution 0.9.0, whose export it bundles, and with:
  - `@tessere/core` 0.7.0
  - `@tessere/dsl` 0.6.0
  - `@tessere/manifest` 0.5.0
  - `@tessere/schema` 0.4.0

## 0.8.0

### Minor Changes

- Released with the Standard Distribution 0.8.0, whose export it bundles, and with:
  - `@tessere/core` 0.6.0
  - `@tessere/dsl` 0.5.0
  - `@tessere/expression-javascript` 0.4.1
  - `@tessere/expression-mustache` 0.4.1
  - `@tessere/manifest` 0.4.0
  - `@tessere/schema` 0.3.0

## 0.7.0

### Minor Changes

- [#363](https://github.com/TessereHQ/tessere/pull/363) [`9f4ab28`](https://github.com/TessereHQ/tessere/commit/9f4ab283963408e20cf348bcb6d8b868e2a67559) Thanks [@northern](https://github.com/northern)! - **Breaking:** The step `CollectionStep` is now `ForEachStep`: write `ForEachStep(users)` where a script wrote `CollectionStep(users)`. Its settings, and what it does, are the same. Its events, spans and debug frames give its type as `ForEachStep`.

- [#385](https://github.com/TessereHQ/tessere/pull/385) [`a6593bd`](https://github.com/TessereHQ/tessere/commit/a6593bd1a5f2e6659481caddf44997cece7a9c79) Thanks [@northern](https://github.com/northern)! - The extension finds a distribution that a project installs with npm whatever the name of its command, such as `@tessere/tessere-cli`, whose command is `tessere-cli`, or an organization's own: it checks the project's scripts against it, and runs and debugs them with it.

- [#470](https://github.com/TessereHQ/tessere/pull/470) [`06419cc`](https://github.com/TessereHQ/tessere/commit/06419cc030e78a96ff42a2c3d2bbf0b0467657bf) Thanks [@northern](https://github.com/northern)! - **Breaking:** The extension reads a distribution with `tessere export components --json`, in place of `tessere components --json`, so it needs a distribution whose `@tessere/distro` has `tessere export`. For an older one, it says that the distribution needs a newer `@tessere/distro`.

- Released with the Standard Distribution 0.7.0, whose export it bundles, and with:
  - `@tessere/dsl` 0.4.0
  - `@tessere/expression-coffeescript` 0.4.0
  - `@tessere/expression-javascript` 0.4.0
  - `@tessere/expression-mustache` 0.4.0
  - `@tessere/manifest` 0.3.0

### Patch Changes

- [#385](https://github.com/TessereHQ/tessere/pull/385) [`a6593bd`](https://github.com/TessereHQ/tessere/commit/a6593bd1a5f2e6659481caddf44997cece7a9c79) Thanks [@northern](https://github.com/northern)! - Debugging a command-line app on a Docker image whose container has a network of its own, as on macOS, works when the launch configuration's `args` give the app its command line after `--`.

## 0.6.0

### Minor Changes

- Released with the Standard Distribution 0.6.0, whose export it bundles, and with:
  - `@tessere/core` 0.5.0

## 0.5.0

### Minor Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - **Breaking:** A script's root block is now `Service`, in place of `Project`, and its `title` is now `name`: write `Service` and `name = "Shop"` where a script wrote `Project` and `title = "Shop"`.

- Released with the Standard Distribution 0.5.0, whose export it bundles, and with:
  - `@tessere/core` 0.4.0
  - `@tessere/dsl` 0.3.2

## 0.4.1

### Patch Changes

- Released with the Standard Distribution 0.4.1, whose export it bundles, and with:
  - `@tessere/dsl` 0.3.1

## 0.4.0

### Minor Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - The extension checks what an expression calls on `util` against the helpers the distribution mounts on each engine, and reports one it doesn't have, with those it has. With a distribution of an earlier release, it checks the helpers that were built in then.

- Released with the Standard Distribution 0.4.0, whose export it bundles, and with:
  - `@tessere/core` 0.3.0
  - `@tessere/dsl` 0.3.0
  - `@tessere/expression-coffeescript` 0.3.0
  - `@tessere/expression-javascript` 0.3.0
  - `@tessere/expression-mustache` 0.3.0
  - `@tessere/manifest` 0.2.1
  - `@tessere/schema` 0.2.1

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - A diagnostic's code links to its explanation in the DSL's specification at its new place in the repository.

## 0.3.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

- Released with the Standard Distribution 0.3.0, whose export it bundles, and with:
  - `@tessere/core` 0.2.0
  - `@tessere/dsl` 0.2.0
  - `@tessere/expression-coffeescript` 0.2.0
  - `@tessere/expression-javascript` 0.2.0
  - `@tessere/expression-mustache` 0.2.0
  - `@tessere/manifest` 0.2.0
  - `@tessere/schema` 0.2.0

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The extension includes the licences of the third-party packages it bundles, in `out/ThirdPartyNotices.txt`.

## 0.2.0

### Minor Changes

- Released with the Standard Distribution 0.2.0, whose export it bundles.
