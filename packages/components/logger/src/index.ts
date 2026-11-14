import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  ComponentEvent,
  IEventSubscriber,
  ILogContextStore,
  ILogger,
  ILogSink,
  IResolver,
  LogContext,
  LogInput,
  LogRecord,
  LogStream,
} from '@tessere/core';
import { LogLevel, parseLogLevel } from '@tessere/core';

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

/** How a script configures its app log (LOG-028). */
export type AppLogSettings = {
  /** A level name, such as `info`. Undefined or empty for the system log's. */
  level?: string | undefined;
  /** Undefined for the system log's sinks. */
  sinks?: readonly ILogSink[] | undefined;
};

type Pending = {
  // The record, without its event.
  record: Omit<LogRecord, 'event'>;
  // The record's event, or a promise of it, from a LogFactory.
  event: unknown;
};

// The fields of a record that tie it to the code that wrote it (LOG-003).
type ContextFields = Pick<LogRecord, 'component' | 'session' | 'workflow'>;

// A record's session and workflow, from the log context (LOG-006), with the
// names a layout reads them by (LOG-029). The app log's level travels with the
// context (LOG-014), but is not part of a record.
function contextFields({ sessionId, correlationId, workflowId, stepId }: LogContext): ContextFields {
  const fields: ContextFields = {};
  if (sessionId !== undefined) {
    fields.session = correlationId === undefined ? { id: sessionId } : { id: sessionId, correlationId };
  }
  if (workflowId !== undefined) {
    fields.workflow = stepId === undefined ? { id: workflowId } : { id: workflowId, stepId };
  }
  return fields;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Builds log records and delivers them to sinks in batches, after the code
 * that wrote them has moved on (LOG-008, LOG-009).
 *
 * It writes both streams (LOG-001). System records come from its `ILogger`
 * methods. App records come from events: the distribution names the logger as
 * a subscriber (CORE-041), and each event at or above the app log's level
 * becomes one record (LOG-026). Until a script configures the app log, it goes
 * to the system log's sinks, from the system log's level (LOG-027).
 */
export class Logger implements ILogger, IEventSubscriber {
  private readonly level: LogLevel;
  private appLevel: LogLevel | undefined;
  private appSinks: readonly ILogSink[] | undefined;
  private pending: Pending[] = [];
  private scheduled = false;

  /**
   * @param level The system log's level name, such as `info`. Undefined or
   *   empty for info.
   * @param sinks The system log's sinks.
   * @throws Error if `level` is not a level.
   */
  constructor(
    level: string | undefined,
    private readonly contextStore: ILogContextStore,
    private readonly sinks: readonly ILogSink[],
  ) {
    // A service definition gives the arguments, so they are checked here,
    // where a mistake can be named.
    const given: unknown = level;
    if (given !== undefined && typeof given !== 'string') {
      const kind = Array.isArray(given) ? 'a list' : typeof given === 'object' ? 'an object' : `a ${typeof given}`;
      throw new Error(
        `The logger's arguments are its level, its log context and its sinks, and its level is the name of a level, such as 'info', not ${kind}`,
      );
    }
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

  /**
   * Configures the app log, as a script's `Logger` block does (LOG-028). What
   * the settings leave out follows the system log (LOG-027).
   *
   * @throws Error if `level` is not a level.
   */
  configureAppLog(settings: AppLogSettings): void {
    const { level, sinks } = settings;
    this.appLevel = level === undefined || level.trim() === '' ? undefined : parseLogLevel(level);
    this.appSinks = sinks;
  }

  /**
   * Writes an event as an app record, if it is at or above the level that
   * applies: the one a workflow or step sets for the code that emitted it
   * (LOG-014), else the app log's (LOG-028), else the system log's (LOG-027).
   */
  receive(event: ComponentEvent): void {
    const context = this.contextStore.get();
    const minimum = context.logLevel ?? this.appLevel ?? this.level;
    if (event.level < minimum) {
      return;
    }

    // The data is read now, so a LogFactory is called with the values of this
    // moment; a promise it returns is awaited on delivery (LOG-008).
    const { name, type } = event;
    const data = event.data;
    const of = (value: unknown): unknown => (value === undefined ? { name, type } : { name, type, data: value });
    const value =
      data instanceof Promise ? data.then(of, (error: unknown) => of({ logEventFailed: messageOf(error) })) : of(data);

    const fields = contextFields(context);
    const { component } = event;
    this.push('app', event.level, event.message, component === undefined ? fields : { component, ...fields }, value);
  }

  /** Delivers the pending records, then flushes every sink (LOG-012). */
  async flush(): Promise<void> {
    await this.deliver();
    await Promise.allSettled(this.allSinks().map((sink) => sink.flush()));
  }

  private write(level: LogLevel, message: string, input: LogInput): void {
    if (level < this.level) {
      return;
    }
    // The record is built now, with the context of the caller (LOG-008). A
    // LogFactory is called now too, but a promise it returns is awaited on
    // delivery.
    const event = typeof input === 'function' ? (input as () => unknown)() : input;
    this.push('system', level, message, contextFields(this.contextStore.get()), event);
  }

  private push(stream: LogStream, level: LogLevel, message: string, fields: ContextFields, event: unknown): void {
    this.pending.push({
      record: {
        timestamp: new Date().toISOString(),
        level: LogLevel[level] as LogRecord['level'],
        stream,
        message,
        ...fields,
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

  // The sinks of a stream. The app log uses the system log's until a script
  // gives its own (LOG-027).
  private sinksOf(stream: LogStream): readonly ILogSink[] {
    return stream === 'app' ? (this.appSinks ?? this.sinks) : this.sinks;
  }

  private allSinks(): ILogSink[] {
    return [...new Set([...this.sinks, ...(this.appSinks ?? [])])];
  }

  private async deliver(): Promise<void> {
    const batch = this.pending;
    this.pending = [];
    this.scheduled = false;
    if (batch.length === 0) {
      return;
    }
    const records = await Promise.all(
      batch.map(async ({ record, event }): Promise<LogRecord> => {
        const value: unknown = await Promise.resolve(event).catch((error: unknown) => ({
          logEventFailed: String(error),
        }));
        // Fields in the order of LOG-003: the event before the fields that tie
        // the record to the code that wrote it.
        const { timestamp, level, stream, message, ...fields } = record;
        return value === undefined ? record : { timestamp, level, stream, message, event: value, ...fields };
      }),
    );

    // Each sink gets one batch, with the records of the streams it is a sink
    // of, in the order they were written (LOG-009). A failing sink must not
    // affect the code that logged, nor the other sinks (LOG-010). It cannot log
    // through this logger (LOG-019), so it is reported on stderr.
    const deliveries = this.allSinks().map((sink) => {
      const own = records.filter((record) => this.sinksOf(record.stream).includes(sink));
      return own.length === 0 ? Promise.resolve() : sink.write(own);
    });
    const results = await Promise.allSettled(deliveries);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('A log sink failed to deliver records:', result.reason);
      }
    }
  }
}

/** The logger the `Logger` block configures: one with an app log. */
export type AppLogTarget = Pick<Logger, 'configureAppLog'>;

/**
 * A script's `Logger` block (LOG-028): the sinks the app log is delivered to,
 * in its `Sinks` collection, and from which level. Building the block
 * configures the distribution's logger; the project only holds it.
 */
export class AppLog {
  /**
   * @param level A level name, in any case. Undefined for the system log's.
   * @param layout The app log's layout (LOG-031), which is not implemented
   *   yet. Undefined for none.
   * @param sinks Undefined for the system log's.
   * @param logger The distribution's logger, `@Logger`.
   * @throws Error if `level` is not a level, a layout is given, or the logger
   *   has no app log.
   */
  constructor(
    private readonly level: string | undefined,
    layout: IResolver | undefined,
    private readonly sinks: readonly ILogSink[] | undefined,
    logger: AppLogTarget,
  ) {
    // Rather than write records in a shape other than the one asked for.
    if (layout !== undefined) {
      throw new Error("The app log's layout is not implemented yet (LOG-031)");
    }
    if (typeof (logger as Partial<AppLogTarget>).configureAppLog !== 'function') {
      throw new Error("The distribution's logger cannot configure an app log");
    }
    logger.configureAppLog({ level, sinks });
  }

  getLevel(): string | undefined {
    return this.level;
  }

  getSinks(): readonly ILogSink[] {
    return this.sinks ?? [];
  }
}
