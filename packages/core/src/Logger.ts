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

export interface ILoggerSink {
  log(logLevel: LogLevel, event: unknown, context?: string): void;
}
