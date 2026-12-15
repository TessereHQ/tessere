# @tessere/expression-coffeescript

## 0.4.0

### Minor Changes

- [#410](https://github.com/TessereHQ/tessere/pull/410) [`6231e30`](https://github.com/TessereHQ/tessere/commit/6231e30a9037a4bb8619c65aa38625a851cd8831) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes schedules and their tests that run when they should, in the time zone they should, and templates in Mustache and expressions in CoffeeScript that give what they should.

## 0.3.0

### Minor Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - **Breaking:** the CoffeeScript engine runs on the distribution's JavaScript engine, which it is given as its argument, `args: ['@JavaScriptExpressions']` in `services.yaml`, and shares its helpers on `util`. `tessere-distro update` writes the argument when it adds the engine; a distribution that wires CoffeeScript itself adds it. It can still be the default engine.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
