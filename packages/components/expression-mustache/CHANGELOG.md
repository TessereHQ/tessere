# @tessere/expression-mustache

## 0.4.1

### Patch Changes

- [#542](https://github.com/TessereHQ/tessere/pull/542) [`9759f84`](https://github.com/TessereHQ/tessere/commit/9759f844606ec92e6d7bec7f41b803674307a38e) Thanks [@northern](https://github.com/northern)! - Expressions find Tessere's own helpers on `util.std`, in every distribution and every engine, also one that the distribution mounts no helpers on: `util.std.url.encode(text)` and `util.std.url.decode(text)` percent-encode a value for a URL and decode it, as `encodeURIComponent` and `decodeURIComponent` do, `util.std.url.query(object)` gives an encoded query string, without `undefined` and `null` values and with a key for each item of a list, and `util.std.base64.encode(text)` and `util.std.base64.decode(text)` give the Base64 of text and the text again. Malformed text fails the expression with a clear error. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.

## 0.4.0

### Minor Changes

- [#410](https://github.com/TessereHQ/tessere/pull/410) [`6231e30`](https://github.com/TessereHQ/tessere/commit/6231e30a9037a4bb8619c65aa38625a851cd8831) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes schedules and their tests that run when they should, in the time zone they should, and templates in Mustache and expressions in CoffeeScript that give what they should.

## 0.3.0

### Minor Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - A distribution can mount helpers on the Mustache engine, which templates find on `util` and call as Mustache's lambdas, as `{{#util.upper}}Order {{params.id}}{{/util.upper}}`. A top-level tag that reads a helper that isn't mounted is an error, which lists those that are.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
