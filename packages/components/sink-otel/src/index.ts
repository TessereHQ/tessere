import { inspect } from 'node:util';
import type { ILogSink, LogEntry, LogRecord } from '@tessere/core';
import type { LogDisposition, LogScope, TelemetryLogRecord } from '@tessere/telemetry-otel';

/** What the sink exports through: the OpenTelemetry engine of `@tessere/telemetry-otel`. */
export type LogExporter = {
  readonly logs: LogDisposition;
  exportLogs(records: readonly TelemetryLogRecord[], scope: LogScope): Promise<void>;
};

// What the records are exported under, as OpenTelemetry's scope.
const SCOPE: LogScope = { name: '@tessere/sink-otel' };

// The most records the sink keeps to send later: those written before the
// service started, and those of batches that failed (LOG-011). Beyond it,
// the oldest are dropped.
const LIMIT = 2048;

// The severity numbers of OpenTelemetry's logs data model, the first of the
// four each level has.
const SEVERITY: Readonly<Record<LogRecord['level'], number>> = {
  TRACE: 1,
  DEBUG: 5,
  INFO: 9,
  WARN: 13,
  ERROR: 17,
  FATAL: 21,
};

function isExporter(value: unknown): value is LogExporter {
  return (
    typeof value === 'object' &&
    value !== null &&
    'logs' in value &&
    typeof (value as { exportLogs?: unknown }).exportLogs === 'function'
  );
}

// The event of an app record, which names it (LOG-023), says which type of
// component emitted it, and may hold its data.
function appEvent(record: LogRecord): { name: string; type: unknown; data?: unknown } | undefined {
  const { event } = record;
  if (record.stream !== 'app' || typeof event !== 'object' || event === null) {
    return undefined;
  }
  const { name } = event as { name?: unknown };
  return typeof name === 'string' ? (event as { name: string; type: unknown; data?: unknown }) : undefined;
}

// A value as JSON writes it, which is what the record's other sinks show:
// dates as strings, and no undefined, functions or symbols, with a BigInt
// as its digits. A value JSON can't write at all, such as one that holds
// itself, is written as Node.js shows it.
function jsonOf(value: unknown): unknown {
  // JSON writes nothing for these.
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  try {
    const text = JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item));
    return JSON.parse(text) as unknown;
  } catch {
    return inspect(value, { depth: 4, breakLength: Infinity });
  }
}

/**
 * A Tessere record as an OpenTelemetry log record (LOG-018): its level as a
 * severity, its message as the body, its event's name, its trace, and what
 * ties it to the code that wrote it as attributes.
 */
export function toTelemetry(record: LogRecord): TelemetryLogRecord {
  const event = appEvent(record);
  return {
    timestamp: Date.parse(record.timestamp),
    severityNumber: SEVERITY[record.level],
    severityText: record.level,
    body: record.message,
    eventName: event?.name,
    attributes: {
      'tessere.log.stream': record.stream,
      'tessere.component.id': record.component,
      'tessere.event.type': typeof event?.type === 'string' ? event.type : undefined,
      'tessere.session.id': record.session?.id,
      'tessere.workflow.id': record.workflow?.id,
      'tessere.step.id': record.workflow?.stepId,
      'tessere.event.data': jsonOf(event === undefined ? record.event : event.data),
    },
    trace: record.trace,
  };
}

/**
 * Delivers log records as OpenTelemetry log records, through the
 * distribution's OpenTelemetry engine, which exports them over OTLP with the
 * service's resource, as `OTEL_LOGS_EXPORTER` and the other variables of
 * OpenTelemetry say. It exports each batch the logger gives it, and `write`
 * settles with the export's outcome (LOG-019). It keeps the records written
 * before the service starts, and those of a batch that failed, within a
 * limit, and sends them with the next batch (LOG-011). While telemetry or
 * its logs are off, it drops every record.
 */
export class OpenTelemetrySink implements ILogSink {
  private held: TelemetryLogRecord[] = [];
  private readonly telemetry: LogExporter;

  /**
   * @param telemetry The distribution's engine, `@Telemetry`.
   * @param description What the sink is for.
   * @param enabled False to drop every record.
   * @throws Error if `telemetry` is not the engine of `@tessere/telemetry-otel`.
   */
  constructor(
    telemetry: LogExporter,
    readonly description?: string,
    private readonly enabled = true,
  ) {
    if (!isExporter(telemetry)) {
      throw new Error(
        "The OpenTelemetry sink exports through the OpenTelemetry engine of '@tessere/telemetry-otel', which the distribution gives as @Telemetry",
      );
    }
    this.telemetry = telemetry;
  }

  async write(entries: readonly LogEntry[]): Promise<void> {
    if (!this.enabled) {
      return;
    }
    const disposition = this.telemetry.logs;
    if (disposition === 'dropped') {
      this.held = [];
      return;
    }
    this.hold(entries.map(({ record }) => toTelemetry(record)));
    if (disposition === 'exported') {
      await this.send();
    }
  }

  async flush(): Promise<void> {
    try {
      if (this.telemetry.logs === 'exported' && this.held.length > 0) {
        await this.send();
      }
    } finally {
      // What is left can't be sent any more.
      this.held = [];
    }
  }

  // Keeps records to send, dropping the oldest beyond the limit.
  private hold(records: readonly TelemetryLogRecord[], before = false): void {
    const held = before ? [...records, ...this.held] : [...this.held, ...records];
    this.held = held.length > LIMIT ? held.slice(held.length - LIMIT) : held;
  }

  // Sends what is held, and keeps it again if the export fails.
  private async send(): Promise<void> {
    const batch = this.held;
    this.held = [];
    try {
      await this.telemetry.exportLogs(batch, SCOPE);
    } catch (error) {
      this.hold(batch, true);
      throw error;
    }
  }
}
