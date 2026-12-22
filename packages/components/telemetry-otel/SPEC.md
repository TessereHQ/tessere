# @tessere/telemetry-otel specification

This document specifies the OpenTelemetry engine: the telemetry provider a distribution names under `telemetry` (CORE-047), which records the spans and metrics of a service's components on the OpenTelemetry SDK and exports them. It is part of the Tessere specification: read [Appendix B of the top-level SPEC.md](../../../SPEC.md#appendix-b-opentelemetry) first. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> The engine follows [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md), whose section 6 designs it. The requirements of the top-level SPEC that this document cites, such as CORE-047 and FW-017, are the proposal's, and are added to the SPEC when it is accepted.

## 1. Manifest

The package provides no types to scripts. Its [manifest](manifest.yaml) declares one service, `Telemetry`, the engine, with `telemetry: true` (CORE-044), which `tessere distro update` wires into a distribution that depends on the package and names under `telemetry`:

```yaml
# The service definition of a distribution, as tessere distro update writes it
services:
  Telemetry:
    class: '@tessere/telemetry-otel#OpenTelemetry'
    args:
      - '%env(TESSERE_TELEMETRY)%'
      - capture: '%env(TESSERE_TELEMETRY_CAPTURE)%'
        captureWhen: '%env(TESSERE_TELEMETRY_CAPTURE_WHEN)%'
        captureHeaders: '%env(TESSERE_TELEMETRY_CAPTURE_HEADERS)%'

telemetry: '@Telemetry'
```

`OpenTelemetry` implements Core's `ITelemetryProvider` (CORE-046). The runtime gives each component instance its handle, from `forComponent`, as `$telemetry`, starts the engine when it starts a service, and flushes it last when the service stops (FW-017).

## 2. The switch

Telemetry is off unless the operator turns it on, because it sends data to a collector that someone has to run (OBS-005).

- **TOTEL-001** (MUST) The engine's first argument MUST be its switch, which a service definition reads from an environment variable without a manifest checking it (CORE-024): `true` or `false`, in any case and with whitespace around it ignored, or a boolean, as YAML writes one. Unset or empty, it MUST be off. Any other value MUST fail `start` with an error that gives the value and names `TESSERE_TELEMETRY`, and MUST NOT fail the construction, so that commands that start no service, such as `tessere validate`, run whatever the switch is.
- **TOTEL-002** (MUST) `OTEL_SDK_DISABLED`, when it is `true`, in any case, MUST keep the engine off whatever the switch says, as OpenTelemetry asks of an SDK, and `start` MUST write one `info` record saying so.
- **TOTEL-003** (MUST) While the switch is off, `forComponent` MUST give `NOOP_TELEMETRY`, `start` MUST write one `debug` record, `Telemetry is off`, and the engine MUST NOT import the SDK's packages (OBS-006). They are imported by one module, `Sdk.ts`, which `start` loads only when telemetry is on.

### 2.1 What spans capture

Beside the switch, the operator names what spans capture (OBS-014): the kinds of values, off by default, when, and the headers. The engine's second argument, `OpenTelemetryOptions`, takes them, as `capture`, `captureWhen` and `captureHeaders`, which a distribution's service definition reads from `TESSERE_TELEMETRY_CAPTURE`, `TESSERE_TELEMETRY_CAPTURE_WHEN` and `TESSERE_TELEMETRY_CAPTURE_HEADERS`, and a service in TypeScript gives itself.

- **TOTEL-022** (MUST) `capture` MUST be the kinds of values spans capture, separated by commas, or a list of them, in any case, with whitespace around each ignored: `params`, `results`, `outputs`, `calls`, `requests` and `prompts`, the kinds whose components capture them, and `all` for all of those. `prompts`, a model's messages and the arguments and results of tool calls, is experimental, as OpenTelemetry's conventions for generative AI, whose attributes it gives, are (OBS-008): their names and shapes may change with them. Unset or empty, spans MUST capture nothing. `captureWhen` MUST be `failed`, on spans that failed or that their protocol refused (TOTEL-024), or `always`, on every span, in any case; unset or empty, `failed`. Any other kind, a kind of Core's `CaptureKind` that no component captures yet included, such as `conditions`, and any other `captureWhen`, MUST fail `start`, whether telemetry is on or not, with an error that gives the value, says what it may be, and names the variable, as TOTEL-001 does for the switch, so that a typo doesn't silently capture nothing; and MUST NOT fail the construction. A kind is added once a component captures it, and `all` grows with it.
- **TOTEL-023** (MUST) While telemetry is off, by its switch or by `OTEL_SDK_DISABLED`, and `capture`, `captureWhen` or `captureHeaders` is set, `start` MUST write a `warn` record saying that they capture nothing.
- **TOTEL-027** (MUST) When `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` or `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` is set, not empty, `start` MUST write one `warn` record that names those that are set, and says that Tessere's spans ignore them and capture a model's messages and the arguments and results of tool calls only when `capture` names `prompts`, whether telemetry is on or not, since OpenTelemetry's instrumentations for generative AI read them, and an operator who sets one would otherwise expect the content captured, or not, by it. Only `capture` decides what a Tessere span holds.
- **TOTEL-026** (MUST) `captureHeaders` MUST be the names of the headers that `calls` and `requests` capture, of a call or a request and of its response, separated by commas, or a list of them, in any case, with whitespace around each ignored, and kept in lower case, once each: one list for both directions (OBS-014). Unset or empty, no header is captured. A header of OBS-012, such as `authorization`, `cookie` or `x-forwarded-for`, MUST be left out, in any case, even when the list names it, and `start`, with telemetry on, MUST write a `warn` record that names those it left out. A value that is neither text nor a list MUST fail `start`, whether telemetry is on or not, with an error that gives the value and names `TESSERE_TELEMETRY_CAPTURE_HEADERS`, and MUST NOT fail the construction. A handle's `capturedHeaders()` MUST give the list while the engine records, and none otherwise; components read it through Core's `headerAttributes` (CORE-055), which leaves out the headers of OBS-012 too.

## 3. Starting and stopping

- **TOTEL-004** (MUST) The engine MUST record nothing until it is started. A handle given before, when the service is built, MUST record once it has started: `enabled` MUST tell whether it records at the moment it is read, and an instrument MUST take its OpenTelemetry instrument from the meter the first time it records after the start, since the metrics API has no proxy and an instrument taken before would record nothing, ever.
- **TOTEL-005** (MUST) `start` MUST take effect once. With telemetry on, it MUST read OpenTelemetry's variables (section 4), write each value it can't use to the system log as a warning, set up the SDK, and then write one `info` record, `Telemetry is on`, with the service's name and instance id, where each signal goes (an endpoint without its user, password or query, which may hold a secret, and its protocol, `console`, or `none`), the sampler, the propagators, and what spans capture, `capture`, the kinds or `none`, `captureWhen` (TOTEL-022), and `captureHeaders`, the headers or `none` (TOTEL-026), so that the service's log says what its traces hold.
- **TOTEL-006** (MUST) `flush` MUST export what the SDK holds and shut it down, and the engine MUST record nothing after it. A second `flush` MUST do nothing. A service that stops while the engine is starting MUST NOT be left with an SDK running.

## 4. Configuration

The engine is configured as OpenTelemetry is, through its environment variables (OBS-005), read from the process's environment. Version 3 of the SDK reads only some of them itself: the OTLP exporters read their endpoints, headers, timeouts, compression and certificates, and the resource detector reads `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES`. The engine reads the rest.

- **TOTEL-007** (MUST) The engine MUST honor these variables:

| Variable                                                                                                                                              | What it sets                                                                                                                    | By default                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`                                                                                                       | The service's name, and more attributes of its resource (section 5)                                                             | The `name` of the script's root block           |
| `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`                                                                                 | `otlp`, `console` or `none`, or a list of the first two, for each signal                                                        | `otlp`                                          |
| `OTEL_EXPORTER_OTLP_PROTOCOL`, and for one signal `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL`, `…_METRICS_…` and `…_LOGS_…`                                  | `http/protobuf` or `http/json`                                                                                                  | `http/protobuf`                                 |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, and for one signal `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `…_METRICS_…` and `…_LOGS_…`                                  | Where OTLP is sent: an endpoint of all signals, with `/v1/traces` and so on, or one's own URL                                   | `http://localhost:4318`                         |
| `OTEL_EXPORTER_OTLP_HEADERS`, `…_TIMEOUT`, `…_COMPRESSION`, `…_CERTIFICATE`, `…_CLIENT_CERTIFICATE`, `…_CLIENT_KEY`, and per signal                   | What the OTLP exporters read themselves                                                                                         | The exporters'                                  |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG`                                                                                                      | `always_on`, `always_off`, `traceidratio`, or one of those `parentbased_`, with its ratio                                       | `parentbased_always_on`, with a ratio of 1      |
| `OTEL_PROPAGATORS`                                                                                                                                    | `tracecontext`, `baggage`, or `none`                                                                                            | `tracecontext`, without `baggage` (section 6.3) |
| `OTEL_METRIC_EXPORT_INTERVAL`, `OTEL_METRIC_EXPORT_TIMEOUT`                                                                                           | Milliseconds between exports of metrics, and how long one may take, within the interval                                         | `60000` and `30000`                             |
| `OTEL_BSP_SCHEDULE_DELAY`, `…_EXPORT_TIMEOUT`, `…_MAX_QUEUE_SIZE`, `…_MAX_EXPORT_BATCH_SIZE`, and `OTEL_BLRP_*` for log records                       | How spans are batched, and log records: those of libraries that log through OpenTelemetry, and those of `sink-otel` (TOTEL-020) | The SDK's                                       |
| `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT`, `OTEL_ATTRIBUTE_COUNT_LIMIT`, `OTEL_SPAN_*` and `OTEL_LOGRECORD_*` of the same, and `OTEL_SPAN_LINK_COUNT_LIMIT` | What a span or a record keeps, a signal's own limit before that of all signals                                                  | The SDK's                                       |
| `OTEL_SDK_DISABLED`                                                                                                                                   | Off, whatever the switch says (TOTEL-002)                                                                                       | `false`                                         |

- **TOTEL-008** (MUST) The engine MUST read the variables as OpenTelemetry specifies them: an empty value is unset, names and values are read in any case, and a value it can't use, such as a sampler or an exporter it doesn't have, `grpc`, or a number that isn't a whole number, MUST be written to the system log as a warning and replaced by the default.

gRPC is left out, so that its client, `@grpc/grpc-js`, isn't in every image. `OTEL_SEMCONV_STABILITY_OPT_IN` is for the components whose telemetry follows a convention still in development, and none of them has a second version of its telemetry yet.

## 5. The resource

- **TOTEL-009** (MUST) Every span, metric and record the engine exports MUST carry these attributes of its resource, where the variables come last, so that `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` win over the script:

| Attribute                                           | Value                                                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `service.name`                                      | `OTEL_SERVICE_NAME`, else the `name` of the script's root block, else OpenTelemetry's default         |
| `service.version`                                   | The `version` of the script's root block, if it gives one                                             |
| `service.instance.id`                               | A UUID made when the engine starts, so that each worker, and the primary, has its own                 |
| `telemetry.distro.name`, `telemetry.distro.version` | The distribution's name and version (DIST-004)                                                        |
| `tessere.worker`                                    | The worker's number, on a service with several workers                                                |
| `telemetry.sdk.*`, `host.*`, `os.*`, `process.*`    | From OpenTelemetry's default resource and its detectors of the host, the operating system and process |

The engine waits for the attributes the detectors find asynchronously, such as the host's id, before it writes the record of its start.

## 6. Recording

### 6.1 Spans and metrics

- **TOTEL-010** (MUST) A handle MUST name its component in all it records: its tracer and meter MUST be those of the instrumentation scope of the component's package and version, or of its type for a component without a package, and every span it starts MUST carry `tessere.component.type` and, for an instance with an id, `tessere.component.id`.
- **TOTEL-011** (MUST) A span MUST map Core's contract one to one: its kind, its attributes without the undefined ones, its start time, a parent from `extract`, its links, and, for a `root` span with a parent, a trace of its own that links to the parent. `fail` MUST set the status to an error, with the error's message if it has one, and `error.type` to `errorType(error)`, each with the script's secrets masked (TOTEL-021). A span's times MUST be on the performance clock, `performance.timeOrigin + performance.now()`, with its fraction of a millisecond, anchored to the wall clock once for each trace: a span without a parent of its own in the process, one that starts a trace, a `root` span or one whose parent is from `extract`, MUST take the difference between `Date.now()` and the performance clock when it starts, and every span started under it MUST take its parent's. A span MUST start at the start time it is given, which Core's contract puts on the performance clock, or else at the clock's time, and end at the time it is given or the clock's time, never before its start, each plus that difference. So within a trace a child never starts before its parent and siblings keep their order, rather than tie at the SDK's whole millisecond, and since each trace is anchored when it starts, the performance clock's drift from the wall clock over the life of a process, and its stop while the host is suspended, never builds up: a trace's spans agree with its log records, timed by `Date.now()`, and with other services' spans, to within a millisecond. A span MUST do nothing once it has ended, rather than have the SDK warn about it. No span has events, which OpenTelemetry is deprecating.
- **TOTEL-012** (MUST) An instrument whose options say `duration` MUST record milliseconds (NFR-014) and export seconds, with the unit `s`. Its buckets MUST be those the instrument gives, in milliseconds, or else those OpenTelemetry's HTTP conventions advise, from 5 ms to 10 s. The buckets of any other histogram MUST be those it gives, in its unit, or the SDK's.
- **TOTEL-021** (MUST) The engine MUST mask the value of each of the script's secrets, which `TelemetryService.secrets` gives it, as `‹secret›`, with Core's `Secrets`, wherever it appears in a string it records on a span (NFR-002, OBS-015): in every string attribute, and every string of a list, those a span starts with, the component's among them, and those set after it starts; in `error.type`; and in its status message. It records nothing else of an error, neither its cause nor what the cause holds, from `fail`: the causes reach a span only as a component captures them, `tessere.error.causes` under `calls` (OBS-014), which TOTEL-024 masks. It MUST read the secrets when it records, never once at `start`, since the runtime starts it before the build reads them, and the list grows as more is built. It masks the attributes a span starts with before the span starts, since a sampler reads them, and what is set after only while the span is recording; while telemetry is off it does nothing (OBS-006). For a service whose `TelemetryService` gives no secrets, such as one in TypeScript, the engine MUST record every value as it is given. A secret is masked whatever its length, as text, so what OBS-015 names isn't caught, such as a value derived from a secret, or one escaped inside JSON. Span names aren't masked, since they hold no value of an event (OBS-011).

### 6.2 Values of an event

What the script names for a span (OBS-013) and what the operator captures (OBS-014) reach the engine through Core's optional members, `ITelemetry.captures`, `ITelemetry.capturedHeaders`, `ISpan.capture` and `ISpan.traced` (CORE-055), already masked by schema by the component (OBS-015). The engine masks the script's secrets in them, writes them, cuts them and keeps to the budget with Core's helpers, so that it does so as every provider does.

- **TOTEL-024** (MUST) A handle's `captures(kind)` MUST be true only while the engine records and `capture` names the kind (TOTEL-022). A span's `capture(kind, values)` MUST keep `values` only if `capture` names the kind and the span is recording, and MUST call it only when the span ends, and only if the span is still recording and qualifies: under `failed`, if it failed, or if its protocol refused it, which a component says with the span's `refuse()`, as a listener does for a request answered with a 4xx; under `always`, whatever its outcome. `refuse()` MUST change nothing of the span's status, which stays unset for a server span answered with a 4xx, as the conventions say, and MUST do nothing for a span that isn't recording. Otherwise it MUST never call it, so that nothing is built for a span that succeeds, isn't sampled, or while telemetry is off (OBS-006, OBS-014). It MUST write what the functions give with Core's `capturedAttributes`, in the order they were given: a `CapturedList`, such as a header's values or the causes of an error, as a list of strings, and any other value as CORE-055 says; with the script's secrets masked in every string of each value, at any depth, before it is written, so that JSON's escapes can't hide one (TOTEL-021); each value cut to 4096 characters, or to `OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT`, or `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT`, if it is less, since the SDK would cut a value's text where it falls, leaving JSON that doesn't parse (OBS-016); and at most 32 attributes, or fewer if `OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT`, or `OTEL_ATTRIBUTE_COUNT_LIMIT`, by default 128, less the attributes the span already has, less one for `tessere.capture.dropped`, leaves fewer, and 32 KiB of text in all. What doesn't fit MUST be left out, the first captured kept first, and counted as `tessere.capture.dropped`. A function that throws MUST add nothing, and MUST NOT fail the span or the work.
- **TOTEL-025** (MUST) A span's `traced(values)` MUST record each value at once, while the span is recording, as `tessere.traced.<name>`, written with Core's `tracedAttributes`: with the script's secrets masked before it is written, and cut to the length of TOTEL-024. While the span isn't recording, it MUST do nothing.

### 6.3 Propagation

- **TOTEL-013** (MUST) `extract` and `inject` MUST use W3C Trace Context, and W3C Baggage only if `OTEL_PROPAGATORS` names it, unlike OpenTelemetry's default: a service would otherwise forward the baggage of its callers to every system it calls. `extract` MUST give a parent only for a valid trace context. A span that isn't sampled MUST still propagate its trace, with its flags.
- **TOTEL-014** (MUST) `current` MUST give the trace and span ids of the span that is current in OpenTelemetry's context, and whether it is sampled, and nothing while the engine isn't started.

### 6.4 Globals and library mode

- **TOTEL-015** (MUST) In a distribution, the engine MUST register its tracer, meter and logger providers, its context manager, built on `AsyncLocalStorage`, and its propagator as OpenTelemetry's globals, so that libraries that trace themselves join its traces. It MUST register each only if none is registered, and MUST take away, when it is flushed, only those it registered. It records through its own providers whichever is global.
- **TOTEL-016** (MUST) With `register: false` among its options, for a service in TypeScript (FW-009), the engine MUST register nothing and start no SDK of its own, and MUST record through OpenTelemetry's API, into the SDK the application has set up before the service starts. It MUST then not read OpenTelemetry's variables, which are the application's SDK's, and its record of the start MUST name what spans capture, as TOTEL-005's does; values are cut to 4096 characters, and the budget of TOTEL-024 assumes the SDK's default of 128 attributes a span.

## 7. Failures

- **TOTEL-017** (MUST) A failure of telemetry MUST NOT fail, slow or change an execution. What the SDK reports, such as an export that failed, MUST be written on stderr, as an error or a warning, and never to the system log, which `sink-otel` may deliver: a failed export of logs would otherwise report a failure, which would be exported, and fail again. Each kind of failure MUST be written at most once a minute, with the count of those left out since; failures that differ only in numbers, such as a port or a count of spans, are one kind.

## 8. Logs for sinks

`sink-otel` exports the log records the logger gives it through the engine (LOG-018), with its exporters and resource, so that a record is exported where its service's spans are.

- **TOTEL-018** (MUST) `logs` MUST tell a sink what becomes of the records it gives now: `waiting` until the engine starts with telemetry on, which the sink keeps them for; `exported`; and `dropped` while telemetry is off, `OTEL_LOGS_EXPORTER` is `none`, or the engine has stopped.
- **TOTEL-019** (MUST) `exportLogs` MUST export records with the exporters `OTEL_LOGS_EXPORTER` names, each batch as it is given, and MUST settle when they are exported, or reject if they couldn't be, so that the sink can report the failure (LOG-019). It MUST export nothing, and resolve, unless `logs` is `exported`. A record's attributes may be lists and objects, as those of OpenTelemetry's log records may; undefined ones are left out. In library mode, the records go to the application's logger provider, whose outcome isn't known.
- **TOTEL-020** (MUST) `logBatch` MUST give `sink-otel` how to batch the records it exports: the values of `OTEL_BLRP_MAX_QUEUE_SIZE`, `OTEL_BLRP_MAX_EXPORT_BATCH_SIZE` and `OTEL_BLRP_SCHEDULE_DELAY` that the engine read when it started, as TOTEL-008 reads them, and none before it started, or in library mode, where the sink uses OpenTelemetry's defaults (SOTEL-002, SOTEL-003).

## 9. Debugging

The engine reports no debug points (DBG-011): it records what executions do, as spans, metrics and logs, and takes part in none of their flow, and it provides no type to scripts, so that nothing of it takes a breakpoint ([section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging)). While an execution is paused, its spans stay open, so that their durations hold the time it spent paused, and the engine goes on recording the other executions, and exporting what they give.

## 10. Unit tests

The engine is tested against a receiver of the tests' own that speaks OTLP over HTTP, on a free port, so that the real SDK and exporters run (NFR-017): what each signal exports, the resource, the switch and `OTEL_SDK_DISABLED`, the script's secrets masked in a span's attributes, error and status, read when it records, the capture settings and their refusals, the warning of the variables of generative AI, the headers and those left out, what spans capture under `failed`, failed or refused, and `always`, masked and cut, within the budget and the SDK's limits, with what was left out counted, `traced` values, and nothing built while telemetry is off or a span isn't sampled, durations in seconds, propagation, a flush, and an export that fails. One test replaces `Sdk.ts`, to check that it is loaded only when telemetry starts on, and library mode is tested with an SDK the test registers itself.

## Status

`OpenTelemetry` implements TOTEL-001 to TOTEL-026 on version 3 of the OpenTelemetry SDK for JavaScript. Against a real OpenTelemetry Collector, [end-to-end tests](../../qa/systems/Collector.test.ts) run it, with `npm run test:systems collector` (NFR-024). Not yet done:

- gRPC, as section 4 says, and exporters that are pulled, such as Prometheus's, which don't work on more than one worker.
- A detector of the container, which needs another package of OpenTelemetry's.
- A bound on the time `flush` takes, beyond the exporters' timeouts, which the runtime's grace period will give (RT-007).
- The limits of `OTEL_LOGRECORD_*` apply to the records of libraries that log through OpenTelemetry, and not to those of `sink-otel`, which the engine exports directly.
