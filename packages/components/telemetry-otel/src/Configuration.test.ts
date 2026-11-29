import { describe, expect, it } from '@jest/globals';
import { readConfiguration, shown } from './Configuration';

describe('readConfiguration', () => {
  it('exports every signal over OTLP to a local collector, with protobuf, by default', () => {
    const configuration = readConfiguration({});

    expect(configuration).toEqual({
      disabled: false,
      exporters: { traces: ['otlp'], metrics: ['otlp'], logs: ['otlp'] },
      protocols: { traces: 'http/protobuf', metrics: 'http/protobuf', logs: 'http/protobuf' },
      endpoints: {
        traces: 'http://localhost:4318/v1/traces',
        metrics: 'http://localhost:4318/v1/metrics',
        logs: 'http://localhost:4318/v1/logs',
      },
      sampler: { name: 'parentbased_always_on', ratio: 1 },
      propagators: ['tracecontext'],
      metricInterval: 60_000,
      metricTimeout: 30_000,
      spanBatch: {},
      logBatch: {},
      spanLimits: {},
      logLimits: {},
      warnings: [],
    });
  });

  it('treats an empty variable as unset', () => {
    expect(readConfiguration({ OTEL_TRACES_EXPORTER: ' ', OTEL_PROPAGATORS: '' })).toMatchObject({
      exporters: { traces: ['otlp'] },
      propagators: ['tracecontext'],
      warnings: [],
    });
  });

  it('gives each signal the exporters its variable names, in any case', () => {
    const configuration = readConfiguration({
      OTEL_TRACES_EXPORTER: 'Console, otlp, console',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'console',
    });

    expect(configuration.exporters).toEqual({ traces: ['console', 'otlp'], metrics: [], logs: ['console'] });
    expect(configuration.warnings).toEqual([]);
  });

  it('warns about exporters it does not have, and none beside others', () => {
    const configuration = readConfiguration({ OTEL_TRACES_EXPORTER: 'zipkin,otlp', OTEL_LOGS_EXPORTER: 'none,otlp' });

    expect(configuration.exporters).toMatchObject({ traces: ['otlp'], logs: [] });
    expect(configuration.warnings).toEqual([
      'OTEL_TRACES_EXPORTER names zipkin, which is not an exporter of the engine: otlp, console or none',
      'OTEL_LOGS_EXPORTER names none beside other exporters, so logs are not exported',
    ]);
  });

  it("takes a signal's protocol over that of every signal, and warns about gRPC", () => {
    const configuration = readConfiguration({
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'HTTP/PROTOBUF',
      OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'grpc',
    });

    expect(configuration.protocols).toEqual({ traces: 'http/json', metrics: 'http/protobuf', logs: 'http/protobuf' });
    expect(configuration.warnings).toEqual([
      "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL is grpc, which the engine doesn't have, so logs are sent with http/protobuf",
    ]);
  });

  it('warns about a protocol that is not one, and reads none for a signal OTLP does not export', () => {
    const configuration = readConfiguration({ OTEL_EXPORTER_OTLP_PROTOCOL: 'thrift', OTEL_METRICS_EXPORTER: 'none' });

    expect(configuration.protocols).toEqual({
      traces: 'http/protobuf',
      metrics: 'http/protobuf',
      logs: 'http/protobuf',
    });
    expect(configuration.warnings).toEqual([
      "OTEL_EXPORTER_OTLP_PROTOCOL is 'thrift', which is not a protocol: http/protobuf or http/json, so traces are sent with http/protobuf",
      "OTEL_EXPORTER_OTLP_PROTOCOL is 'thrift', which is not a protocol: http/protobuf or http/json, so logs are sent with http/protobuf",
    ]);
  });

  it("works out each signal's endpoint as the exporters do", () => {
    expect(
      readConfiguration({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector:4318',
        OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'https://logs.example.com/ingest',
      }).endpoints,
    ).toEqual({
      traces: 'https://collector:4318/v1/traces',
      metrics: 'https://collector:4318/v1/metrics',
      logs: 'https://logs.example.com/ingest',
    });
    expect(readConfiguration({ OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector/otlp/' }).endpoints.traces).toBe(
      'https://collector/otlp/v1/traces',
    );
  });

  it('reads the sampler and its ratio', () => {
    expect(
      readConfiguration({ OTEL_TRACES_SAMPLER: 'ParentBased_TraceIdRatio', OTEL_TRACES_SAMPLER_ARG: '0.25' }).sampler,
    ).toEqual({ name: 'parentbased_traceidratio', ratio: 0.25 });
    // The argument is only a sampler's that has a ratio.
    expect(readConfiguration({ OTEL_TRACES_SAMPLER: 'always_off', OTEL_TRACES_SAMPLER_ARG: 'x' })).toMatchObject({
      sampler: { name: 'always_off', ratio: 1 },
      warnings: [],
    });
  });

  it('warns about a sampler it does not have, and a ratio that is not one', () => {
    const configuration = readConfiguration({ OTEL_TRACES_SAMPLER: 'jaeger_remote' });
    expect(configuration.sampler).toEqual({ name: 'parentbased_always_on', ratio: 1 });
    expect(configuration.warnings).toEqual([
      "OTEL_TRACES_SAMPLER is 'jaeger_remote', which is not a sampler of the engine, so it is parentbased_always_on",
    ]);

    const ratio = readConfiguration({ OTEL_TRACES_SAMPLER: 'traceidratio', OTEL_TRACES_SAMPLER_ARG: '1.5' });
    expect(ratio.sampler).toEqual({ name: 'traceidratio', ratio: 1 });
    expect(ratio.warnings).toEqual(["OTEL_TRACES_SAMPLER_ARG is '1.5', which is not a ratio from 0 to 1, so it is 1"]);
  });

  it('propagates W3C Trace Context alone, unless OTEL_PROPAGATORS names baggage too', () => {
    expect(readConfiguration({ OTEL_PROPAGATORS: 'Baggage, tracecontext' }).propagators).toEqual([
      'baggage',
      'tracecontext',
    ]);
    expect(readConfiguration({ OTEL_PROPAGATORS: 'none' }).propagators).toEqual([]);

    const unknown = readConfiguration({ OTEL_PROPAGATORS: 'b3,tracecontext' });
    expect(unknown.propagators).toEqual(['tracecontext']);
    expect(unknown.warnings).toEqual([
      'OTEL_PROPAGATORS names b3, which is not a propagator of the engine: tracecontext, baggage or none',
    ]);
  });

  it("keeps a metric export's timeout within the interval between two", () => {
    expect(readConfiguration({ OTEL_METRIC_EXPORT_INTERVAL: '10000' })).toMatchObject({
      metricInterval: 10_000,
      metricTimeout: 10_000,
    });
    expect(
      readConfiguration({ OTEL_METRIC_EXPORT_INTERVAL: '10000', OTEL_METRIC_EXPORT_TIMEOUT: '2000' }),
    ).toMatchObject({ metricInterval: 10_000, metricTimeout: 2000 });
  });

  it('reads the batching of spans and log records', () => {
    const configuration = readConfiguration({
      OTEL_BSP_SCHEDULE_DELAY: '200',
      OTEL_BSP_EXPORT_TIMEOUT: '1000',
      OTEL_BSP_MAX_QUEUE_SIZE: '100',
      OTEL_BSP_MAX_EXPORT_BATCH_SIZE: '10',
      OTEL_BLRP_SCHEDULE_DELAY: '0',
    });

    expect(configuration.spanBatch).toEqual({
      scheduledDelayMillis: 200,
      exportTimeoutMillis: 1000,
      maxQueueSize: 100,
      maxExportBatchSize: 10,
    });
    expect(configuration.logBatch).toEqual({ scheduledDelayMillis: 0 });
  });

  it("takes a signal's limits over those of every signal", () => {
    const configuration = readConfiguration({
      OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT: '1000',
      OTEL_ATTRIBUTE_COUNT_LIMIT: '64',
      OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT: '32',
      OTEL_SPAN_LINK_COUNT_LIMIT: '4',
      OTEL_LOGRECORD_ATTRIBUTE_VALUE_LENGTH_LIMIT: '500',
    });

    expect(configuration.spanLimits).toEqual({
      attributeValueLengthLimit: 1000,
      attributeCountLimit: 32,
      linkCountLimit: 4,
    });
    expect(configuration.logLimits).toEqual({ attributeValueLengthLimit: 500, attributeCountLimit: 64 });
  });

  it('warns about a number that is not a whole number, or too small, and uses the default', () => {
    const configuration = readConfiguration({ OTEL_METRIC_EXPORT_INTERVAL: '0', OTEL_BSP_MAX_QUEUE_SIZE: '1.5' });

    expect(configuration.metricInterval).toBe(60_000);
    expect(configuration.spanBatch).toEqual({});
    expect(configuration.warnings).toEqual([
      "OTEL_METRIC_EXPORT_INTERVAL is '0', which is not a whole number of at least 1, so it is ignored",
      "OTEL_BSP_MAX_QUEUE_SIZE is '1.5', which is not a whole number of at least 1, so it is ignored",
    ]);
  });

  it('is disabled when OTEL_SDK_DISABLED is true, in any case, and warns about a value that is not a boolean', () => {
    expect(readConfiguration({ OTEL_SDK_DISABLED: 'TRUE' }).disabled).toBe(true);
    expect(readConfiguration({ OTEL_SDK_DISABLED: 'false' })).toMatchObject({ disabled: false, warnings: [] });
    expect(readConfiguration({ OTEL_SDK_DISABLED: 'yes' })).toMatchObject({
      disabled: false,
      warnings: ["OTEL_SDK_DISABLED is 'yes', which is neither true nor false, so it is false"],
    });
  });
});

describe('shown', () => {
  it('leaves out what may hold a secret: a user, a password and a query', () => {
    expect(shown('https://user:secret@collector:4318/v1/traces?key=abc')).toBe('https://collector:4318/v1/traces');
  });

  it('shows anything that is not a URL as it is', () => {
    expect(shown('collector')).toBe('collector');
  });
});
