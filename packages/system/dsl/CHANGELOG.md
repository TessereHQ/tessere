# @tessere/dsl

## 0.6.0

### Minor Changes

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - `tessere validate` checks the values of a block's `Telemetry`: it refuses a value that reads `vars`, and warns of a value that reads what a schema marks `sensitive`, which the trace records as `‹sensitive›`, and of a name that gets two different types across the script, which a trace view wouldn't find by one.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - `tessere validate` checks the `Telemetry` of listeners and routes as it does a workflow's, and refuses a value that reads a header holding credentials or a client's address, such as `request.headers.authorization`, or all of `request.headers`, or a query parameter holding credentials, such as `request.query.token`, or all of `request.query`, or an OpenAPI route's cookie, such as `request.cookies.session`, and one whose reads can't be told, such as a Mustache template with a section, which may read one.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - **Breaking:** `tessere validate` refuses a `traced` on a block that takes `Telemetry`, with a fix. A listener's or a command's list of the session's values is removed, since every span of a run now holds them all: a script that wrote `traced = ["requestId"]` deletes the line. A map of values is written `Telemetry`, a block of Tessere's, with the same values below it. `Telemetry`'s names are checked wherever it is written. A component that declares a `traced` of its own keeps it.

## 0.5.0

### Minor Changes

- [#489](https://github.com/TessereHQ/tessere/pull/489) [`cdf6d1a`](https://github.com/TessereHQ/tessere/commit/cdf6d1adc1838e254effcce53ede08fe282d17a0) Thanks [@northern](https://github.com/northern)! - **Breaking:** A schema with both `exactlyOne` and `atMostOne`, such as the Redis connector's request, now has both checked. `validate`, and so `tessere test`, refuse a step that gives more than one of `value`, `values`, `members`, `field` and `fields`, with `DSL_EXCLUSIVE`, where they accepted it before, such as under a test that mocks the Redis connector; against a real Redis such a step already failed when it ran. A test's mock of such a request, and the values a component is built from, are checked the same way.

- [#518](https://github.com/TessereHQ/tessere/pull/518) [`b4f8e7d`](https://github.com/TessereHQ/tessere/commit/b4f8e7d46aa2854f9b0492c0300b87733a43a2c7) Thanks [@northern](https://github.com/northern)! - A component's manifest can now say that an attribute is allowed only for some values of another attribute, with `x-tessere.onlyWhen`, or required for some, with `x-tessere.requiredWhen`, such as a route's `retryCount`, which only some values of `onFailure` use. `tessere validate` reports a script that breaks such a rule at the attribute, naming both attributes and the values, and the values a component is built from are checked the same way. When the other attribute is left out, its default counts; when it is an expression or a placeholder, the rule isn't checked. Hovers and `tessere export components --type` say when an attribute is allowed or required.

- [#546](https://github.com/TessereHQ/tessere/pull/546) [`bd3e6af`](https://github.com/TessereHQ/tessere/commit/bd3e6afc02eaecbc0ec502659009058a05aa8bdd) Thanks [@northern](https://github.com/northern)! - A manifest can name the keys of an object that only the runtime sets, with `x-tessere: { reservedKeys: [...] }` on the object's schema, and `tessere validate` and the editor refuse a block, or an object written as a literal, that gives one of them, with `DSL_INVALID_VALUE` at the key.

### Patch Changes

- [#488](https://github.com/TessereHQ/tessere/pull/488) [`2462fec`](https://github.com/TessereHQ/tessere/commit/2462fec8c796e03c53793b23d53ddd5dc850ed4b) Thanks [@northern](https://github.com/northern)! - An attribute that takes a text or a list, such as the `brokers` of a `KafkaConnector`, is now described as both in the editor's hover and in the attribute tables of `tessere export components --type`: `string, at least 1 characters, or a list of (string, at least 1 characters), at least 1`, rather than `a list of string, at least 1 characters, at least 1 characters, at least 1`. Those descriptions, and the tables of a connector's request and response, now give each limit beside the type it limits.

- [#508](https://github.com/TessereHQ/tessere/pull/508) [`ba8125c`](https://github.com/TessereHQ/tessere/commit/ba8125c12dd5c1eb3544edafbc5c7dbf63aeb307) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` says where a block's id is required and where it is refused, whatever its type says: `--type LogStep`, and the other steps, give `required in Workflow.Steps and BundleStep.Steps, none in ForEachStep.Step, SwitchStep.Case.Step and SwitchStep.Default.Step`, rather than only `id?`, which made the id look optional in a workflow's `Steps`.

## 0.4.0

### Minor Changes

- [#377](https://github.com/TessereHQ/tessere/pull/377) [`fd6c006`](https://github.com/TessereHQ/tessere/commit/fd6c0066a98c42d03b916144a6311fb71101d5d0) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` shows what a connector's `options` take and what its step stores, such as with `--type HttpConnector`, and the event a test gives a listener, or a command of an app, and its reply.

- [#377](https://github.com/TessereHQ/tessere/pull/377) [`fd6c006`](https://github.com/TessereHQ/tessere/commit/fd6c0066a98c42d03b916144a6311fb71101d5d0) Thanks [@northern](https://github.com/northern)! - `tessere export components --type` shows a type nested in another by its path, such as `--type HttpListener.Handler`, and says which other types have the name it is given.

### Patch Changes

- [#470](https://github.com/TessereHQ/tessere/pull/470) [`06419cc`](https://github.com/TessereHQ/tessere/commit/06419cc030e78a96ff42a2c3d2bbf0b0467657bf) Thanks [@northern](https://github.com/northern)! - The errors of `readExport` for what isn't a distribution's export name the command that prints one, `tessere export components --json`.

- [#348](https://github.com/TessereHQ/tessere/pull/348) [`80e6dcd`](https://github.com/TessereHQ/tessere/commit/80e6dcd48ad26d96ff052d70704ced2ac5d07302) Thanks [@northern](https://github.com/northern)! - A script whose root block isn't the distribution's root type, such as a `Service` given to `tessere-cli`, now reports only that, and not every error that follows from it.

## 0.3.2

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.3.1

### Patch Changes

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - A hover's table keeps a description's `\|` in its cell, where it split the cell in two.

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - The language service finds the id at a position, and completes a value, at once on a very long line, which could take seconds before.

## 0.3.0

### Minor Changes

- [#313](https://github.com/TessereHQ/tessere/pull/313) [`fd8dba9`](https://github.com/TessereHQ/tessere/commit/fd8dba9cc6737dd4410fbbc455c8721b53107f16) Thanks [@northern](https://github.com/northern)! - `readExport` reads the helpers that an engine's expressions find on `util`, as `util` on each engine of the export, and a workflow's expression that can reach a helper that varies is refused with a message that no longer assumes it is `util.uuid()`.

### Patch Changes

- [#308](https://github.com/TessereHQ/tessere/pull/308) [`f991fc3`](https://github.com/TessereHQ/tessere/commit/f991fc3fa7da3520498143f6885cc143648cc7eb) Thanks [@northern](https://github.com/northern)! - The package's homepage and repository links lead to its new folder in the repository, `packages/system`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
