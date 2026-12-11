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

The behavior is specified in [SPEC.md](SPEC.md).

## License

[Apache-2.0](LICENSE)
