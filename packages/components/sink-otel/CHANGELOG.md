# @tessere/sink-otel

## 0.4.0

### Minor Changes

- [#590](https://github.com/TessereHQ/tessere/pull/590) [`4155446`](https://github.com/TessereHQ/tessere/commit/4155446d12e74e13b87e224c5d7da4b0e9896e0a) Thanks [@northern](https://github.com/northern)! - Exported log records now carry every value of their session, as `tessere.session.<name>`, beside `tessere.session.id`, as the spans of the run do, so a backend finds a request's records and its trace by the same attribute without a layout. A record takes at most 16 values and 4 KiB of their text, with the script's secrets masked, and counts those it leaves out in `tessere.session_dropped`. A layout's field named `tessere.session.<name>` or `tessere.session_dropped` is now left out of the exported record. Review what each `Session` holds before you upgrade: a value kept there for the console, such as a customer's email or a copied credential, now leaves the process with every exported record.

## 0.3.0

### Minor Changes

- [#543](https://github.com/TessereHQ/tessere/pull/543) [`fbd428f`](https://github.com/TessereHQ/tessere/commit/fbd428ff19753d39063a8454b29240583b9317b4) Thanks [@northern](https://github.com/northern)! - **Breaking:** An `OpenTelemetrySink` now exports what a log's `layout` gives for each record as attributes of the record, beside its own `tessere.*` attributes, so that a script chooses what of a request, such as its correlation id, reaches an OTLP backend. A layout field written as `"tessere.session.correlationId" = {{ session?.correlationId }}` gives the log records the name that a listener's `traced` gives its spans. A script whose app log, or a distribution whose system log, already has a layout and an `OpenTelemetrySink` now exports that layout's fields too. Without a layout, a record still carries only its session's id.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
