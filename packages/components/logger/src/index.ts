import type {
  ComponentEvent,
  ExecutionValues,
  IEventSubscriber,
  IExecutionContext,
  ILogger,
  ILogSink,
  IResolver,
  LogEntry,
  LogInput,
  LogRecord,
  LogStream,
} from '@tessere/core';
import { APP_LOG_LEVEL, LogLevel, parseLogLevel } from '@tessere/core';

/**
 * What a sink writes for each record of a stream (LOG-029): an object whose
 * values are data or resolvers, at any depth, as a service definition gives
 * it, or one resolver that gives the object, as a script's `Logger` block
 * does. Its expressions read `log`, `session`, `workflow`, `vars` and
 * `config`.
 */
export type LogLayout = IResolver | Readonly<Record<string, unknown>>;

/** How a script configures its app log (LOG-028). */
export type AppLogSettings = {
  /** A level name, such as `info`. Undefined or empty for the system log's. */
  level?: string | undefined;
  /** Undefined for the system log's sinks. */
  sinks?: readonly ILogSink[] | undefined;
  /** Undefined for the distribution's app layout (LOG-031). */
  layout?: LogLayout | undefined;
};

/**
 * The logger's settings, as a distribution's service definition gives them
 * (LOG-013, LOG-030).
 */
export type LoggerOptions = {
  /** The execution context, `$context`. */
  context: IExecutionContext;
  system: {
    /** A level name, such as `info`. Undefined or empty for info. */
    level?: string | undefined;
    sinks: readonly ILogSink[];
    /** Undefined to write the records as they are. */
    layout?: LogLayout | undefined;
  };
  /** The app log's default layout, which a script's `Logger` block can replace. */
  app?: { layout?: LogLayout | undefined } | undefined;
};

type Pending = {
  // The record, without its event.
  record: Omit<LogRecord, 'event'>;
  // The record's event, or a promise of it, from a LogFactory.
  event: unknown;
  // The execution's values when the record was written, which its layout
  // reads (LOG-029).
  values: ExecutionValues;
};

function isResolver(value: unknown): value is IResolver {
  return typeof value === 'object' && value !== null && typeof (value as Partial<IResolver>).resolve === 'function';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A layout's value for a record: each resolver evaluated, and each field whose
// value is undefined, and each object that is left empty, left out (LOG-029).
async function evaluate(layout: unknown, context: ExecutionValues): Promise<unknown> {
  const value = isResolver(layout) ? await layout.resolve(context) : layout;
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => evaluate(item, context)));
  }
  if (!isRecord(value)) {
    return value;
  }
  const entries: [string, unknown][] = [];
  for (const [key, field] of Object.entries(value)) {
    const evaluated = await evaluate(field, context);
    if (evaluated === undefined || (isRecord(evaluated) && Object.keys(evaluated).length === 0)) {
      continue;
    }
    entries.push([key, evaluated]);
  }
  return Object.fromEntries(entries);
}

// The fields of a record that tie it to the code that wrote it (LOG-003).
type ContextFields = Pick<LogRecord, 'component' | 'session' | 'workflow' | 'trace'>;

// A record's session and workflow, from the session context of the code that
// writes it (LOG-006), and its trace and span, if one is current (LOG-034),
// with the names a layout reads them by (LOG-029).
function contextFields(context: IExecutionContext): ContextFields {
  const fields: ContextFields = {};
  const session = context.session();
  if (session !== undefined) {
    fields.session = session;
  }
  const { workflowId, stepId } = context.scope();
  if (workflowId !== undefined) {
    fields.workflow = stepId === undefined ? { id: workflowId } : { id: workflowId, stepId };
  }
  const trace = context.trace();
  if (trace !== undefined) {
    fields.trace = { id: trace.traceId, spanId: trace.spanId, sampled: trace.sampled };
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
  private readonly context: IExecutionContext;
  private readonly sinks: readonly ILogSink[];
  private readonly systemLayout: LogLayout | undefined;
  private readonly defaultAppLayout: LogLayout | undefined;
  private appLevel: LogLevel | undefined;
  private appSinks: readonly ILogSink[] | undefined;
  private appLayout: LogLayout | undefined;
  private pending: Pending[] = [];
  private scheduled = false;

  /**
   * Takes its settings as one object, with the layouts of the streams
   * (`LoggerOptions`), or as its system log's level, the execution context and
   * the system log's sinks, without layouts.
   *
   * @param settings The settings, or the system log's level name, such as
   *   `info`, undefined or empty for info.
   * @param context The execution context, `$context`, which ties each record
   *   to the session, workflow and step of the code that wrote it (LOG-006).
   *   Only with a level.
   * @param sinks The system log's sinks. Only with a level.
   * @throws Error if the level is not a level, or the settings are not as
   *   described.
   */
  constructor(settings: LoggerOptions | string | undefined, context?: IExecutionContext, sinks?: readonly ILogSink[]) {
    // A service definition gives the arguments, so they are checked here,
    // where a mistake can be named.
    const options = isRecord(settings) ? settings : undefined;
    const given: unknown = settings;
    if (options === undefined && given !== undefined && typeof given !== 'string') {
      const kind = Array.isArray(given) ? 'a list' : `a ${typeof given}`;
      throw new Error(
        `The logger's arguments are its settings, or its level, its execution context and its sinks, and its level is the name of a level, such as 'info', not ${kind}`,
      );
    }
    const resolved: Partial<LoggerOptions> = options ?? {
      ...(context === undefined ? {} : { context }),
      system: { level: settings as string | undefined, sinks: sinks ?? [] },
    };
    if (resolved.context === undefined || !Array.isArray(resolved.system?.sinks)) {
      throw new Error("The logger's settings need its execution context, as context, and its system log's sinks");
    }
    this.context = resolved.context;
    this.sinks = resolved.system.sinks;
    this.systemLayout = resolved.system.layout;
    this.defaultAppLayout = resolved.app?.layout;
    this.level = parseLogLevel(resolved.system.level);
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
    const { level, sinks, layout } = settings;
    this.appLevel = level === undefined || level.trim() === '' ? undefined : parseLogLevel(level);
    this.appSinks = sinks;
    this.appLayout = layout;
  }

  /**
   * Writes an event as an app record, if it is at or above the level that
   * applies: the one a workflow or step sets for the code that emitted it
   * (LOG-014), else the app log's (LOG-028), else the system log's (LOG-027).
   */
  receive(event: ComponentEvent): void {
    const minimum = this.context.get(APP_LOG_LEVEL) ?? this.appLevel ?? this.level;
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

    const fields = contextFields(this.context);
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
    this.push('system', level, message, contextFields(this.context), event);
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
      values: this.context.values(),
    });
    if (!this.scheduled) {
      this.scheduled = true;
      setImmediate(() => {
        void this.deliver();
      });
    }
  }

  // What a sink writes for a record (LOG-029): what its stream's layout gives,
  // evaluated with the execution's values of the moment the record was
  // written and the record as `log`, or the record itself without a layout.
  // A layout that fails does not lose the record, which is written as it is,
  // with the error (LOG-032).
  private async layOut(record: LogRecord, values: ExecutionValues): Promise<unknown> {
    const layout = record.stream === 'system' ? this.systemLayout : (this.appLayout ?? this.defaultAppLayout);
    if (layout === undefined) {
      return record;
    }
    const context: ExecutionValues = {
      config: values.config ?? {},
      session: values.session,
      workflow: values.workflow,
      vars: values.vars ?? {},
      log: record,
    };
    try {
      return await evaluate(layout, context);
    } catch (error) {
      return { ...record, layoutFailed: messageOf(error) };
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
      batch.map(async ({ record, event, values }): Promise<LogEntry> => {
        const value: unknown = await Promise.resolve(event).catch((error: unknown) => ({
          logEventFailed: String(error),
        }));
        // Fields in the order of LOG-003: the event before the fields that tie
        // the record to the code that wrote it.
        const { timestamp, level, stream, message, ...fields } = record;
        const full: LogRecord =
          value === undefined ? record : { timestamp, level, stream, message, event: value, ...fields };
        return { record: full, output: await this.layOut(full, values) };
      }),
    );

    // Each sink gets one batch, with the records of the streams it is a sink
    // of, in the order they were written (LOG-009). A failing sink must not
    // affect the code that logged, nor the other sinks (LOG-010). It cannot log
    // through this logger (LOG-019), so it is reported on stderr.
    const deliveries = this.allSinks().map((sink) => {
      const own = records.filter(({ record }) => this.sinksOf(record.stream).includes(sink));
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
   * @param layout The app log's layout (LOG-031), which replaces the
   *   distribution's. Undefined for the distribution's.
   * @param sinks Undefined for the system log's.
   * @param logger The distribution's logger, `@Logger`.
   * @throws Error if `level` is not a level, or the logger has no app log.
   */
  constructor(
    private readonly level: string | undefined,
    layout: IResolver | undefined,
    private readonly sinks: readonly ILogSink[] | undefined,
    logger: AppLogTarget,
  ) {
    if (typeof (logger as Partial<AppLogTarget>).configureAppLog !== 'function') {
      throw new Error("The distribution's logger cannot configure an app log");
    }
    logger.configureAppLog({ level, sinks, layout });
  }

  getLevel(): string | undefined {
    return this.level;
  }

  getSinks(): readonly ILogSink[] {
    return this.sinks ?? [];
  }
}
