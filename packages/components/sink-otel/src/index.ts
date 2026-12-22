import { inspect } from 'node:util';
import type { ILogSink, LogEntry, LogRecord, LogSinkStats, Session, SessionTelemetry } from '@tessere/core';
import type { BatchSettings, LogDisposition, LogScope, TelemetryLogRecord } from '@tessere/telemetry-otel';

/** What the sink exports through: the OpenTelemetry engine of `@tessere/telemetry-otel`. */
export type LogExporter = {
  readonly logs: LogDisposition;
  /**
   * How to batch, as `OTEL_BLRP_*` said when the engine started (TOTEL-020).
   * Undefined for OpenTelemetry's defaults.
   */
  readonly logBatch?: BatchSettings | undefined;
  exportLogs(records: readonly TelemetryLogRecord[], scope: LogScope): Promise<void>;
  /**
   * The attributes of a session for its records, as its spans carry them
   * (SOTEL-001): with the script's secrets masked, cut and capped, written
   * once for each session. Without it, a record carries the session's id
   * alone.
   */
  sessionTelemetry?(session: Session): SessionTelemetry;
};

// What the records are exported under, as OpenTelemetry's scope.
const SCOPE: LogScope = { name: '@tessere/sink-otel' };

// OpenTelemetry's defaults for batching log records, which `OTEL_BLRP_*`
// change (SOTEL-002): the most records the sink holds (LOG-011), the most
// one export sends, and how long the oldest record it holds waits for a
// batch to fill, in milliseconds.
const MAX_QUEUE_SIZE = 2048;
const MAX_EXPORT_BATCH_SIZE = 512;
const SCHEDULE_DELAY = 1000;

// How long the sink waits to export again after an export failed, at first
// and at most, in milliseconds: twice as long after each failure in a row
// (SOTEL-003).
const FIRST_RETRY = 1000;
const LAST_RETRY = 30_000;

type Level = LogRecord['level'];

// The levels from the lowest up: the order in which the sink drops records
// beyond its limit (LOG-036).
const LEVELS: readonly Level[] = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'];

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

// The names of the attributes the sink gives every record itself
// (SOTEL-001), which a layout's field can't replace, even for a record that
// has no value for one, and `layoutFailed`, which only a layout that failed
// gives (SOTEL-008). Those of a session, `tessere.session.<name>` and
// `tessere.session_dropped`, are the sink's too.
const OWN: ReadonlySet<string> = new Set([
  'tessere.log.stream',
  'tessere.component.id',
  'tessere.event.type',
  'tessere.session.id',
  'tessere.session_dropped',
  'tessere.workflow.id',
  'tessere.step.id',
  'tessere.step.index',
  'tessere.event.data',
  'layoutFailed',
]);

// What the names of a session's values start with (SOTEL-001).
const SESSION = 'tessere.session.';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The attributes that what a record's layout gave adds (SOTEL-008): each
// top-level field of an object, under its own name, as JSON writes it, and
// for a layout that failed, only why. The record itself, which a stream
// without a layout gives, and anything but an object add nothing.
function laidOutAttributes(
  record: LogRecord,
  laidOut: Pick<LogEntry, 'output' | 'layoutFailed'> | undefined,
): Record<string, unknown> {
  if (laidOut === undefined) {
    return {};
  }
  if (laidOut.layoutFailed !== undefined) {
    return { layoutFailed: laidOut.layoutFailed };
  }
  const { output } = laidOut;
  if (output === record || !isObject(output)) {
    return {};
  }
  const attributes: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(output)) {
    if (OWN.has(name) || name.startsWith(SESSION)) {
      continue;
    }
    const json = jsonOf(value);
    if (json !== undefined) {
      attributes[name] = json;
    }
  }
  return attributes;
}

// The attributes of a record's session (SOTEL-001): its id and values, as
// the engine wrote them, and how many of its values were left out.
function sessionAttributes(session: SessionTelemetry | undefined): Record<string, unknown> {
  if (session === undefined) {
    return {};
  }
  const { attributes, dropped } = session;
  return dropped.length === 0 ? { ...attributes } : { ...attributes, 'tessere.session_dropped': dropped.length };
}

/**
 * A Tessere record as an OpenTelemetry log record (LOG-018): its level as a
 * severity, its message as the body, its event's name, its trace, and what
 * ties it to the code that wrote it as attributes (SOTEL-001). With what its
 * stream's layout gave for it, the fields of that are attributes too
 * (SOTEL-008). With its session's attributes, as the engine writes them for
 * the record's session, its values are attributes too, and the number left
 * out, as `tessere.session_dropped`; without them, only its id.
 */
export function toTelemetry(
  record: LogRecord,
  laidOut?: Pick<LogEntry, 'output' | 'layoutFailed'>,
  session?: SessionTelemetry,
): TelemetryLogRecord {
  const event = appEvent(record);
  return {
    timestamp: Date.parse(record.timestamp),
    severityNumber: SEVERITY[record.level],
    severityText: record.level,
    body: record.message,
    eventName: event?.name,
    attributes: {
      ...laidOutAttributes(record, laidOut),
      ...sessionAttributes(session),
      'tessere.log.stream': record.stream,
      'tessere.component.id': record.component,
      'tessere.event.type': typeof event?.type === 'string' ? event.type : undefined,
      'tessere.session.id': record.session?.id,
      'tessere.workflow.id': record.workflow?.id,
      'tessere.step.id': record.workflow?.stepId,
      'tessere.step.index': record.workflow?.index,
      'tessere.event.data': jsonOf(event === undefined ? record.event : event.data),
    },
    trace: record.trace,
  };
}

// A record the sink holds: as it exports it, with its level, and when it was
// given.
type Held = { readonly record: TelemetryLogRecord; readonly level: Level; readonly at: number };

// An export in flight: its records, and whether a flush gave up on them, so
// that they are dropped, not kept, if it fails (SOTEL-005).
type Sending = { readonly records: readonly Held[]; abandoned: boolean };

// The writes that wait for the next export, which settles them all with one
// promise (SOTEL-002), so that the logger counts its outcome once.
type Waiting = {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
};

function waiting(): Waiting {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolved, rejected) => {
    resolve = resolved;
    reject = rejected;
  });
  return { promise, resolve, reject };
}

// How long the sink waits to export again after failures in a row (SOTEL-003).
function retryAfter(failures: number): number {
  return Math.min(FIRST_RETRY * 2 ** (failures - 1), LAST_RETRY);
}

// The outcome of an export, true if it succeeded, or undefined if the signal
// aborts first.
function outcomeOf(exporting: Promise<boolean>, signal: AbortSignal | undefined): Promise<boolean | undefined> {
  if (signal === undefined) {
    return exporting;
  }
  if (signal.aborted) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const abort = (): void => {
      resolve(undefined);
    };
    signal.addEventListener('abort', abort, { once: true });
    void exporting.then((succeeded) => {
      signal.removeEventListener('abort', abort);
      resolve(succeeded);
    });
  });
}

/**
 * Delivers log records as OpenTelemetry log records, through the
 * distribution's OpenTelemetry engine, which exports them over OTLP with the
 * service's resource, as `OTEL_LOGS_EXPORTER` and the other variables of
 * OpenTelemetry say.
 *
 * It exports batches of its own, as OpenTelemetry's batch processor does:
 * when it holds a full batch, or when the oldest record it holds has waited
 * a delay, with one export at a time (SOTEL-002). It keeps the records
 * written before the service starts, and those of an export that failed,
 * which it exports again after a wait that doubles with each failure in a
 * row (SOTEL-003). It holds no more than its limit, beyond which it drops
 * the newest record of the lowest level (LOG-036), and gives the logger what
 * it holds and has dropped (SOTEL-007). While telemetry or its logs are off,
 * it drops every record (SOTEL-004).
 */
export class OpenTelemetrySink implements ILogSink {
  private readonly telemetry: LogExporter;
  // The records waiting to be exported, the oldest first, and how many of
  // each level.
  private queue: Held[] = [];
  private readonly levels = new Map<Level, number>();
  private sending: Sending | undefined;
  // The outcome of the export in flight, true if it succeeded.
  private exporting: Promise<boolean> | undefined;
  private next: Waiting | undefined;
  // The records dropped since the sink was created, by level (LOG-037).
  private readonly dropped: Partial<Record<Level, number>> = {};
  // The exports that failed in a row, when the last did, and its error.
  private failures = 0;
  private failedAt = 0;
  private error: unknown;
  private timer: NodeJS.Timeout | undefined;
  private timerAt = 0;
  private flushes = 0;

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

  /**
   * Holds the records, to export with the next batch, and settles with the
   * outcome of the next export (SOTEL-002). Every write that waits for the
   * same export is given the same promise. It resolves at once while the
   * engine hasn't started, or exports nothing.
   */
  write(entries: readonly LogEntry[]): Promise<void> {
    if (!this.enabled) {
      return Promise.resolve();
    }
    const disposition = this.telemetry.logs;
    if (disposition === 'dropped') {
      this.discard();
      return Promise.resolve();
    }
    const now = Date.now();
    for (const entry of entries) {
      const { record } = entry;
      this.hold({ record: toTelemetry(record, entry, this.sessionOf(record)), level: record.level, at: now });
    }
    if (disposition === 'waiting' || this.queue.length === 0) {
      this.schedule();
      return Promise.resolve();
    }
    this.next ??= waiting();
    const { promise } = this.next;
    this.schedule();
    return promise;
  }

  /**
   * Exports what the sink holds, after the export in flight, one batch after
   * another, until it has exported everything, an export fails, or `signal`
   * aborts (SOTEL-005). It keeps nothing after it, and counts as dropped
   * what it didn't export, unless the engine never started.
   *
   * @throws Error if an export failed.
   */
  async flush(signal?: AbortSignal): Promise<void> {
    if (!this.enabled) {
      return;
    }
    if (this.telemetry.logs !== 'exported') {
      this.discard();
      return;
    }
    this.flushes += 1;
    this.stopTimer();
    // At the deadline, what waits is dropped at once, so that the logger's
    // report counts it, and the export in flight is given up on.
    const abandon = (): void => {
      if (this.sending !== undefined) {
        this.sending.abandoned = true;
      }
      this.dropQueue();
    };
    if (signal?.aborted === true) {
      abandon();
    }
    signal?.addEventListener('abort', abandon, { once: true });
    let failed = false;
    try {
      while (signal?.aborted !== true) {
        const exporting = this.exporting ?? (this.queue.length > 0 ? this.export() : undefined);
        if (exporting === undefined) {
          break;
        }
        if ((await outcomeOf(exporting, signal)) === false) {
          failed = true;
          break;
        }
      }
    } finally {
      signal?.removeEventListener('abort', abandon);
      this.flushes -= 1;
      this.dropQueue();
      const next = this.next;
      this.next = undefined;
      if (failed) {
        next?.reject(this.error);
      } else {
        next?.resolve();
      }
    }
    if (failed) {
      throw this.error instanceof Error ? this.error : new Error(String(this.error));
    }
  }

  /** What the sink holds, those being exported among them, and what it has dropped (SOTEL-007). */
  stats(): LogSinkStats {
    return { held: this.queue.length + (this.sending?.records.length ?? 0), dropped: { ...this.dropped } };
  }

  // The attributes of a record's session, as the engine writes them, once for
  // each session (SOTEL-001). Undefined for a record without a session, and
  // for an engine that can't write them, which leaves the session's id alone.
  private sessionOf(record: LogRecord): SessionTelemetry | undefined {
    const { session } = record;
    return session === undefined ? undefined : this.telemetry.sessionTelemetry?.(session);
  }

  // Holds a record, within the limit (LOG-011).
  private hold(held: Held): void {
    this.queue.push(held);
    this.levels.set(held.level, (this.levels.get(held.level) ?? 0) + 1);
    this.trim();
  }

  // Drops records beyond the limit, counting those being exported: of those
  // waiting, the newest record of the lowest level (LOG-036).
  private trim(): void {
    const limit = this.telemetry.logBatch?.maxQueueSize ?? MAX_QUEUE_SIZE;
    const sending = this.sending?.records.length ?? 0;
    while (this.queue.length > 0 && this.queue.length + sending > limit) {
      const lowest = LEVELS.find((level) => (this.levels.get(level) ?? 0) > 0);
      const index = this.queue.findLastIndex(({ level }) => level === lowest);
      const [dropped] = index < 0 ? [] : this.queue.splice(index, 1);
      if (dropped === undefined) {
        return;
      }
      this.uncount(dropped.level);
      this.count(dropped.level);
    }
  }

  // Counts a record as dropped (LOG-037).
  private count(level: Level): void {
    this.dropped[level] = (this.dropped[level] ?? 0) + 1;
  }

  private uncount(level: Level): void {
    this.levels.set(level, (this.levels.get(level) ?? 1) - 1);
  }

  // Drops the records waiting, and counts them (LOG-037).
  private dropQueue(): void {
    for (const { level } of this.queue) {
      this.count(level);
    }
    this.queue = [];
    this.levels.clear();
  }

  // Drops what the sink holds, without counting it, since telemetry is off,
  // or the engine never started (SOTEL-004, SOTEL-005).
  private discard(): void {
    this.stopTimer();
    this.queue = [];
    this.levels.clear();
    const next = this.next;
    this.next = undefined;
    next?.resolve();
  }

  // Exports the oldest records once a batch is full, or once the oldest has
  // waited the delay, and after a failure once the wait for a retry is over,
  // one export at a time (SOTEL-002, SOTEL-003). Otherwise it sets the timer
  // for it, which keeps no process running. Until the engine starts, the
  // timer checks every delay whether it has.
  private schedule(): void {
    if (this.flushes > 0 || this.sending !== undefined) {
      return;
    }
    const disposition = this.telemetry.logs;
    if (disposition === 'dropped') {
      this.discard();
      return;
    }
    const [oldest] = this.queue;
    if (oldest === undefined) {
      this.stopTimer();
      return;
    }
    const now = Date.now();
    const settings = this.telemetry.logBatch;
    const delay = settings?.scheduledDelayMillis ?? SCHEDULE_DELAY;
    let at: number;
    if (disposition === 'waiting') {
      at = this.timer === undefined ? now + delay : this.timerAt;
    } else if (this.failures > 0) {
      at = this.failedAt + retryAfter(this.failures);
    } else {
      at = this.queue.length >= this.batchSize() ? now : oldest.at + delay;
    }
    if (at <= now && disposition === 'exported') {
      void this.export();
      return;
    }
    if (this.timer !== undefined && this.timerAt === at) {
      return;
    }
    this.stopTimer();
    this.timerAt = at;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.schedule();
      },
      Math.max(at - now, 0),
    );
    this.timer.unref();
  }

  private stopTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  // The most records of one export, no more than the sink holds.
  private batchSize(): number {
    const settings = this.telemetry.logBatch;
    return Math.min(settings?.maxExportBatchSize ?? MAX_EXPORT_BATCH_SIZE, settings?.maxQueueSize ?? MAX_QUEUE_SIZE);
  }

  // Exports the oldest batch, and settles the writes that wait for it. Gives
  // whether it succeeded, and never rejects.
  private export(): Promise<boolean> {
    this.stopTimer();
    const records = this.queue.splice(0, this.batchSize());
    for (const { level } of records) {
      this.uncount(level);
    }
    const next = this.next;
    this.next = undefined;
    const sending: Sending = { records, abandoned: false };
    const batch = records.map(({ record }) => record);
    // Called on the next tick, so that an engine that throws rejects.
    const exporting = Promise.resolve()
      .then(() => this.telemetry.exportLogs(batch, SCOPE))
      .then(
        () => this.exported(next),
        (error: unknown) => this.failed(sending, next, error),
      );
    this.sending = sending;
    this.exporting = exporting;
    return exporting;
  }

  private exported(next: Waiting | undefined): boolean {
    this.sending = undefined;
    this.exporting = undefined;
    this.failures = 0;
    next?.resolve();
    this.schedule();
    return true;
  }

  // An export failed: its records wait again, first, to be exported after a
  // while, unless a flush gave up on them, which drops them (SOTEL-003,
  // SOTEL-005).
  private failed(sending: Sending, next: Waiting | undefined, error: unknown): boolean {
    this.sending = undefined;
    this.exporting = undefined;
    this.failures += 1;
    this.failedAt = Date.now();
    this.error = error;
    if (sending.abandoned) {
      for (const { level } of sending.records) {
        this.count(level);
      }
    } else {
      this.queue = [...sending.records, ...this.queue];
      for (const { level } of sending.records) {
        this.levels.set(level, (this.levels.get(level) ?? 0) + 1);
      }
      this.trim();
    }
    next?.reject(error);
    this.schedule();
    return false;
  }
}
