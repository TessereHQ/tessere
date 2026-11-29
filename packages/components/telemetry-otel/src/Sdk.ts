// The OpenTelemetry SDK, set up from the engine's configuration. This module
// is the only one that imports the SDK's packages, and the engine imports it
// only when it starts with telemetry on, so that a service with telemetry
// off never loads them (OBS-006).
import { randomUUID } from 'node:crypto';
import {
  context,
  diag,
  DiagLogLevel,
  logs,
  metrics,
  propagation,
  trace,
  TraceFlags,
  type Attributes,
  type TextMapPropagator,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  CompositePropagator,
  ExportResultCode,
  loggingErrorHandler,
  millisToHrTime,
  setGlobalErrorHandler,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
  type InstrumentationScope,
} from '@opentelemetry/core';
import { OTLPLogExporter as JsonLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPLogExporter as ProtobufLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPMetricExporter as JsonMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPMetricExporter as ProtobufMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter as JsonTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as ProtobufTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import {
  defaultResource,
  detectResources,
  hostDetector,
  osDetector,
  processDetector,
  resourceAttributesEnvDetector,
  resourceFromAttributes,
  serviceNameEnvDetector,
  type Resource,
} from '@opentelemetry/resources';
import {
  BatchLogRecordProcessor,
  ConsoleLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
  type LogRecordExporter,
  type LogRecordProcessor,
  type ReadableLogRecord,
} from '@opentelemetry/sdk-logs';
import {
  ConsoleMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  BatchSpanProcessor,
  ConsoleSpanExporter,
  ParentBasedSampler,
  SimpleSpanProcessor,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type Sampler,
  type SpanExporter,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import type { TelemetryService } from '@tessere/core';
import { definedAttributes, severityOf, type Backend, type LogScope, type TelemetryLogRecord } from './Backend';
import { SIGNALS, shown, type Configuration, type ExporterName, type Signal } from './Configuration';
import type { Diagnostics } from './Diagnostics';

/** The SDK, started, and what the record of the start says about it. */
export type Started = {
  readonly backend: Backend;
  /** The name the service exports under, from its resource. */
  readonly service: string;
  /** The process's `service.instance.id`. */
  readonly instance: string;
  /** For each signal, where it goes: OTLP's endpoint and protocol, `console`, or `none`. */
  readonly signals: Readonly<Record<Signal, string>>;
};

function samplerOf({ name, ratio }: Configuration['sampler']): Sampler {
  switch (name) {
    case 'always_on':
      return new AlwaysOnSampler();
    case 'always_off':
      return new AlwaysOffSampler();
    case 'traceidratio':
      return new TraceIdRatioBasedSampler(ratio);
    case 'parentbased_always_off':
      return new ParentBasedSampler({ root: new AlwaysOffSampler() });
    case 'parentbased_traceidratio':
      return new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) });
    case 'parentbased_always_on':
      return new ParentBasedSampler({ root: new AlwaysOnSampler() });
  }
}

// What every span, metric and record of the process carries: the service,
// its distribution and its process, and the host, the OS and the process as
// the SDK's detectors find them. The variables come last, so that
// `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` win over the script.
function resourceOf(service: TelemetryService, instance: string): Resource {
  const attributes: Attributes = { 'service.instance.id': instance };
  if (service.name !== undefined) {
    attributes['service.name'] = service.name;
  }
  if (service.version !== undefined) {
    attributes['service.version'] = service.version;
  }
  if (service.distribution !== undefined) {
    attributes['telemetry.distro.name'] = service.distribution.name;
    attributes['telemetry.distro.version'] = service.distribution.version;
  }
  if (service.worker !== undefined) {
    attributes['tessere.worker'] = service.worker.number;
  }
  return defaultResource()
    .merge(resourceFromAttributes(attributes))
    .merge(
      detectResources({
        detectors: [hostDetector, osDetector, processDetector, resourceAttributesEnvDetector, serviceNameEnvDetector],
      }),
    );
}

function spanExporterOf(name: ExporterName, configuration: Configuration): SpanExporter {
  if (name === 'console') {
    return new ConsoleSpanExporter();
  }
  return configuration.protocols.traces === 'http/json' ? new JsonTraceExporter() : new ProtobufTraceExporter();
}

function metricExporterOf(name: ExporterName, configuration: Configuration): PushMetricExporter {
  if (name === 'console') {
    return new ConsoleMetricExporter();
  }
  return configuration.protocols.metrics === 'http/json' ? new JsonMetricExporter() : new ProtobufMetricExporter();
}

function logExporterOf(name: ExporterName, configuration: Configuration): LogRecordExporter {
  if (name === 'console') {
    return new ConsoleLogRecordExporter();
  }
  return configuration.protocols.logs === 'http/json' ? new JsonLogExporter() : new ProtobufLogExporter();
}

// Where a signal goes, for the record of the start.
function destinationOf(signal: Signal, configuration: Configuration): string {
  const exporters = configuration.exporters[signal];
  if (exporters.length === 0) {
    return 'none';
  }
  return exporters
    .map((name) =>
      name === 'otlp' ? `${shown(configuration.endpoints[signal])} (${configuration.protocols[signal]})` : name,
    )
    .join(', ');
}

// Exports log records with one exporter, as a promise of its outcome.
function exportWith(exporter: LogRecordExporter, records: ReadableLogRecord[]): Promise<void> {
  return new Promise((resolve, reject) => {
    exporter.export(records, (result) => {
      if (result.code === ExportResultCode.SUCCESS) {
        resolve();
      } else {
        reject(result.error ?? new Error('The log records could not be exported'));
      }
    });
  });
}

/**
 * Starts the SDK: its providers for traces, metrics and logs, with the
 * exporters the configuration names, registered as OpenTelemetry's globals
 * with the context manager and the propagator, so that libraries that trace
 * themselves join the engine's traces. What the SDK reports goes to
 * `diagnostics`, which writes it on stderr.
 */
export async function startSdk(
  configuration: Configuration,
  service: TelemetryService,
  diagnostics: Diagnostics,
): Promise<Started> {
  // First, so that what the exporters report about their variables goes to
  // stderr too.
  setGlobalErrorHandler((error) => {
    diagnostics.error(error);
  });
  const registeredDiag = diag.setLogger(diagnostics.logger, {
    logLevel: DiagLogLevel.WARN,
    suppressOverrideMessage: true,
  });

  const instance = randomUUID();
  const resource = resourceOf(service, instance);
  // Some detectors find attributes asynchronously, such as the host's id,
  // which the record of the start needs settled, and every export would wait
  // for otherwise.
  await resource.waitForAsyncAttributes?.();

  const spanProcessors: SpanProcessor[] = configuration.exporters.traces.map((name) => {
    const exporter = spanExporterOf(name, configuration);
    // A span on the console is written when it ends, for someone watching.
    return name === 'console'
      ? new SimpleSpanProcessor({ exporter })
      : new BatchSpanProcessor({ exporter, ...configuration.spanBatch });
  });
  const tracerProvider = new TracerProvider({
    resource,
    sampler: samplerOf(configuration.sampler),
    spanLimits: configuration.spanLimits,
    spanProcessors,
  });

  const meterProvider = new MeterProvider({
    resource,
    readers: configuration.exporters.metrics.map(
      (name) =>
        new PeriodicExportingMetricReader({
          exporter: metricExporterOf(name, configuration),
          exportIntervalMillis: configuration.metricInterval,
          exportTimeoutMillis: configuration.metricTimeout,
        }),
    ),
  });

  // The log exporters serve `sink-otel`, which exports each batch itself,
  // and the logger provider of the libraries that log through OpenTelemetry.
  const logExporters = configuration.exporters.logs.map((name) => ({
    name,
    exporter: logExporterOf(name, configuration),
  }));
  const logProcessors: LogRecordProcessor[] = logExporters.map(({ name, exporter }) =>
    name === 'console'
      ? new SimpleLogRecordProcessor({ exporter })
      : new BatchLogRecordProcessor({ exporter, ...configuration.logBatch }),
  );
  const loggerProvider = new LoggerProvider({
    resource,
    processors: logProcessors,
    logRecordLimits: configuration.logLimits,
  });

  const propagator: TextMapPropagator = new CompositePropagator({
    propagators: configuration.propagators.map((name) =>
      name === 'baggage' ? new W3CBaggagePropagator() : new W3CTraceContextPropagator(),
    ),
  });

  // Each global is registered only if nothing else is, such as an SDK the
  // process set up before, and only one the engine registered is taken
  // away when it stops.
  const registered = {
    context: context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable()),
    propagation: propagation.setGlobalPropagator(propagator),
    trace: trace.setGlobalTracerProvider(tracerProvider),
    metrics: metrics.setGlobalMeterProvider(meterProvider),
    logs: logs.setGlobalLoggerProvider(loggerProvider),
  };

  // The scopes records are exported under, one object for each, as the
  // exporters expect of a scope.
  const scopes = new Map<string, InstrumentationScope>();
  const scopeOf = (scope: LogScope): InstrumentationScope => {
    const key = `${scope.name}@${scope.version ?? ''}`;
    let known = scopes.get(key);
    if (known === undefined) {
      known = scope.version === undefined ? { name: scope.name } : { name: scope.name, version: scope.version };
      scopes.set(key, known);
    }
    return known;
  };

  const backend: Backend = {
    tracerProvider,
    meterProvider,
    propagator,
    logs: logExporters.length > 0,
    exportLogs: async (records: readonly TelemetryLogRecord[], scope: LogScope) => {
      if (logExporters.length === 0 || records.length === 0) {
        return;
      }
      const instrumentationScope = scopeOf(scope);
      const readable = records.map((record): ReadableLogRecord => ({
        hrTime: millisToHrTime(record.timestamp),
        hrTimeObserved: millisToHrTime(record.timestamp),
        ...(record.trace === undefined
          ? {}
          : {
              spanContext: {
                traceId: record.trace.id,
                spanId: record.trace.spanId,
                traceFlags: record.trace.sampled ? TraceFlags.SAMPLED : TraceFlags.NONE,
              },
            }),
        severityNumber: severityOf(record.severityNumber),
        severityText: record.severityText,
        body: record.body,
        ...(record.eventName === undefined ? {} : { eventName: record.eventName }),
        resource,
        instrumentationScope,
        // The exporters encode lists and objects, as OpenTelemetry's
        // logs data model allows in attributes.
        attributes: definedAttributes(record.attributes),
        droppedAttributesCount: 0,
      }));
      await Promise.all(logExporters.map(({ exporter }) => exportWith(exporter, readable)));
    },
    shutdown: async () => {
      const results = await Promise.allSettled([
        tracerProvider.shutdown(),
        meterProvider.shutdown(),
        loggerProvider.shutdown(),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          diagnostics.error(result.reason);
        }
      }
      if (registered.trace) {
        trace.disable();
      }
      if (registered.metrics) {
        metrics.disable();
      }
      if (registered.logs) {
        logs.disable();
      }
      if (registered.propagation) {
        propagation.disable();
      }
      if (registered.context) {
        context.disable();
      }
      if (registeredDiag) {
        diag.disable();
      }
      setGlobalErrorHandler(loggingErrorHandler());
    },
  };

  const signals = Object.fromEntries(SIGNALS.map((signal) => [signal, destinationOf(signal, configuration)])) as Record<
    Signal,
    string
  >;
  // As the resource has them, which the variables may have changed.
  const { 'service.name': name, 'service.instance.id': id } = resource.attributes;
  return {
    backend,
    service: typeof name === 'string' ? name : 'unknown_service',
    instance: typeof id === 'string' ? id : instance,
    signals,
  };
}
