# @tessere/sink-otel specification

This document specifies the OpenTelemetry log sink, the sink of LOG-018. It is part of the Tessere specification: read the [logger SPEC](../logger/SPEC.md) first, which describes log records and what every sink must do, and the [engine's SPEC](../telemetry-otel/SPEC.md), through which the sink exports. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> The sink follows [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md), whose section 9 designs it.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). It has one, `OpenTelemetrySink`, of kind `sink`, with `description` and `enabled`, as the console sink has them. A distribution names it among the system log's sinks, and a script among its `Logger` block's `Sinks`. It takes the distribution's engine, `@Telemetry`, so a distribution that offers it wires `@tessere/telemetry-otel` too.

## 2. Records

The sink delivers records as OpenTelemetry log records, which a backend shows beside the traces of their service. It takes OpenTelemetry's own fields from the record itself, not from its stream's layout, as LOG-033 allows a sink whose destination has a model of its own (SOTEL-001), and gives the fields that the layout gives as attributes beside its own (SOTEL-008). A record carries its session's id and values, as the spans of its run do (OBS-017), so that a backend finds a request's records and its trace by the same attributes; a script, and for the system log the distribution, chooses with a layout what more of a record leaves the process.

- **SOTEL-001** (MUST) The sink MUST map each record as follows:

| OpenTelemetry's field          | From the record                                                                                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timestamp                      | `timestamp`                                                                                                                                                 |
| Severity                       | `level`: `TRACE` is 1, `DEBUG` 5, `INFO` 9, `WARN` 13, `ERROR` 17 and `FATAL` 21, with the level's name as its text                                         |
| Body                           | `message`                                                                                                                                                   |
| Trace id, span id, trace flags | `trace`, so that the record is tied to the span of the code that wrote it, not of the code that delivers it                                                 |
| Event name                     | The name of an app record's event                                                                                                                           |
| Attributes                     | `tessere.log.stream`, `tessere.component.id`, `tessere.event.type`, `tessere.session.id`, `tessere.workflow.id`, `tessere.step.id` and `tessere.step.index` |
| Session's values               | `session`: each of its values, as `tessere.session.<name>`, and the number left out, as `tessere.session_dropped`                                           |
| `tessere.event.data`           | An app record's event data, or a system record's `event`, as JSON writes it, with a BigInt as its digits, or as text if JSON can't                          |

The records MUST be exported under the instrumentation scope `@tessere/sink-otel`. A record's session's values MUST be written as the spans of its run carry them (OBS-017): by the engine's `sessionTelemetry(session)`, with Core's `sessionTelemetry`, with the script's secrets masked, each value cut, at most 16 of them and 4 KiB of their text, the first in the session's order kept first, and once for each session, which the runtime freezes, so that its spans and its records share one conversion (TOTEL-019). The sink MUST ask for them only for a record it keeps to export: never while it isn't enabled, nor while telemetry or its logs are off (SOTEL-004). A record without a session, such as one written outside an execution, gets none of these attributes; with an engine that can't write them, a record carries its session's id alone. A session's values may be personal data: what the script puts in its `Session` leaves the process on every exported record, so a script keeps out of it what mustn't (OBS-017).

- **SOTEL-008** (MUST) The sink MUST give a record the fields of what its stream's layout gave for it (LOG-029) as attributes, beside those of SOTEL-001:

| What the layout gave                                                         | The attributes it adds                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An object                                                                    | Each of its top-level fields, under its own name, as JSON writes it: a string, a number, a boolean or null as it is, an object as a map, a list as a list, a date as its ISO text and a BigInt as its digits, or as Node.js shows it if JSON can't, such as a value that holds itself |
| The record itself, the same object (CORE-034), for a stream without a layout | None                                                                                                                                                                                                                                                                                  |
| Anything but an object, such as a list or text                               | None                                                                                                                                                                                                                                                                                  |
| The record with why the layout failed (LOG-032)                              | Only `layoutFailed`, with why, which the logger gives the sink as the entry's `layoutFailed`, so that none of the record's own fields, such as its whole `session`, leaves the process                                                                                                |

A field that JSON writes as nothing, such as a function, MUST be left out. A field named as one of the attributes of SOTEL-001, one whose name starts with `tessere.session.`, `tessere.session_dropped`, or `layoutFailed`, MUST be left out, even for a record that has no value for that attribute, so that a layout neither replaces nor forges them: the sink's own attribute wins. So a layout that gives a session's value under such a name, such as `"tessere.session.correlationId" = {{ session?.correlationId }}`, adds nothing: the sink gives the session's own value, unless the cap left it out, as it leaves it off the spans (SOTEL-001).

## 3. Delivery

The sink batches as OpenTelemetry's own batch processor for logs does, and reads the same variables, through the engine, which reads them when it starts (TOTEL-020). Until then, it uses their defaults.

| Variable                          | What it sets                                                      | Default |
| --------------------------------- | ----------------------------------------------------------------- | ------- |
| `OTEL_BLRP_MAX_QUEUE_SIZE`        | The most records the sink holds (LOG-011)                         | `2048`  |
| `OTEL_BLRP_MAX_EXPORT_BATCH_SIZE` | The most records of one export, no more than the queue holds      | `512`   |
| `OTEL_BLRP_SCHEDULE_DELAY`        | Milliseconds the oldest record it holds waits for a batch to fill | `1000`  |

- **SOTEL-002** (MUST) The sink MUST export the records the logger gives it in batches of its own (LOG-038): when it holds a full batch, or when the oldest record it holds has waited the delay, whichever comes first, with one export at a time. `write` MUST settle with the outcome of the sink's next export, rejecting if it failed (LOG-019), with the same promise for every write that waits for that export, so that the logger counts its outcome once (LOG-039). It MUST resolve at once while the engine hasn't started, or exports nothing (SOTEL-004).
- **SOTEL-003** (MUST) The sink MUST keep the records of an export that failed, and those written before the service started, and export them again: a second after the failure, and then twice as long after each failure in a row, up to 30 seconds (LOG-038). It MUST hold no more records than its limit, counting those being exported, and MUST drop beyond it as LOG-036 says.
- **SOTEL-004** (MUST) While telemetry is off, `OTEL_LOGS_EXPORTER` is `none`, or the engine has stopped, the sink MUST drop every record, and those it kept, and resolve. So it MUST when `enabled` is false. It MUST NOT count these as dropped (LOG-037).
- **SOTEL-005** (MUST) `flush` MUST export what the sink keeps, if the engine exports, in batches, one after another, after the export in flight, until it has exported everything, an export fails, or its signal aborts (LOG-012). It MUST reject if an export failed. The sink MUST keep nothing after it, and MUST count as dropped what it did not export (LOG-037), unless the engine never started. A batch whose export was still in flight when the signal aborted MUST be counted as dropped if that export fails.
- **SOTEL-006** (MUST) A sink given something other than the engine MUST fail its creation, with an error that says it needs the engine of `@tessere/telemetry-otel` as `@Telemetry`.
- **SOTEL-007** (MUST) `stats` MUST give the records the sink holds, those being exported among them, and those it has dropped since it was created, by level (LOG-037).

The runtime flushes the engine after the other shared services, the logger among them, so that the sink's last batch is exported before the engine stops (FW-017).

## 4. Debugging

The sink reports no debug points (DBG-011): it delivers the records of the app log, and takes no part in an execution's flow, so a script's `OpenTelemetrySink`, of kind `sink`, takes no breakpoint ([section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging)). In debug mode, the debug session writes the records that the app log writes to the debug console, from the level the debugger asks for (DBG-017), and the sink gets them as before, since the session is one more subscriber to events (CORE-041). While an execution is paused, the sink goes on exporting the records of the others, in its batches.

## 5. Unit tests

The sink is tested with an engine of the tests' own, which keeps what it is given to export, and writes a session's attributes with Core's `sessionTelemetry`, for its delivery, and once through the real engine, to a receiver of the test's own that speaks OTLP over HTTP (NFR-017), with a session whose value holds one of the script's secrets.

## Status

`OpenTelemetrySink` implements SOTEL-001 to SOTEL-008. Against a real OpenTelemetry Collector, [end-to-end tests](../../qa/systems/Collector.test.ts) run it, with `npm run test:systems collector` (NFR-024). The Standard Distribution offers it to scripts, for their app log. Whether it also gives the system log to the sink while telemetry is on is open (section 15 of the proposal): a platform that collects stdout would then get every record twice.
