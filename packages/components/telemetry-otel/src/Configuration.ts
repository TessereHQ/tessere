// The engine's configuration, from OpenTelemetry's environment variables
// (OBS-005). Version 3 of the SDK reads only some of them itself: the OTLP
// exporters read their endpoint, headers, timeout, compression and
// certificates, and the resource detector reads `OTEL_SERVICE_NAME` and
// `OTEL_RESOURCE_ATTRIBUTES`. The engine reads the rest here, as
// OpenTelemetry's specification of the variables says: an empty value is
// unset, names are read in any case, and a value that can't be used is
// reported as a warning, and replaced by the default.

/** The three signals of OpenTelemetry. */
export type Signal = 'traces' | 'metrics' | 'logs';

export const SIGNALS: readonly Signal[] = ['traces', 'metrics', 'logs'];

/** The encodings of OTLP over HTTP. gRPC is left out, so that its client isn't in every image. */
export type Protocol = 'http/protobuf' | 'http/json';

/** The exporters a signal can have. */
export type ExporterName = 'otlp' | 'console';

/** The samplers of `OTEL_TRACES_SAMPLER` that the engine has. */
export type SamplerName =
  | 'always_on'
  | 'always_off'
  | 'traceidratio'
  | 'parentbased_always_on'
  | 'parentbased_always_off'
  | 'parentbased_traceidratio';

/** The propagators of `OTEL_PROPAGATORS` that the engine has. */
export type PropagatorName = 'tracecontext' | 'baggage';

/** How a batching processor sends what it holds. Undefined values are the SDK's defaults. */
export type BatchSettings = {
  scheduledDelayMillis?: number;
  exportTimeoutMillis?: number;
  maxQueueSize?: number;
  maxExportBatchSize?: number;
};

export type Configuration = {
  /** `OTEL_SDK_DISABLED`: off, whatever the switch says. */
  readonly disabled: boolean;
  /** The exporters of each signal, none for a signal that isn't exported. */
  readonly exporters: Readonly<Record<Signal, readonly ExporterName[]>>;
  /** How each signal is sent over OTLP. */
  readonly protocols: Readonly<Record<Signal, Protocol>>;
  /** Where each signal is sent over OTLP, as the exporters work it out, for the record of the start. */
  readonly endpoints: Readonly<Record<Signal, string>>;
  readonly sampler: { readonly name: SamplerName; readonly ratio: number };
  readonly propagators: readonly PropagatorName[];
  /** Milliseconds between exports of metrics, and how long one may take. */
  readonly metricInterval: number;
  readonly metricTimeout: number;
  readonly spanBatch: BatchSettings;
  readonly logBatch: BatchSettings;
  readonly spanLimits: {
    attributeValueLengthLimit?: number;
    attributeCountLimit?: number;
    linkCountLimit?: number;
  };
  readonly logLimits: { attributeValueLengthLimit?: number; attributeCountLimit?: number };
  /** What couldn't be used, and what was used instead, for the system log. */
  readonly warnings: readonly string[];
};

/** The environment, as `process.env` holds it. */
export type Environment = Readonly<Record<string, string | undefined>>;

const SAMPLERS: readonly SamplerName[] = [
  'always_on',
  'always_off',
  'traceidratio',
  'parentbased_always_on',
  'parentbased_always_off',
  'parentbased_traceidratio',
];

const DEFAULT_ENDPOINT = 'http://localhost:4318/';

// The variables' names for each signal, as OpenTelemetry spells them.
const UPPER: Readonly<Record<Signal, string>> = { traces: 'TRACES', metrics: 'METRICS', logs: 'LOGS' };

class Reader {
  readonly warnings: string[] = [];

  constructor(private readonly env: Environment) {}

  // A value, trimmed, or undefined if it is unset or empty.
  string(name: string): string | undefined {
    const value = this.env[name]?.trim();
    return value === undefined || value === '' ? undefined : value;
  }

  // `true`, in any case, is true. Anything else is false, and a warning
  // unless it is `false`.
  boolean(name: string): boolean {
    const value = this.string(name)?.toLowerCase();
    if (value !== undefined && value !== 'true' && value !== 'false') {
      this.warnings.push(`${name} is '${value}', which is neither true nor false, so it is false`);
    }
    return value === 'true';
  }

  // A whole number of at least `minimum`, or undefined, with a warning, if
  // it is anything else.
  integer(name: string, minimum = 0): number | undefined {
    const value = this.string(name);
    if (value === undefined) {
      return undefined;
    }
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < minimum) {
      this.warnings.push(`${name} is '${value}', which is not a whole number of at least ${minimum}, so it is ignored`);
      return undefined;
    }
    return number;
  }

  // A list of names, separated by commas, in lower case.
  list(name: string): string[] | undefined {
    const value = this.string(name);
    return value
      ?.split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item !== '');
  }
}

function exportersOf(reader: Reader, signal: Signal): ExporterName[] {
  const name = `OTEL_${UPPER[signal]}_EXPORTER`;
  const names = reader.list(name) ?? ['otlp'];
  if (names.includes('none')) {
    if (names.length > 1) {
      reader.warnings.push(`${name} names none beside other exporters, so ${signal} are not exported`);
    }
    return [];
  }
  const known = names.filter((item): item is ExporterName => item === 'otlp' || item === 'console');
  for (const unknown of names.filter((item) => !known.includes(item as ExporterName))) {
    reader.warnings.push(`${name} names ${unknown}, which is not an exporter of the engine: otlp, console or none`);
  }
  return [...new Set(known)];
}

function protocolOf(reader: Reader, signal: Signal): Protocol {
  const specific = `OTEL_EXPORTER_OTLP_${UPPER[signal]}_PROTOCOL`;
  const name = reader.string(specific) === undefined ? 'OTEL_EXPORTER_OTLP_PROTOCOL' : specific;
  const value = reader.string(name)?.toLowerCase();
  if (value === undefined || value === 'http/protobuf' || value === 'http/json') {
    return value ?? 'http/protobuf';
  }
  reader.warnings.push(
    value === 'grpc'
      ? `${name} is grpc, which the engine doesn't have, so ${signal} are sent with http/protobuf`
      : `${name} is '${value}', which is not a protocol: http/protobuf or http/json, so ${signal} are sent with http/protobuf`,
  );
  return 'http/protobuf';
}

// Where the OTLP exporter of a signal sends it: the signal's own endpoint as
// it is, or the endpoint of all signals with the signal's path, as the
// exporters work it out themselves. A URL that doesn't parse is left as it
// is, for the exporter to report.
function endpointOf(reader: Reader, signal: Signal): string {
  const specific = reader.string(`OTEL_EXPORTER_OTLP_${UPPER[signal]}_ENDPOINT`);
  if (specific !== undefined) {
    return specific;
  }
  const base = reader.string('OTEL_EXPORTER_OTLP_ENDPOINT') ?? DEFAULT_ENDPOINT;
  return `${base.endsWith('/') ? base : `${base}/`}v1/${signal}`;
}

function samplerOf(reader: Reader): Configuration['sampler'] {
  const value = reader.string('OTEL_TRACES_SAMPLER')?.toLowerCase();
  let name: SamplerName = 'parentbased_always_on';
  if (value !== undefined) {
    if ((SAMPLERS as readonly string[]).includes(value)) {
      name = value as SamplerName;
    } else {
      reader.warnings.push(
        `OTEL_TRACES_SAMPLER is '${value}', which is not a sampler of the engine, so it is parentbased_always_on`,
      );
    }
  }
  const arg = reader.string('OTEL_TRACES_SAMPLER_ARG');
  let ratio = 1;
  if (arg !== undefined && name.endsWith('traceidratio')) {
    const number = Number(arg);
    if (Number.isFinite(number) && number >= 0 && number <= 1) {
      ratio = number;
    } else {
      reader.warnings.push(`OTEL_TRACES_SAMPLER_ARG is '${arg}', which is not a ratio from 0 to 1, so it is 1`);
    }
  }
  return { name, ratio };
}

// W3C Trace Context alone by default, unlike OpenTelemetry, whose default
// adds W3C Baggage: a service would otherwise forward the baggage of its
// callers to every system it calls.
function propagatorsOf(reader: Reader): PropagatorName[] {
  const names = reader.list('OTEL_PROPAGATORS');
  if (names === undefined) {
    return ['tracecontext'];
  }
  if (names.includes('none')) {
    return [];
  }
  const known = names.filter((name): name is PropagatorName => name === 'tracecontext' || name === 'baggage');
  for (const unknown of names.filter((name) => !known.includes(name as PropagatorName))) {
    reader.warnings.push(
      `OTEL_PROPAGATORS names ${unknown}, which is not a propagator of the engine: tracecontext, baggage or none`,
    );
  }
  return [...new Set(known)];
}

function batchOf(reader: Reader, prefix: 'OTEL_BSP' | 'OTEL_BLRP'): BatchSettings {
  const settings: BatchSettings = {};
  const scheduledDelayMillis = reader.integer(`${prefix}_SCHEDULE_DELAY`);
  const exportTimeoutMillis = reader.integer(`${prefix}_EXPORT_TIMEOUT`);
  const maxQueueSize = reader.integer(`${prefix}_MAX_QUEUE_SIZE`, 1);
  const maxExportBatchSize = reader.integer(`${prefix}_MAX_EXPORT_BATCH_SIZE`, 1);
  if (scheduledDelayMillis !== undefined) {
    settings.scheduledDelayMillis = scheduledDelayMillis;
  }
  if (exportTimeoutMillis !== undefined) {
    settings.exportTimeoutMillis = exportTimeoutMillis;
  }
  if (maxQueueSize !== undefined) {
    settings.maxQueueSize = maxQueueSize;
  }
  if (maxExportBatchSize !== undefined) {
    settings.maxExportBatchSize = maxExportBatchSize;
  }
  return settings;
}

// The limits of what a span or a log record keeps: the variables of the
// signal, else those of all signals, else the SDK's own.
function limitsOf(reader: Reader, signal: 'SPAN' | 'LOGRECORD') {
  const length =
    reader.integer(`OTEL_${signal}_ATTRIBUTE_VALUE_LENGTH_LIMIT`) ??
    reader.integer('OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT');
  const count = reader.integer(`OTEL_${signal}_ATTRIBUTE_COUNT_LIMIT`) ?? reader.integer('OTEL_ATTRIBUTE_COUNT_LIMIT');
  return {
    ...(length === undefined ? {} : { attributeValueLengthLimit: length }),
    ...(count === undefined ? {} : { attributeCountLimit: count }),
  };
}

/** Reads the engine's configuration from the environment. */
export function readConfiguration(env: Environment): Configuration {
  const reader = new Reader(env);
  const disabled = reader.boolean('OTEL_SDK_DISABLED');
  const exporters = {} as Record<Signal, ExporterName[]>;
  const protocols = {} as Record<Signal, Protocol>;
  const endpoints = {} as Record<Signal, string>;
  for (const signal of SIGNALS) {
    exporters[signal] = exportersOf(reader, signal);
    protocols[signal] = exporters[signal].includes('otlp') ? protocolOf(reader, signal) : 'http/protobuf';
    endpoints[signal] = endpointOf(reader, signal);
  }
  const sampler = samplerOf(reader);
  const propagators = propagatorsOf(reader);

  const metricInterval = reader.integer('OTEL_METRIC_EXPORT_INTERVAL', 1) ?? 60_000;
  // An export can't take longer than the interval between two, which the
  // SDK's reader refuses.
  const metricTimeout = Math.min(reader.integer('OTEL_METRIC_EXPORT_TIMEOUT', 1) ?? 30_000, metricInterval);
  const links = reader.integer('OTEL_SPAN_LINK_COUNT_LIMIT');

  return {
    disabled,
    exporters,
    protocols,
    endpoints,
    sampler,
    propagators,
    metricInterval,
    metricTimeout,
    spanBatch: batchOf(reader, 'OTEL_BSP'),
    logBatch: batchOf(reader, 'OTEL_BLRP'),
    spanLimits: { ...limitsOf(reader, 'SPAN'), ...(links === undefined ? {} : { linkCountLimit: links }) },
    logLimits: limitsOf(reader, 'LOGRECORD'),
    warnings: reader.warnings,
  };
}

/**
 * A URL as the record of the start may show it: without a user, a password
 * or a query, which may hold a secret. Anything that isn't a URL is shown as
 * it is, as the exporter's own warning about it shows it.
 */
export function shown(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    url.username = '';
    url.password = '';
    url.search = '';
    return url.toString();
  } catch {
    return endpoint;
  }
}
