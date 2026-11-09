import type { ILogger, ILoggerSink, LogFactory, LogInput } from '@tessere/core';
import { LogLevel } from '@tessere/core';

export class Logger implements ILogger {
  protected logLevel: LogLevel;
  protected sinks: ILoggerSink[];
  protected context: string;

  public constructor(logLevel: LogLevel, sinks: ILoggerSink[], context = '') {
    this.logLevel = logLevel;
    this.sinks = sinks;
    this.context = context;
  }

  public trace(message: string, event?: LogInput): void {
    this.sink(LogLevel.TRACE, message, event);
  }

  public debug(message: string, event?: LogInput): void {
    this.sink(LogLevel.DEBUG, message, event);
  }

  public info(message: string, event?: LogInput): void {
    this.sink(LogLevel.INFO, message, event);
  }

  public warn(message: string, event?: LogInput): void {
    this.sink(LogLevel.WARN, message, event);
  }

  public error(message: string, event?: LogInput): void {
    this.sink(LogLevel.ERROR, message, event);
  }

  public fatal(message: string, event?: LogInput): void {
    this.sink(LogLevel.FATAL, message, event);
  }

  /**
   * Defers logging to the lowest priority using setImmediate.
   *
   * Design rationale:
   * - Methods return void (synchronous API) for fire-and-forget pattern
   * - setImmediate() defers execution to after I/O events (lowest priority)
   * - Async function fn() is called without await, further deferring work
   * - Promise chain handles sink distribution without blocking caller
   * - Errors are caught and logged to prevent unhandled rejections
   *
   * This ensures logging never blocks application logic while still
   * executing the async log preparation functions when the event loop is idle.
   */
  protected sink(logLevel: LogLevel, message: string, event?: LogInput): void {
    if (logLevel < this.logLevel) {
      return;
    }

    // Use setImmediate for lowest priority deferral (executes after I/O events)
    setImmediate(() => {
      Promise.resolve(
        typeof event === 'function' ? (event as LogFactory)() : event,
      )
        .then((resolvedEvent) => {
          const logEvent = { message, event: resolvedEvent };
          this.sinks.forEach((sink) => {
            try {
              if (this.context) {
                sink.log(logLevel, logEvent, this.context);
              } else {
                sink.log(logLevel, logEvent);
              }
            } catch (err) {
              console.error('[Logger] Sink failed:', err);
            }
          });
        })
        .catch((err: unknown) => {
          console.error('[Logger] Failed to log event:', err);
        });
    });
  }
}
