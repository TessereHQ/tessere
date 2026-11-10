import { describe, expect, it } from '@jest/globals';
import type { ILogSink, LogRecord } from '@tessere/core';
import { LogLevel } from '@tessere/core';
import { LogContextStore, Logger, parseLogLevel } from '.';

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

describe('parseLogLevel', () => {
  it.each([
    [undefined, LogLevel.INFO],
    ['', LogLevel.INFO],
    ['debug', LogLevel.DEBUG],
    [' WARN ', LogLevel.WARN],
  ])('reads %j', (name, level) => {
    expect(parseLogLevel(name)).toBe(level);
  });

  it('rejects a name that is not a level', () => {
    expect(() => parseLogLevel('loud')).toThrow("'loud' is not a log level");
  });
});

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

  it('records the context of the code that logged', async () => {
    const sink = new MemorySink();
    const store = new LogContextStore();
    const logger = new Logger(undefined, store, [sink]);
    store.run({ executionId: 'e1' }, () => {
      store.run({ stepId: 's1' }, () => {
        logger.info('inside');
      });
    });
    logger.info('outside');
    await logger.flush();
    expect(sink.batches[0]?.map(({ context }) => context)).toEqual([
      { executionId: 'e1', stepId: 's1' },
      {},
    ]);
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
});
