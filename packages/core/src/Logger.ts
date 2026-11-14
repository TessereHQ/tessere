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

/** The ids of the code running now, which its records belong to (LOG-006, OBS-002). */
export type LogContext = {
  /** The session: the handling of one incoming event, such as an HTTP request (LSN-007). */
  sessionId?: string;
  /** The id the session's event came in with, if its listener reads one (LSN-007). */
  correlationId?: string;
  workflowId?: string;
  /**
   * The step that is running. Undefined in a workflow that a step runs, until
   * one of its own steps runs.
   */
  stepId?: string | undefined;
  /**
   * The minimum level of the app log for the code running now, set by a
   * workflow's or a step's `logLevel` (LOG-014). It is not written to records.
   */
  logLevel?: LogLevel;
};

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
  /** The session the record belongs to, from the log context. */
  session?: { id: string; correlationId?: string };
  /** The workflow the record belongs to, and the step that was running. */
  workflow?: { id: string; stepId?: string };
};

/** Holds the log context across asynchronous calls (LOG-006, LOG-007). */
export interface ILogContextStore {
  /** The context of the code running now. */
  get(): LogContext;
  /** Runs `fn` with `context` added to the current context. */
  run<T>(context: LogContext, fn: () => T): T;
}

/** Delivers log records to a destination (LOG-017). */
export interface ILogSink {
  /** Delivers a batch. Rejects if the delivery failed (LOG-019). */
  write(records: readonly LogRecord[]): Promise<void>;
  /** Delivers anything still held, before the process exits (LOG-012). */
  flush(): Promise<void>;
}
