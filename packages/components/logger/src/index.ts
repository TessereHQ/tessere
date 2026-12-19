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
  LogSinkStats,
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
  /**
   * The most milliseconds `flush` waits for the sinks (LOG-012), as a number,
   * or as text, as `%env(NAME)%` gives it. Undefined or empty for 5000.
   */
  flushTimeout?: number | string | undefined;
};

// How long `flush` waits for the sinks, unless the settings say (LOG-012).
const FLUSH_TIMEOUT = 5_000;

// How often a sink's failures, and its drops, are reported at most (LOG-040).
const REPORT_INTERVAL = 60_000;

type Level = LogRecord['level'];

type Pending = {
  // The record, without its event.
  record: Omit<LogRecord, 'event'>;
  // The record's event, or a promise of it, from a LogFactory.
  event: unknown;
  // The execution's values when the record was written, which its layout
  // reads (LOG-029).
  values: ExecutionValues;
  // The sinks the record goes to, for a report on a sink (LOG-039), rather
  // than the sinks of its stream.
  only?: readonly ILogSink[];
};

// What the logger knows of a sink, for its reports (LOG-039, LOG-040).
type SinkState = {
  // Since when its deliveries fail, while they do.
  failingSince: number | undefined;
  // Whether a report said that it fails, since it began to.
  reported: boolean;
  // The deliveries that failed since the last report of them, and the error
  // of the last.
  failures: number;
  error: unknown;
  // When its failures, and its drops, were last reported.
  failedAt: number | undefined;
  droppedAt: number | undefined;
  // What it had dropped, by level, when that was last reported.
  dropped: LogSinkStats['dropped'];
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
  const { workflowId, stepId, index } = context.scope();
  if (workflowId !== undefined) {
    // What does not apply is left out, rather than written as undefined.
    fields.workflow = {
      id: workflowId,
      ...(stepId === undefined ? {} : { stepId }),
      ...(index === undefined ? {} : { index }),
    };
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

// The flush timeout of the settings, which a service definition may give as
// text, from an environment variable (LOG-012).
function timeoutOf(value: unknown): number {
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) {
    return FLUSH_TIMEOUT;
  }
  const timeout = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(timeout) || timeout < 0) {
    throw new Error(`The logger's flushTimeout is a number of milliseconds, not ${JSON.stringify(value)}`);
  }
  return timeout;
}

// A sink's name in the reports on it: its class's, since sinks have no ids
// (LOG-039).
function nameOf(sink: ILogSink): string {
  const name = (sink as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === 'string' && name !== '' && name !== 'Object' ? name : 'sink';
}

// What a sink dropped since its drops were last reported: how many, and how
// many of each level.
function dropsSince(
  now: LogSinkStats['dropped'],
  before: LogSinkStats['dropped'],
): { count: number; dropped: Partial<Record<Level, number>> } {
  const dropped: Partial<Record<Level, number>> = {};
  let count = 0;
  for (const [level, total] of Object.entries(now) as [Level, number | undefined][]) {
    const since = (total ?? 0) - (before[level] ?? 0);
    if (since > 0) {
      dropped[level] = since;
      count += since;
    }
  }
  return { count, dropped };
}

// Calls a sink, as a promise of its outcome, also if it throws.
function attempt(call: () => Promise<void>): Promise<void> {
  try {
    return Promise.resolve(call());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

// Whether `work` settles before `signal` aborts.
function before(work: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const abort = (): void => {
      resolve(false);
    };
    signal.addEventListener('abort', abort, { once: true });
    const done = (): void => {
      signal.removeEventListener('abort', abort);
      resolve(true);
    };
    work.then(done, done);
  });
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
 *
 * It reports on its sinks, since a sink never does (LOG-019): one that fails,
 * the records one drops, and one that delivers again, as system records to
 * the system log's other sinks, or on stderr (LOG-039, LOG-040).
 */
export class Logger implements ILogger, IEventSubscriber {
  private readonly level: LogLevel;
  private readonly context: IExecutionContext;
  private readonly sinks: readonly ILogSink[];
  private readonly systemLayout: LogLayout | undefined;
  private readonly defaultAppLayout: LogLayout | undefined;
  private readonly flushTimeout: number;
  private appLevel: LogLevel | undefined;
  private appSinks: readonly ILogSink[] | undefined;
  private appLayout: LogLayout | undefined;
  private pending: Pending[] = [];
  private scheduled = false;
  // Deliveries whose records are still being laid out, before the sinks have
  // them.
  private readonly preparing = new Set<Promise<void>>();
  // The writes of each sink that have not settled yet, which `flush` waits for.
  private readonly writes = new WeakMap<ILogSink, Set<Promise<void>>>();
  private readonly states = new WeakMap<ILogSink, SinkState>();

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
    this.flushTimeout = timeoutOf(resolved.flushTimeout);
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

  /**
   * Delivers the pending records, waits for the deliveries in flight, and
   * flushes every sink, then reports what the minute held back (LOG-040), for
   * 5 seconds at most, or the settings' `flushTimeout`, and no longer than
   * `signal` allows (LOG-012). Each sink's `flush` is given a signal that
   * aborts at that deadline. What the logger can't report by then, it writes
   * on stderr. The logger can be used again after it.
   */
  async flush(signal?: AbortSignal): Promise<void> {
    const timeout = new AbortController();
    const timer = setTimeout(() => {
      timeout.abort();
    }, this.flushTimeout);
    const deadline = signal === undefined ? timeout.signal : AbortSignal.any([signal, timeout.signal]);
    try {
      // First everything written so far, to every sink; then the reports of
      // what that round held back or found, to the sinks they go to.
      let sinks = this.allSinks();
      for (let round = 0; round < 2 && sinks.length > 0; round += 1) {
        const unfinished = await this.drain(sinks, deadline);
        if (deadline.aborted) {
          this.reportUnfinished(unfinished);
          return;
        }
        this.reportHeldBack();
        sinks = this.pendingSinks();
      }
    } finally {
      clearTimeout(timer);
    }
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

  private push(
    stream: LogStream,
    level: LogLevel,
    message: string,
    fields: ContextFields,
    event: unknown,
    values: ExecutionValues = this.context.values(),
    only?: readonly ILogSink[],
  ): void {
    this.pending.push({
      record: {
        timestamp: new Date().toISOString(),
        level: LogLevel[level] as LogRecord['level'],
        stream,
        message,
        ...fields,
      },
      event,
      values,
      ...(only === undefined ? {} : { only }),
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
  // written and the record as `log`, or the record itself, the same object,
  // without a layout (CORE-034). A layout that fails does not lose the
  // record, which is written as it is, with the error, which sinks are also
  // given on its own (LOG-032).
  private async layOut(record: LogRecord, values: ExecutionValues): Promise<Pick<LogEntry, 'output' | 'layoutFailed'>> {
    const layout = record.stream === 'system' ? this.systemLayout : (this.appLayout ?? this.defaultAppLayout);
    if (layout === undefined) {
      return { output: record };
    }
    const context: ExecutionValues = {
      config: values.config ?? {},
      session: values.session,
      workflow: values.workflow,
      vars: values.vars ?? {},
      log: record,
    };
    try {
      return { output: await evaluate(layout, context) };
    } catch (error) {
      const layoutFailed = messageOf(error);
      return { output: { ...record, layoutFailed }, layoutFailed };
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

  // The streams a sink delivers, which its reports name (LOG-039).
  private streamsOf(sink: ILogSink): LogStream[] {
    const streams: LogStream[] = [];
    if (this.sinks.includes(sink)) {
      streams.push('system');
    }
    if (this.sinksOf('app').includes(sink)) {
      streams.push('app');
    }
    return streams;
  }

  // The sinks the pending records go to.
  private pendingSinks(): ILogSink[] {
    const sinks = new Set<ILogSink>();
    for (const { record, only } of this.pending) {
      for (const sink of only ?? this.sinksOf(record.stream)) {
        sinks.add(sink);
      }
    }
    return [...sinks];
  }

  // Hands the pending records to the sinks. The returned promise settles once
  // they have them, not once they have delivered them, and never rejects.
  private deliver(): Promise<void> {
    const batch = this.pending;
    this.pending = [];
    this.scheduled = false;
    if (batch.length === 0) {
      return Promise.resolve();
    }
    const delivery = this.handOver(batch).catch((error: unknown) => {
      console.error('The log could not deliver records:', error);
    });
    this.preparing.add(delivery);
    void delivery.then(() => {
      this.preparing.delete(delivery);
    });
    return delivery;
  }

  // Lays the records out, and gives each sink one batch, with the records of
  // the streams it is a sink of, in the order they were written (LOG-009). A
  // failing sink must not affect the code that logged, nor the other sinks
  // (LOG-010): its outcome is only reported (LOG-039).
  private async handOver(batch: readonly Pending[]): Promise<void> {
    const entries = await Promise.all(
      batch.map(async ({ record, event, values, only }) => {
        const value: unknown = await Promise.resolve(event).catch((error: unknown) => ({
          logEventFailed: String(error),
        }));
        // Fields in the order of LOG-003: the event before the fields that tie
        // the record to the code that wrote it.
        const { timestamp, level, stream, message, ...fields } = record;
        const full: LogRecord =
          value === undefined ? record : { timestamp, level, stream, message, event: value, ...fields };
        const entry: LogEntry = { record: full, ...(await this.layOut(full, values)) };
        return { entry, sinks: only ?? this.sinksOf(full.stream) };
      }),
    );
    for (const sink of this.allSinks()) {
      const own = entries.filter(({ sinks }) => sinks.includes(sink)).map(({ entry }) => entry);
      if (own.length > 0) {
        const write = attempt(() => sink.write(own));
        this.track(sink, write);
      }
    }
  }

  // Keeps a sink's write until it settles, for `flush` to wait for, and
  // reports its outcome (LOG-039). A sink that sends batches of its own may
  // give every write that waits for the same request the same promise, whose
  // outcome is one delivery's.
  private track(sink: ILogSink, write: Promise<void>): void {
    let writes = this.writes.get(sink);
    if (writes === undefined) {
      writes = new Set();
      this.writes.set(sink, writes);
    }
    if (writes.has(write)) {
      return;
    }
    const own = writes;
    own.add(write);
    void this.settle(sink, write).then(() => {
      own.delete(write);
    });
  }

  // Hands over what is pending, once the deliveries in flight have handed
  // over theirs, so that a sink's flush sends it too, and waits for the sinks
  // to deliver it and flush, until the deadline. Gives the sinks that had not
  // finished by then.
  private async drain(sinks: readonly ILogSink[], deadline: AbortSignal): Promise<ILogSink[]> {
    const handedOver = this.deliver().then(() => Promise.all([...this.preparing]));
    if (!(await before(handedOver, deadline))) {
      return [...sinks];
    }
    const unfinished: ILogSink[] = [];
    await Promise.all(
      sinks.map(async (sink) => {
        const flush = attempt(() => sink.flush(deadline));
        const flushed = this.settle(sink, flush, false);
        if (!(await before(Promise.allSettled([...(this.writes.get(sink) ?? []), flushed]), deadline))) {
          unfinished.push(sink);
        }
      }),
    );
    return unfinished;
  }

  // The outcome of a sink's delivery, `write` or `flush`, which is reported
  // (LOG-039). A flush that succeeds says nothing of a sink that failed,
  // since a sink that holds nothing, as the console's, resolves it at once:
  // only a write that succeeds is a recovery. The returned promise never
  // rejects.
  private settle(sink: ILogSink, outcome: Promise<void>, recovers = true): Promise<void> {
    return outcome
      .then(
        () => {
          if (recovers) {
            this.delivered(sink);
          }
        },
        (error: unknown) => {
          this.failed(sink, error);
        },
      )
      .catch((error: unknown) => {
        console.error('The log could not report on a sink:', error);
      });
  }

  private stateOf(sink: ILogSink): SinkState {
    let state = this.states.get(sink);
    if (state === undefined) {
      state = {
        failingSince: undefined,
        reported: false,
        failures: 0,
        error: undefined,
        failedAt: undefined,
        droppedAt: undefined,
        dropped: {},
      };
      this.states.set(sink, state);
    }
    return state;
  }

  // What a sink holds and has dropped, if it keeps records (LOG-037).
  private statsOf(sink: ILogSink): LogSinkStats | undefined {
    try {
      return sink.stats?.();
    } catch {
      return undefined;
    }
  }

  private delivered(sink: ILogSink): void {
    const state = this.states.get(sink);
    if (state?.failingSince !== undefined) {
      if (state.reported) {
        this.report(sink, LogLevel.INFO, 'A log sink delivers records again', 'sink.recovered', {
          duration: Date.now() - state.failingSince,
          failures: state.failures,
        });
        state.failures = 0;
      }
      state.failingSince = undefined;
      state.reported = false;
    }
    this.reportDrops(sink, false);
  }

  private failed(sink: ILogSink, error: unknown): void {
    const state = this.stateOf(sink);
    const now = Date.now();
    if (state.failingSince === undefined) {
      state.failingSince = now;
      state.reported = false;
    } else if (error === state.error) {
      // The same failure again, as a sink gives it for a request that both
      // its writes and its flush waited for.
      return;
    }
    state.failures += 1;
    state.error = error;
    if (state.failedAt === undefined || now - state.failedAt >= REPORT_INTERVAL) {
      this.reportFailures(sink, state, now);
    }
    this.reportDrops(sink, false);
  }

  // Reports a sink's failures since the last report of them (LOG-039).
  private reportFailures(sink: ILogSink, state: SinkState, now: number): void {
    const held = this.statsOf(sink)?.held;
    this.report(sink, LogLevel.WARN, 'A log sink failed to deliver records', 'sink.failed', {
      error: messageOf(state.error),
      failures: state.failures,
      ...(held === undefined ? {} : { held }),
    });
    state.failures = 0;
    state.failedAt = now;
    state.reported = state.failingSince !== undefined;
  }

  // Reports what a sink dropped since the last report of it, unless that was
  // less than a minute ago, which `always` overrides (LOG-040).
  private reportDrops(sink: ILogSink, always: boolean): void {
    const stats = this.statsOf(sink);
    if (stats === undefined) {
      return;
    }
    const state = this.stateOf(sink);
    const { count, dropped } = dropsSince(stats.dropped, state.dropped);
    if (count === 0) {
      return;
    }
    const now = Date.now();
    if (!always && state.droppedAt !== undefined && now - state.droppedAt < REPORT_INTERVAL) {
      return;
    }
    this.report(sink, LogLevel.ERROR, 'A log sink dropped records', 'records.dropped', { count, dropped });
    state.dropped = { ...stats.dropped };
    state.droppedAt = now;
  }

  // Reports what the minute held back of every sink (LOG-040), as the log is
  // flushed.
  private reportHeldBack(): void {
    const now = Date.now();
    for (const sink of this.allSinks()) {
      const state = this.states.get(sink);
      if (state !== undefined && state.failures > 0) {
        this.reportFailures(sink, state, now);
      }
      this.reportDrops(sink, true);
    }
  }

  // A report on a sink (LOG-039): a system record that belongs to no
  // execution, for the system log's sinks but the one it is about and those
  // that fail, or on stderr if no sink is left. Its layout reads only the
  // service's config, which is the same in every execution.
  private report(
    subject: ILogSink,
    level: LogLevel,
    message: string,
    name: string,
    data: Record<string, unknown>,
  ): void {
    if (level < this.level) {
      return;
    }
    const event = { name, sink: nameOf(subject), streams: this.streamsOf(subject), ...data };
    const targets = this.sinks.filter((sink) => sink !== subject && this.states.get(sink)?.failingSince === undefined);
    if (targets.length === 0) {
      console.error(`${message}: ${JSON.stringify(event)}`);
      return;
    }
    this.push('system', level, message, {}, event, { config: this.context.values().config }, targets);
  }

  // At the deadline of a flush (LOG-012), what the logger can't report any
  // more goes to stderr: the sinks that hadn't finished, the records they
  // still held, and their failures and drops not yet reported.
  private reportUnfinished(unfinished: readonly ILogSink[]): void {
    for (const sink of this.allSinks()) {
      const state = this.stateOf(sink);
      const stats = this.statsOf(sink);
      const { count, dropped } = dropsSince(stats?.dropped ?? {}, state.dropped);
      const details = {
        ...(unfinished.includes(sink) ? { finished: false } : {}),
        ...(stats !== undefined && stats.held > 0 ? { held: stats.held } : {}),
        ...(state.failures > 0 ? { failures: state.failures, error: messageOf(state.error) } : {}),
        ...(count > 0 ? { count, dropped } : {}),
      };
      if (Object.keys(details).length === 0) {
        continue;
      }
      const about = { sink: nameOf(sink), streams: this.streamsOf(sink), ...details };
      console.error(
        `A log sink had not delivered everything by the deadline of the log's flush: ${JSON.stringify(about)}`,
      );
      state.failures = 0;
      if (stats !== undefined) {
        state.dropped = { ...stats.dropped };
      }
    }
  }
}

/** The logger the `Logger` block configures: one with an app log. */
export type AppLogTarget = Pick<Logger, 'configureAppLog'>;

/**
 * A script's `Logger` block (LOG-028): the sinks the app log is delivered to,
 * in its `Sinks` collection, and from which level. Building the block
 * configures the distribution's logger; the service only holds it.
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
