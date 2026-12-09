# @tessere/distro

## 0.3.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.

## 0.2.0

### Minor Changes

- [#299](https://github.com/TessereHQ/tessere/pull/299) [`188e444`](https://github.com/TessereHQ/tessere/commit/188e44435afe2d8c761cc1d8dd319ff49774511a) Thanks [@northern](https://github.com/northern)! - `tessere-distro init` and `update` widen the range `npm install` saves for a Tessere package within major 0, such as `^0.3.1`, which admits 0.3.x only, to `>=0.3.1 <1.0.0`, so that a distribution gets every later release of the major; `check` fails on such a range.
