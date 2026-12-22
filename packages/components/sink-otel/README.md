# @tessere/sink-otel

The OpenTelemetry log sink for Tessere: it exports log records as OpenTelemetry log records, over OTLP, each with the trace and span of the code that wrote it, so that a backend shows a request's records beside its trace.

It exports through the distribution's OpenTelemetry engine, [`@tessere/telemetry-otel`](../telemetry-otel/README.md), which the distribution names `Telemetry`, and which sends the records where `OTEL_EXPORTER_OTLP_ENDPOINT` and the other variables of OpenTelemetry say, with the resource of the service. While telemetry is off, or `OTEL_LOGS_EXPORTER` is `none`, it drops every record.

> **Tessere is currently in BETA release. Any release may include breaking changes.**

In a script, as a sink of the app log, beside the console:

```
Service
  Logger
    Sinks
      ConsoleSink
      OpenTelemetrySink
```

## What it exports

Each record's timestamp, level, message, event name and trace come from the record itself. Its attributes are `tessere.log.stream`, `tessere.component.id`, `tessere.event.type`, `tessere.session.id`, `tessere.workflow.id`, `tessere.step.id`, `tessere.step.index` and the event's data as `tessere.event.data`.

A session's other values, such as a correlation id that its listener's `Session` takes from a request, are attributes too, as the spans of its run carry them: each as `tessere.session.<name>`, such as `tessere.session.correlationId`, at most 16 of them and 4 KiB of their text, with the script's secrets masked, and the number left out as `tessere.session_dropped`. So a backend finds a request's records and its trace by the same attribute. They may be personal data: what a `Session` holds leaves the process on every exported record, so keep credentials out of it.

A layout chooses what more leaves the process: when the record's stream has a layout that gives an object, each of its top-level fields is an attribute too, under its own name, as JSON writes it, with objects as maps. A field named as one of the sink's own attributes, or as a session's, starting with `tessere.session.`, or `tessere.session_dropped`, is left out:

```
Logger
  layout
    message = {{ log.message }}
    environment = {{ config.env }}
  Sinks
    OpenTelemetrySink
```

A layout that fails adds only `layoutFailed`, with why.

The sink used to leave layouts out: a script or a distribution that already has a layout and the sink now exports its layout's fields over OTLP too, so check what its layouts give.

The behavior is specified in [SPEC.md](SPEC.md).

## License

[Apache-2.0](LICENSE)
