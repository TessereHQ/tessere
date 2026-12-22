# @tessere/telemetry-otel

## 0.3.0

### Minor Changes

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - An operator can capture the values that workflows and steps handle on their spans, to troubleshoot an incident: `TESSERE_TELEMETRY_CAPTURE` names the kinds, `params`, `results` and `outputs`, or `all`, and `TESSERE_TELEMETRY_CAPTURE_WHEN` when, `failed`, on spans that failed, by default, or `always`. Nothing is captured unless a kind is named. Values are recorded with the script's secrets masked, cut to valid JSON, and at most 32 attributes and 32 KiB a span, with `tessere.capture.dropped` counting what was left out. A kind the engine doesn't capture stops the service from starting, the record of the start names what spans capture, and the engine warns when the settings are set while telemetry is off. The values of a block's `Telemetry` are recorded as `tessere.telemetry.<name>`. A service in TypeScript gives the settings as `capture` and `captureWhen` among the engine's options.

- [#581](https://github.com/TessereHQ/tessere/pull/581) [`a57360f`](https://github.com/TessereHQ/tessere/commit/a57360f869913701e7e82608f25dbd9301acd084) Thanks [@northern](https://github.com/northern)! - An operator can capture what connectors send and get back, with the kind `calls` of `TESSERE_TELEMETRY_CAPTURE`, which `all` now includes. `TESSERE_TELEMETRY_CAPTURE_HEADERS` names the headers it captures, comma-separated, in any case, one list for both directions; none by default. Headers that hold credentials or a client's address, such as `authorization`, `cookie` and `x-forwarded-for`, are never captured, even when named, and the engine warns of those it leaves out. The record of the start names the headers, and a service in TypeScript gives them as `captureHeaders` among the engine's options. A header's values and the causes of an error are recorded as lists of strings, with the script's secrets masked.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - An operator can capture what listeners receive and answer, with the kind `requests` of `TESSERE_TELEMETRY_CAPTURE`, which `all` now includes, and `TESSERE_TELEMETRY_CAPTURE_HEADERS` names the headers it captures too. Under `failed`, a span that its protocol refused, such as a request answered with a 4xx, captures as one that failed does, while its status stays unset.

- [#583](https://github.com/TessereHQ/tessere/pull/583) [`2cfc48b`](https://github.com/TessereHQ/tessere/commit/2cfc48befdcf227f6345759ad1b1777264e9dfb0) Thanks [@northern](https://github.com/northern)! - An operator can capture a model's messages and the arguments and results of tool calls, with the kind `prompts` of `TESSERE_TELEMETRY_CAPTURE`, which is experimental, as OpenTelemetry's conventions for generative AI are, and which `all` now includes. A service warns when it starts if `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` or `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` is set, which Tessere ignores: only `TESSERE_TELEMETRY_CAPTURE` decides what its spans hold.

- [#584](https://github.com/TessereHQ/tessere/pull/584) [`2a6f1da`](https://github.com/TessereHQ/tessere/commit/2a6f1dae0780e096f5dd0a7402d86bc342bcc9a8) Thanks [@northern](https://github.com/northern)! - An operator can capture why a branch was taken, with the kind `conditions` of `TESSERE_TELEMETRY_CAPTURE`, which `all` now includes: what a block's condition read, and the value a switch switched on, masked as the block's `Telemetry` values are.

- [#589](https://github.com/TessereHQ/tessere/pull/589) [`2b2dffe`](https://github.com/TessereHQ/tessere/commit/2b2dffebb1da27ad6958cc029d7a0b341caf131c) Thanks [@northern](https://github.com/northern)! - While telemetry is on, every span of a run now carries every value of its session, as `tessere.session.<name>`, beside `tessere.session.id`: the spans of routes, workflows, steps, agents and connectors' calls too, not only the listener's, so a trace can be found from any of its spans. A span takes at most 16 values and 4 KiB of their text, and counts those it leaves out in `tessere.session_dropped`. Review what each `Session` holds before you upgrade: a value kept there for the logs, such as a customer's email or a copied credential, now leaves the process with every trace.

- [#590](https://github.com/TessereHQ/tessere/pull/590) [`4155446`](https://github.com/TessereHQ/tessere/commit/4155446d12e74e13b87e224c5d7da4b0e9896e0a) Thanks [@northern](https://github.com/northern)! - Exported log records now carry every value of their session, as `tessere.session.<name>`, beside `tessere.session.id`, as the spans of the run do, so a backend finds a request's records and its trace by the same attribute without a layout. A record takes at most 16 values and 4 KiB of their text, with the script's secrets masked, and counts those it leaves out in `tessere.session_dropped`. A layout's field named `tessere.session.<name>` or `tessere.session_dropped` is now left out of the exported record. Review what each `Session` holds before you upgrade: a value kept there for the console, such as a customer's email or a copied credential, now leaves the process with every exported record.

### Patch Changes

- [#567](https://github.com/TessereHQ/tessere/pull/567) [`d64128e`](https://github.com/TessereHQ/tessere/commit/d64128e06abf6ce4458bd96658fcb7c40da53534) Thanks [@northern](https://github.com/northern)! - Spans are timed to a fraction of a millisecond and in order within a trace, so that a child never starts before its parent and siblings keep their order, and each trace is anchored to the wall clock when it starts, so that its spans line up with log records and with other services' spans, however long the service has run.

- [#579](https://github.com/TessereHQ/tessere/pull/579) [`952c637`](https://github.com/TessereHQ/tessere/commit/952c63706a2cc16140d857f9c8d67df2ae4bc5a7) Thanks [@northern](https://github.com/northern)! - A trace no longer holds the script's secrets: the value of each is recorded as `‹secret›` wherever it appears in a span's attributes, its `error.type` and its status message, such as another system's error that quotes one, or a URL that holds one. A value derived from a secret, such as a header of Basic authentication, or one escaped inside JSON, isn't caught.

## 0.2.1

### Patch Changes

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@opentelemetry/context-async-hooks` to `^3.2.0`, `@opentelemetry/core` to `^3.2.0`, `@opentelemetry/exporter-logs-otlp-http` to `^0.303.0`, `@opentelemetry/exporter-logs-otlp-proto` to `^0.303.0`, `@opentelemetry/exporter-metrics-otlp-http` to `^0.303.0`, `@opentelemetry/exporter-metrics-otlp-proto` to `^0.303.0`, `@opentelemetry/exporter-trace-otlp-http` to `^0.303.0`, `@opentelemetry/exporter-trace-otlp-proto` to `^0.303.0`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
