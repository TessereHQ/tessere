# tessere

## 0.7.0

### Minor Changes

- Released with the Standard Distribution 0.7.0, whose export it bundles, and with:
  - `@tessere/dsl` 0.3.3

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
