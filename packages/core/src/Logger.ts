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

/** The ids of the code that wrote a record (LOG-006, OBS-002). */
export type LogContext = {
  traceId?: string;
  correlationId?: string;
  executionId?: string;
  workflowId?: string;
  stepId?: string;
  /** The id of the component that wrote the record. */
  component?: string;
};

/** One log record (LOG-003). */
export type LogRecord = {
  /** ISO 8601, in UTC. */
  timestamp: string;
  level: keyof typeof LogLevel;
  stream: LogStream;
  message: string;
  event?: unknown;
  context: LogContext;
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
