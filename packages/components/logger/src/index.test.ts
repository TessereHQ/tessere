import { describe, expect, it } from '@jest/globals';
import type { ComponentEvent, ILogSink, LogRecord } from '@tessere/core';
import { LogLevel } from '@tessere/core';
import { AppLog, LogContextStore, Logger } from '.';

class MemorySink implements ILogSink {
  readonly batches: LogRecord[][] = [];
  flushed = 0;

  write(records: readonly LogRecord[]): Promise<void> {
    this.batches.push([...records]);
    return Promise.resolve();
  }

  flush(): Promise<void> {
    this.flushed += 1;
    return Promise.resolve();
  }
}

function event(level: LogLevel, data?: unknown, overrides: Partial<ComponentEvent> = {}): ComponentEvent {
  return {
    name: 'request.completed',
    type: 'HttpListener',
    component: 'api',
    level,
    message: 'The request was answered',
    data,
    ...overrides,
  };
}

// The fields of each record a sink received, in one list per batch.
function summary(sink: MemorySink): Pick<LogRecord, 'level' | 'stream' | 'message'>[][] {
  return sink.batches.map((batch) => batch.map(({ level, stream, message }) => ({ level, stream, message })));
}

describe('Logger', () => {
  it('delivers records later, in one batch, from the level up', async () => {
    const sink = new MemorySink();
    const logger = new Logger('info', new LogContextStore(), [sink]);
    logger.debug('hidden');
    logger.info('one', { a: 1 });
    logger.warn('two');
    expect(sink.batches).toEqual([]);
    await logger.flush();
    expect(sink.batches).toHaveLength(1);
    expect(
      sink.batches[0]?.map(({ level, stream, message, event }) => ({
        level,
        stream,
        message,
        event,
      })),
    ).toEqual([
      { level: 'INFO', stream: 'system', message: 'one', event: { a: 1 } },
      { level: 'WARN', stream: 'system', message: 'two', event: undefined },
    ]);
    expect(sink.flushed).toBe(1);
  });

  it('names a level that is not a name', () => {
    const map = { system: { level: 'info' } } as unknown as string;
    expect(() => new Logger(map, new LogContextStore(), [])).toThrow(
      "The logger's arguments are its level, its log context and its sinks, and its level is the name of a level, such as 'info', not an object",
    );
  });

  it('records the session and the workflow of the code that logged, as a layout names them', async () => {
    const sink = new MemorySink();
    const store = new LogContextStore();
    const logger = new Logger(undefined, store, [sink]);
    store.run({ sessionId: 's1', correlationId: 'c1' }, () => {
      store.run({ workflowId: 'w' }, () => {
        logger.info('in the workflow');
        store.run({ stepId: 'a' }, () => {
          logger.info('in a step');
        });
      });
    });
    logger.info('outside');
    await logger.flush();
    const records = sink.batches[0] ?? [];
    expect(records.map(({ session, workflow }) => [session, workflow])).toEqual([
      [{ id: 's1', correlationId: 'c1' }, { id: 'w' }],
      [
        { id: 's1', correlationId: 'c1' },
        { id: 'w', stepId: 'a' },
      ],
      [undefined, undefined],
    ]);
    // What does not apply is left out, rather than written as undefined.
    expect(Object.keys(records[0]?.workflow ?? {})).toEqual(['id']);
    expect(Object.keys(records[2] ?? {})).toEqual(['timestamp', 'level', 'stream', 'message']);
  });

  it('calls a log factory, and awaits the promise it returns', async () => {
    const sink = new MemorySink();
    const logger = new Logger('info', new LogContextStore(), [sink]);
    logger.info('lazy', () => Promise.resolve({ built: true }));
    await logger.flush();
    expect(sink.batches[0]?.[0]?.event).toEqual({ built: true });
  });

  it('keeps delivering to other sinks when one fails', async () => {
    const good = new MemorySink();
    const bad: ILogSink = {
      write: () => Promise.reject(new Error('down')),
      flush: () => Promise.resolve(),
    };
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      const logger = new Logger('info', new LogContextStore(), [bad, good]);
      logger.info('still delivered');
      await logger.flush();
    } finally {
      console.error = original;
    }
    expect(good.batches).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  describe('app log', () => {
    it('writes events as app records, with the system log until a script configures one', async () => {
      const sink = new MemorySink();
      const store = new LogContextStore();
      const logger = new Logger('info', store, [sink]);
      logger.receive(event(LogLevel.DEBUG));
      logger.info('The service started');
      store.run({ sessionId: 's1', workflowId: 'w', stepId: 'a' }, () => {
        logger.receive(event(LogLevel.INFO, { statusCode: 200 }));
      });
      await logger.flush();
      expect(sink.batches).toHaveLength(1);
      expect(sink.batches[0]?.[0]?.stream).toBe('system');
      const { timestamp, ...record } = sink.batches[0]?.[1] ?? { timestamp: '' };
      expect(timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(record).toEqual({
        level: 'INFO',
        stream: 'app',
        message: 'The request was answered',
        event: { name: 'request.completed', type: 'HttpListener', data: { statusCode: 200 } },
        component: 'api',
        session: { id: 's1' },
        workflow: { id: 'w', stepId: 'a' },
      });
      // Fields in the order of LOG-003.
      expect(Object.keys(sink.batches[0]?.[1] ?? {})).toEqual([
        'timestamp',
        'level',
        'stream',
        'message',
        'event',
        'component',
        'session',
        'workflow',
      ]);
    });

    it('leaves data out of an event that has none', async () => {
      const sink = new MemorySink();
      const logger = new Logger('info', new LogContextStore(), [sink]);
      logger.receive(event(LogLevel.INFO));
      await logger.flush();
      expect(sink.batches[0]?.[0]?.event).toEqual({ name: 'request.completed', type: 'HttpListener' });
    });

    it('reads the data only for an event it writes, and awaits a promise of it', async () => {
      const sink = new MemorySink();
      const logger = new Logger('info', new LogContextStore(), [sink]);
      let reads = 0;
      const lazy = (level: LogLevel, data: unknown): ComponentEvent => ({
        ...event(level),
        get data() {
          reads += 1;
          return data;
        },
      });
      logger.receive(lazy(LogLevel.DEBUG, 'hidden'));
      logger.receive(lazy(LogLevel.INFO, Promise.resolve({ built: true })));
      logger.receive(lazy(LogLevel.INFO, Promise.reject(new Error('no data'))));
      await logger.flush();
      expect(reads).toBe(2);
      expect(sink.batches[0]?.map(({ event }) => event)).toEqual([
        { name: 'request.completed', type: 'HttpListener', data: { built: true } },
        { name: 'request.completed', type: 'HttpListener', data: { logEventFailed: 'no data' } },
      ]);
    });

    it('delivers app records to the sinks and from the level a script configures', async () => {
      const system = new MemorySink();
      const app = new MemorySink();
      const logger = new Logger('warn', new LogContextStore(), [system]);
      new AppLog('DEBUG', undefined, [app], logger);
      logger.info('hidden');
      logger.warn('system');
      logger.receive(event(LogLevel.TRACE));
      logger.receive(event(LogLevel.DEBUG));
      await logger.flush();
      expect(summary(system)).toEqual([[{ level: 'WARN', stream: 'system', message: 'system' }]]);
      expect(summary(app)).toEqual([[{ level: 'DEBUG', stream: 'app', message: 'The request was answered' }]]);
      expect(app.flushed).toBe(1);
    });

    it("keeps the system log's sinks or level for what a script leaves out", async () => {
      const system = new MemorySink();
      const app = new MemorySink();
      const logger = new Logger('info', new LogContextStore(), [system]);
      // A level, without sinks: the system log's sinks.
      logger.configureAppLog({ level: 'debug' });
      logger.receive(event(LogLevel.DEBUG));
      await logger.flush();
      // Sinks, without a level: the system log's level.
      logger.configureAppLog({ level: '', sinks: [app] });
      logger.receive(event(LogLevel.DEBUG));
      logger.receive(event(LogLevel.INFO));
      await logger.flush();
      expect(summary(system)).toEqual([[{ level: 'DEBUG', stream: 'app', message: 'The request was answered' }]]);
      expect(summary(app)).toEqual([[{ level: 'INFO', stream: 'app', message: 'The request was answered' }]]);
    });

    it('applies the level the log context sets, without writing it to records', async () => {
      const sink = new MemorySink();
      const store = new LogContextStore();
      const logger = new Logger('info', store, [sink]);
      store.run({ workflowId: 'w', logLevel: LogLevel.DEBUG }, () => {
        logger.receive(event(LogLevel.DEBUG, undefined, { name: 'step.started' }));
        // The system log keeps its own level.
        logger.debug('hidden');
        store.run({ stepId: 's', logLevel: LogLevel.ERROR }, () => {
          logger.receive(event(LogLevel.WARN, undefined, { name: 'step.failed' }));
        });
      });
      await logger.flush();
      const records = sink.batches.flat();
      expect(records.map(({ event, workflow }) => [(event as { name: string }).name, workflow])).toEqual([
        ['step.started', { id: 'w' }],
      ]);
      expect(JSON.stringify(records)).not.toContain('logLevel');
    });

    it('rejects a level that is not one', () => {
      const logger = new Logger('info', new LogContextStore(), []);
      expect(() => new AppLog('loud', undefined, undefined, logger)).toThrow("'loud' is not a log level");
    });

    it('needs a logger that has an app log', () => {
      expect(() => new AppLog('info', undefined, undefined, {} as Logger)).toThrow('cannot configure an app log');
    });

    it('refuses a layout, which is not implemented yet', () => {
      const logger = new Logger('info', new LogContextStore(), []);
      const layout = { resolve: () => Promise.resolve({}) };
      expect(() => new AppLog('info', layout, undefined, logger)).toThrow(
        "The app log's layout is not implemented yet",
      );
    });
  });
});
