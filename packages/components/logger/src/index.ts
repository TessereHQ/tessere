import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  ILogContextStore,
  ILogger,
  ILogSink,
  LogContext,
  LogInput,
  LogRecord,
  LogStream,
} from '@tessere/core';
import { LogLevel } from '@tessere/core';

type LevelName = keyof typeof LogLevel;

const LEVEL_NAMES = Object.keys(LogLevel).filter((key) =>
  Number.isNaN(Number(key)),
) as LevelName[];

/**
 * The level a name such as `info` or `WARN` stands for. An empty or missing
 * name stands for `INFO`, so that `LOG_LEVEL` can be left unset (LOG-013).
 *
 * @throws Error if the name is not a level.
 */
export function parseLogLevel(name: string | undefined): LogLevel {
  if (name === undefined || name.trim() === '') return LogLevel.INFO;
  const level = name.trim().toUpperCase();
  if (!LEVEL_NAMES.includes(level as LevelName)) {
    throw new Error(
      `'${name}' is not a log level. Use one of: ${LEVEL_NAMES.join(', ').toLowerCase()}`,
    );
  }
  return LogLevel[level as LevelName];
}

/** Holds the log context across asynchronous calls (LOG-006, LOG-007). */
export class LogContextStore implements ILogContextStore {
  private readonly storage = new AsyncLocalStorage<LogContext>();

  get(): LogContext {
    return this.storage.getStore() ?? {};
  }

  run<T>(context: LogContext, fn: () => T): T {
    return this.storage.run({ ...this.get(), ...context }, fn);
  }
}

/**
 * Builds log records and delivers them to sinks in batches, after the code
 * that wrote them has moved on (LOG-008, LOG-009). It writes the system
 * stream; the app stream is not implemented yet.
 */
export class Logger implements ILogger {
  private readonly level: LogLevel;
  private pending: { record: LogRecord; event: unknown }[] = [];
  private scheduled = false;
  private readonly stream: LogStream = 'system';

  /**
   * @param level A level name, such as `info`. Undefined or empty for info.
   * @throws Error if `level` is not a level.
   */
  constructor(
    level: string | undefined,
    private readonly contextStore: ILogContextStore,
    private readonly sinks: readonly ILogSink[],
  ) {
    this.level = parseLogLevel(level);
  }

  trace(message: string, event?: LogInput): void {
    this.write(LogLevel.TRACE, message, event);
  }

  debug(message: string, event?: LogInput): void {
    this.write(LogLevel.DEBUG, message, event);
  }

  info(message: string, event?: LogInput): void {
    this.write(LogLevel.INFO, message, event);
  }

  warn(message: string, event?: LogInput): void {
    this.write(LogLevel.WARN, message, event);
  }

  error(message: string, event?: LogInput): void {
    this.write(LogLevel.ERROR, message, event);
  }

  fatal(message: string, event?: LogInput): void {
    this.write(LogLevel.FATAL, message, event);
  }

  /** Delivers the pending records, then flushes every sink (LOG-012). */
  async flush(): Promise<void> {
    await this.deliver();
    await Promise.allSettled(this.sinks.map((sink) => sink.flush()));
  }

  private write(level: LogLevel, message: string, input: LogInput): void {
    if (level < this.level) return;
    // The record is built now, with the context of the caller (LOG-008). A
    // LogFactory is called now too, but a promise it returns is awaited on
    // delivery.
    const event =
      typeof input === 'function' ? (input as () => unknown)() : input;
    this.pending.push({
      record: {
        timestamp: new Date().toISOString(),
        level: LogLevel[level] as LevelName,
        stream: this.stream,
        message,
        context: this.contextStore.get(),
      },
      event,
    });
    if (!this.scheduled) {
      this.scheduled = true;
      setImmediate(() => {
        void this.deliver();
      });
    }
  }

  private async deliver(): Promise<void> {
    const batch = this.pending;
    this.pending = [];
    this.scheduled = false;
    if (batch.length === 0) return;
    const records = await Promise.all(
      batch.map(async ({ record, event }) => {
        const value: unknown = await Promise.resolve(event).catch(
          (error: unknown) => ({ logEventFailed: String(error) }),
        );
        // Fields in the order of LOG-003.
        const { context, ...rest } = record;
        return value === undefined
          ? record
          : { ...rest, event: value, context };
      }),
    );
    // A failing sink must not affect the code that logged, nor the other sinks
    // (LOG-010). It cannot log through this logger (LOG-019), so it is reported
    // on stderr.
    const results = await Promise.allSettled(
      this.sinks.map((sink) => sink.write(records)),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('A log sink failed to deliver records:', result.reason);
      }
    }
  }
}
