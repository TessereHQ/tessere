import type { Session } from './ExecutionContext';
import { ScopeKey } from './ExecutionContext';

/**
 * A LogFactory produces a log event, or a promise of one, only when it is called. Pass one
 * instead of the event itself when building the event is costly and the level may be disabled.
 */
export type LogFactory = () => unknown;

/**
 * A LogInput is the event attached to a log message: any value, or a LogFactory that a logger
 * calls to produce it. Since a LogFactory is itself a value, the type is `unknown`; loggers
 * treat a function as a LogFactory.
 */
export type LogInput = unknown;

export enum LogLevel {
  TRACE = 10,
  DEBUG = 20,
  INFO = 30,
  WARN = 40,
  ERROR = 50,
  FATAL = 60,
}

/** A level as manifests and scripts write it (CORE-039, LOG-014). */
export type LogLevelName = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/** The level names, from the lowest level up. */
export const LOG_LEVEL_NAMES: readonly LogLevelName[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

/**
 * The level a name such as `info` or `WARN` stands for. An empty or missing
 * name stands for `INFO`, so that `LOG_LEVEL` can be left unset (LOG-013).
 *
 * @throws Error if the name is not a level.
 */
export function parseLogLevel(name: string | undefined): LogLevel {
  if (name === undefined || name.trim() === '') {
    return LogLevel.INFO;
  }
  const level = name.trim().toLowerCase();
  if (!(LOG_LEVEL_NAMES as readonly string[]).includes(level)) {
    throw new Error(`'${name}' is not a log level. Use one of: ${LOG_LEVEL_NAMES.join(', ')}`);
  }
  return LogLevel[level.toUpperCase() as keyof typeof LogLevel];
}

export interface ILogger {
  trace(message: string, event?: LogInput): void;
  debug(message: string, event?: LogInput): void;
  info(message: string, event?: LogInput): void;
  warn(message: string, event?: LogInput): void;
  error(message: string, event?: LogInput): void;
  fatal(message: string, event?: LogInput): void;
}

/** The two streams of the log (LOG-001). */
export type LogStream = 'system' | 'app';

/**
 * The minimum level of the app log for the code running now, which a
 * workflow's or a step's `logLevel` sets (LOG-014). The workflow sets it in
 * the execution context, and only the logger reads it. It is not written to
 * records.
 */
export const APP_LOG_LEVEL = new ScopeKey<LogLevel>('appLogLevel');

/**
 * One log record (LOG-003). Its fields have the names a layout reads them by,
 * and a sink writes it as it is when its stream has no layout (LOG-029).
 */
export type LogRecord = {
  /** ISO 8601, in UTC. */
  timestamp: string;
  level: keyof typeof LogLevel;
  stream: LogStream;
  message: string;
  event?: unknown;
  /** The id of the component that wrote the record, if known. */
  component?: string;
  /**
   * The session the record belongs to (LOG-006): its id, and beside it the
   * attributes its listener's session mapping gave, if any.
   */
  session?: Session;
  /**
   * The workflow the record belongs to, the step that was running, and the
   * position of the item a for-each step's run was for, if it was in one.
   */
  workflow?: { id: string; stepId?: string; index?: number };
  /**
   * The trace of the code that wrote the record, and the span that was
   * current in it, if one was (LOG-034).
   */
  trace?: { id: string; spanId: string; sampled: boolean };
};

/**
 * One record as a sink receives it (LOG-029, LOG-033): the record, and what
 * its stream's layout gave for it.
 */
export type LogEntry = {
  readonly record: LogRecord;
  /**
   * What the stream's layout gave for the record. For a stream without a
   * layout, it is the record itself, the same object as `record`, so that a
   * sink can tell the two apart. When the layout failed, it is the record
   * with `layoutFailed` (LOG-032).
   */
  readonly output: unknown;
  /**
   * Why the stream's layout failed for the record (LOG-032), which `output`
   * also holds. Undefined when it didn't, so that a sink can tell a layout
   * that failed from one that gives a field of that name.
   */
  readonly layoutFailed?: string | undefined;
};

/**
 * What a sink that keeps records holds and has dropped, which the logger
 * reports (LOG-037, LOG-039).
 */
export type LogSinkStats = {
  /**
   * The records it has taken and not delivered: waiting to be sent again,
   * waiting for their batch, or being sent.
   */
  readonly held: number;
  /**
   * The records it has dropped since it was created, by level: every record
   * it will not deliver, but for those it drops because it is turned off.
   * A level it has dropped none of may be left out.
   */
  readonly dropped: Readonly<Partial<Record<LogRecord['level'], number>>>;
};

/** Delivers log records to a destination (LOG-017). */
export interface ILogSink {
  /** Delivers a batch. Rejects if the delivery failed (LOG-019). */
  write(entries: readonly LogEntry[]): Promise<void>;
  /**
   * Delivers anything still held, before the process exits (LOG-012). The
   * logger gives it a signal that aborts at its deadline, after which the
   * sink should give up on what it holds, and count it as dropped.
   */
  flush(signal?: AbortSignal): Promise<void>;
  /**
   * What it holds and has dropped, for a sink that keeps records (LOG-037).
   * A sink that keeps none, such as the console's, has no `stats`.
   */
  stats?(): LogSinkStats;
}
