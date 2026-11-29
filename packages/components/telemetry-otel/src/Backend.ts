import { SeverityNumber, type MeterProvider, type TextMapPropagator, type TracerProvider } from '@opentelemetry/api';

/**
 * A log record as the engine exports it, in OpenTelemetry's logs data model
 * (LOG-018): what `sink-otel` makes of a Tessere record.
 */
export type TelemetryLogRecord = {
  /** When it was written, in milliseconds since the epoch. */
  readonly timestamp: number;
  /** Its severity, as OpenTelemetry numbers them: from 1, the finest, to 24. */
  readonly severityNumber: number;
  /** Its level's name, such as `INFO`. */
  readonly severityText: string;
  readonly body: string;
  /** The name of the event it records, if it records one. */
  readonly eventName?: string | undefined;
  /**
   * Its attributes, whose values may be lists and objects, as the attributes
   * of OpenTelemetry's log records may. Undefined values are left out.
   */
  readonly attributes: Readonly<Record<string, unknown>>;
  /** The trace of the code that wrote it, and the span that was current in it. */
  readonly trace?: { readonly id: string; readonly spanId: string; readonly sampled: boolean } | undefined;
};

/** The attributes of a log record that have a value, as the engine exports them. */
export function definedAttributes(attributes: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) {
      kept[name] = value;
    }
  }
  return kept;
}

// OpenTelemetry's severities, by their numbers.
const SEVERITIES = new Map<number, SeverityNumber>(
  Object.values(SeverityNumber)
    .filter((value): value is SeverityNumber => typeof value === 'number')
    .map((value) => [value, value]),
);

/** OpenTelemetry's severity of a record's number: unspecified for a number that is none, from 1 to 24. */
export function severityOf(number: number): SeverityNumber {
  return SEVERITIES.get(number) ?? SeverityNumber.UNSPECIFIED;
}

/** What a log record is exported under: the instrumentation scope, as OpenTelemetry calls it. */
export type LogScope = { readonly name: string; readonly version?: string | undefined };

/**
 * What the engine records and exports through once it has started: an SDK of
 * its own, or, in library mode, the application's.
 */
export type Backend = {
  readonly tracerProvider: TracerProvider;
  readonly meterProvider: MeterProvider;
  readonly propagator: Pick<TextMapPropagator, 'inject' | 'extract'>;
  /** Whether `exportLogs` exports anything. */
  readonly logs: boolean;
  /** Exports log records, and settles when they are exported, or rejects if they couldn't be. */
  exportLogs(records: readonly TelemetryLogRecord[], scope: LogScope): Promise<void>;
  /** Exports what it still holds, and stops. */
  shutdown(): Promise<void>;
};
