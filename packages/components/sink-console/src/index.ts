import type { ILogger, ILoggerSink, Event } from '@tessere/core';
import { LogLevel, AppEvent } from '@tessere/core';

interface LogEntry {
  message: string;
  event?: unknown;
}

export class ConsoleSink implements ILoggerSink {
  private space?: number;

  constructor(space?: number) {
    this.space = space ?? 0;
  }

  public log(logLevel: LogLevel, event: unknown, context = ''): void {
    const e = event as LogEntry;
    const m = `${context ? `${context}:` : ''}[${LogLevel[logLevel]}] "${e.message}"`;
    if (e.event) {
      console.log(m, JSON.stringify(e.event, null, this.space));
    } else {
      console.log(m);
    }
  }
}

export interface ISuperLogger {
  sys(): ILogger;
  app(): ILogger;
}

export class SuperLogger implements ISuperLogger {
  protected sysLogger: ILogger;
  protected appLogger: ILogger;

  constructor(sysLogger: ILogger, appLogger: ILogger) {
    this.sysLogger = sysLogger;
    this.appLogger = appLogger;
  }

  public sys(): ILogger {
    return this.sysLogger;
  }

  public app(): ILogger {
    return this.appLogger;
  }
}

const logMethods: Record<LogLevel, keyof ILogger> = {
  [LogLevel.TRACE]: 'trace',
  [LogLevel.DEBUG]: 'debug',
  [LogLevel.INFO]: 'info',
  [LogLevel.WARN]: 'warn',
  [LogLevel.ERROR]: 'error',
  [LogLevel.FATAL]: 'fatal',
};

/**
 * Creates an event dispatcher listener that writes application events to the app
 * logger and all other events to the sys logger, at the event's log level.
 */
export function createLogListener(
  logger: ISuperLogger,
): (event: Event) => void {
  return (event: Event): void => {
    const target = event instanceof AppEvent ? logger.app() : logger.sys();

    target[logMethods[event.logLevel]](event.namespace, event.data);
  };
}
