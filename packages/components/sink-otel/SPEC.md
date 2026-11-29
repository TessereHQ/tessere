# @tessere/sink-otel specification

This document specifies the OpenTelemetry log sink, the sink of LOG-018. It is part of the Tessere specification: read the [logger SPEC](../logger/SPEC.md) first, which describes log records and what every sink must do, and the [engine's SPEC](../telemetry-otel/SPEC.md), through which the sink exports. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> The sink follows [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md), whose section 9 designs it.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). It has one, `OpenTelemetrySink`, of kind `sink`, with `description` and `enabled`, as the console sink has them. A distribution names it among the system log's sinks, and a script among its `Logger` block's `Sinks`. It takes the distribution's engine, `@Telemetry`, so a distribution that offers it wires `@tessere/telemetry-otel` too.

## 2. Records

The sink delivers records as OpenTelemetry log records, which a backend shows beside the traces of their service. It takes what it needs from the record itself, not from its stream's layout, as LOG-033 allows a sink whose destination has a model of its own.

- **SOTEL-001** (MUST) The sink MUST map each record as follows:

| OpenTelemetry's field          | From the record                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Timestamp                      | `timestamp`                                                                                                                           |
| Severity                       | `level`: `TRACE` is 1, `DEBUG` 5, `INFO` 9, `WARN` 13, `ERROR` 17 and `FATAL` 21, with the level's name as its text                   |
| Body                           | `message`                                                                                                                             |
| Trace id, span id, trace flags | `trace`, so that the record is tied to the span of the code that wrote it, not of the code that delivers it                           |
| Event name                     | The name of an app record's event                                                                                                     |
| Attributes                     | `tessere.log.stream`, `tessere.component.id`, `tessere.event.type`, `tessere.session.id`, `tessere.workflow.id` and `tessere.step.id` |
| `tessere.event.data`           | An app record's event data, or a system record's `event`, as JSON writes it, with a BigInt as its digits, or as text if JSON can't    |

The records MUST be exported under the instrumentation scope `@tessere/sink-otel`. A session's attributes, beside its id, MUST NOT be among the attributes: they may be personal data.

## 3. Delivery

- **SOTEL-002** (MUST) The sink MUST export each batch the logger gives it, as it is given, and `write` MUST settle with the outcome of the export, rejecting if it failed (LOG-019).
- **SOTEL-003** (MUST) The sink MUST keep the records of a batch that failed, and those written before the service started, and send them with the next batch, within a limit of 2048 records, beyond which the oldest are dropped (LOG-011, OQ-21).
- **SOTEL-004** (MUST) While telemetry is off, `OTEL_LOGS_EXPORTER` is `none`, or the engine has stopped, the sink MUST drop every record, and those it kept, and resolve. So it MUST when `enabled` is false.
- **SOTEL-005** (MUST) `flush` MUST send what the sink keeps, if the engine exports, and the sink MUST keep nothing after it, whether the export succeeded or not (LOG-012).
- **SOTEL-006** (MUST) A sink given something other than the engine MUST fail its creation, with an error that says it needs the engine of `@tessere/telemetry-otel` as `@Telemetry`.

The runtime flushes the engine after the other shared services, the logger among them, so that the sink's last batch is exported before the engine stops (FW-017).

## 4. Unit tests

The sink is tested with an engine of the tests' own, which keeps what it is given to export, for its delivery, and once through the real engine, to a receiver of the test's own that speaks OTLP over HTTP (NFR-017).

## Status

`OpenTelemetrySink` implements SOTEL-001 to SOTEL-006. The Standard Distribution offers it to scripts, for their app log. Whether it also gives the system log to the sink while telemetry is on is open (section 15 of the proposal): a platform that collects stdout would then get every record twice.
