# @tessere/manifest

## 0.5.1

### Patch Changes

- [#616](https://github.com/TessereHQ/tessere/pull/616) [`9fa741e`](https://github.com/TessereHQ/tessere/commit/9fa741ea959a571290156e8e5824b4753d25a331) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `ajv` to `^8.21.0`.

## 0.5.0

### Minor Changes

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - A component's manifest can mark a type with `span`, beside `kind`, so that its blocks take `Telemetry`, the values a script writes for the block's span, which the DSL checks.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A type's `span` can name the paths of its blocks' scope that hold an event's headers and its query, with `span: { headers: [request.headers], query: [request.query] }`, and those whose every value holds credentials, such as parsed cookies, with `credentials: [request.cookies]`, so that the DSL refuses a `Telemetry` value that reads one holding credentials.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - `Telemetry` is Tessere's: a type's `span` is `true`, or the options of what its blocks' `Telemetry` values read, `scope`, `schemas`, `headers`, `query` and `credentials`, with a `description`, and `readManifest` gives each type marked `span` its `Telemetry`, as `completeManifest` does for a tool that reads a `manifest.yaml` itself. A manifest that declares `Telemetry` itself, a type named `Telemetry`, or `x-tessere.telemetry` is refused with an error that names the package and the type.

## 0.4.0

### Minor Changes

- [#489](https://github.com/TessereHQ/tessere/pull/489) [`cdf6d1a`](https://github.com/TessereHQ/tessere/commit/cdf6d1adc1838e254effcce53ede08fe282d17a0) Thanks [@northern](https://github.com/northern)! - **Breaking:** A schema with both `exactlyOne` and `atMostOne`, such as the Redis connector's request, now has both checked. `validate`, and so `tessere test`, refuse a step that gives more than one of `value`, `values`, `members`, `field` and `fields`, with `DSL_EXCLUSIVE`, where they accepted it before, such as under a test that mocks the Redis connector; against a real Redis such a step already failed when it ran. A test's mock of such a request, and the values a component is built from, are checked the same way.

- [#518](https://github.com/TessereHQ/tessere/pull/518) [`b4f8e7d`](https://github.com/TessereHQ/tessere/commit/b4f8e7d46aa2854f9b0492c0300b87733a43a2c7) Thanks [@northern](https://github.com/northern)! - A component's manifest can now say that an attribute is allowed only for some values of another attribute, with `x-tessere.onlyWhen`, or required for some, with `x-tessere.requiredWhen`, such as a route's `retryCount`, which only some values of `onFailure` use. `tessere validate` reports a script that breaks such a rule at the attribute, naming both attributes and the values, and the values a component is built from are checked the same way. When the other attribute is left out, its default counts; when it is an expression or a placeholder, the rule isn't checked. Hovers and `tessere export components --type` say when an attribute is allowed or required.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - A manifest can name the keys of an object that only the runtime sets, with `x-tessere: { reservedKeys: [...] }` on the object's schema, and `tessere validate` and the editor refuse a block, or an object written as a literal, that gives one of them, with `DSL_INVALID_VALUE` at the key.

## 0.3.0

### Minor Changes

- [#379](https://github.com/TessereHQ/tessere/pull/379) [`7bca3b4`](https://github.com/TessereHQ/tessere/commit/7bca3b454c802921fc6c69f49e51328802d5d704) Thanks [@northern](https://github.com/northern)! - A package can have a chapter for coding agents, a Markdown file that its `package.json` names as `"tessere": { "skill": "skill/chapter.markdown" }`, which `tessere export skills` puts in a distribution's skill. `readChapter` reads it.

## 0.2.1

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - The package's homepage and repository links lead to its new folder in the repository, `packages/system`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
