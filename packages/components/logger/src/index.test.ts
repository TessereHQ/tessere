import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type {
  IResolver,
  ComponentEvent,
  ILogSink,
  ExecutionScope,
  ExecutionValues,
  IExecutionContext,
  LogEntry,
  LogRecord,
  LogSinkStats,
  ScopeKey,
  Session,
  TraceIds,
} from '@tessere/core';
import { APP_LOG_LEVEL, LogLevel, RecordingTelemetry } from '@tessere/core';
import type { AppLogTarget } from '.';
import { AppLog, Logger } from '.';

type Frame = { session?: Session; scope: ExecutionScope; values: ReadonlyMap<ScopeKey<unknown>, unknown> };

// An execution context as the runtime's, on AsyncLocalStorage, whose
// executions the tests start with session ids of their own, and whose trace
// is that of the telemetry it is given.
class Sessions implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<Frame>();

  constructor(private readonly telemetry?: RecordingTelemetry) {}

  session(): Session | undefined {
    return this.frame().session;
  }

  values(): ExecutionValues {
    return { config: {}, session: this.frame().session };
  }

  scope(): ExecutionScope {
    return this.frame().scope;
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.frame().values.get(key) as T | undefined;
  }

  trace(): TraceIds | undefined {
    return this.telemetry?.current();
  }

  within<T>(scope: ExecutionScope, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, scope: { ...frame.scope, ...scope } }, fn);
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, values: new Map(frame.values).set(key, value) }, fn);
  }

  start<T>(id: string, attributes: Record<string, unknown>, fn: () => T): T {
    return this.storage.run({ session: { id, ...attributes }, scope: {}, values: new Map() }, fn);
  }

  private frame(): Frame {
    return this.storage.getStore() ?? { scope: {}, values: new Map() };
  }
}

class MemorySink implements ILogSink {
  readonly batches: LogRecord[][] = [];
  flushed = 0;

  readonly outputs: unknown[][] = [];

  readonly entries: LogEntry[] = [];

  write(entries: readonly LogEntry[]): Promise<void> {
    this.batches.push(entries.map(({ record }) => record));
    this.outputs.push(entries.map(({ output }) => output));
    this.entries.push(...entries);
    return Promise.resolve();
  }

  flush(): Promise<void> {
    this.flushed += 1;
    return Promise.resolve();
  }
}

// A sink whose deliveries fail while `down` holds what the error says, with
// a new error each time.
class FlakySink extends MemorySink {
  down: string | undefined;

  override write(entries: readonly LogEntry[]): Promise<void> {
    return this.down === undefined ? super.write(entries) : Promise.reject(new Error(this.down));
  }
}

// A flaky sink that keeps records, and says what it holds and has dropped.
class KeepingSink extends FlakySink {
  held = 0;
  dropped: LogSinkStats['dropped'] = {};

  stats(): LogSinkStats {
    return { held: this.held, dropped: this.dropped };
  }
}

// A sink that never settles, and keeps the signal of its flush.
class HangingSink implements ILogSink {
  signal: AbortSignal | undefined;

  write(): Promise<void> {
    return new Promise(() => undefined);
  }

  flush(signal?: AbortSignal): Promise<void> {
    this.signal = signal;
    return new Promise(() => undefined);
  }

  stats(): LogSinkStats {
    return { held: 4, dropped: { DEBUG: 2 } };
  }
}

// Lets the logger deliver what is pending, and the sinks settle.
async function delivered(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// The level and event of each report on a sink that a sink received.
function reports(sink: MemorySink): Pick<LogRecord, 'level' | 'event'>[] {
  return sink.batches
    .flat()
    .filter(({ stream }) => stream === 'system')
    .map(({ level, event }) => ({ level, event }));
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
    const logger = new Logger('info', new Sessions(), [sink]);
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

  it('writes a record at each level', async () => {
    const sink = new MemorySink();
    const logger = new Logger('trace', new Sessions(), [sink]);
    logger.trace('a');
    logger.debug('b');
    logger.info('c');
    logger.warn('d');
    logger.error('e');
    logger.fatal('f');
    await logger.flush();
    expect(sink.batches.flat().map(({ level }) => level)).toEqual(['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']);
  });

  it('names a level that is not a name, and settings that miss what it needs', () => {
    const list = ['info'] as unknown as string;
    expect(() => new Logger(list, new Sessions(), [])).toThrow(
      "The logger's arguments are its settings, or its level, its execution context and its sinks, and its level is the name of a level, such as 'info', not a list",
    );
    const settings = { system: { level: 'info' } } as unknown as string;
    expect(() => new Logger(settings)).toThrow(
      "The logger's settings need its execution context, as context, and its system log's sinks",
    );
    expect(() => new Logger('info')).toThrow("The logger's settings need its execution context");
  });

  it('records the session and the workflow of the code that logged, as a layout names them', async () => {
    const sink = new MemorySink();
    const sessions = new Sessions();
    const logger = new Logger(undefined, sessions, [sink]);
    sessions.start('s1', { tenant: 'acme' }, () => {
      sessions.within({ workflowId: 'w' }, () => {
        logger.info('in the workflow');
        sessions.within({ stepId: 'a' }, () => {
          logger.info('in a step');
        });
        // The run of a for-each step for an item.
        sessions.within({ stepId: 'b', index: 0 }, () => {
          logger.info('in a run');
        });
      });
    });
    sessions.start('s2', {}, () => {
      logger.info('in a session without attributes');
    });
    logger.info('outside');
    await logger.flush();
    const records = sink.batches[0] ?? [];
    expect(records.map(({ session, workflow }) => [session, workflow])).toEqual([
      [{ id: 's1', tenant: 'acme' }, { id: 'w' }],
      [
        { id: 's1', tenant: 'acme' },
        { id: 'w', stepId: 'a' },
      ],
      [
        { id: 's1', tenant: 'acme' },
        { id: 'w', stepId: 'b', index: 0 },
      ],
      [{ id: 's2' }, undefined],
      [undefined, undefined],
    ]);
    // What does not apply is left out, rather than written as undefined.
    expect(Object.keys(records[0]?.workflow ?? {})).toEqual(['id']);
    expect(Object.keys(records[3]?.session ?? {})).toEqual(['id']);
    expect(Object.keys(records[4] ?? {})).toEqual(['timestamp', 'level', 'stream', 'message']);
  });

  it('records the trace and span of the code that logged, if one is current (LOG-034)', async () => {
    const sink = new MemorySink();
    const telemetry = new RecordingTelemetry();
    const logger = new Logger(undefined, new Sessions(telemetry), [sink]);
    logger.info('outside');
    await telemetry.handle('Workflow', 'order').span('workflow order', {}, async () => {
      logger.info('in the workflow');
      await telemetry.handle('ConnectorStep', 'stock').span('step stock', {}, () => {
        logger.info('in a step');
      });
    });
    // The records are delivered later, and keep the spans they were written in.
    await logger.flush();
    const [outside, inWorkflow, inStep] = sink.batches.flat();
    const [workflow, step] = telemetry.spans;
    expect(Object.keys(outside ?? {})).not.toContain('trace');
    expect(inWorkflow?.trace).toEqual({ id: workflow?.traceId, spanId: workflow?.spanId, sampled: true });
    expect(inStep?.trace).toEqual({ id: workflow?.traceId, spanId: step?.spanId, sampled: true });
  });

  it('gives a layout the trace of a record as log.trace', async () => {
    const sink = new MemorySink();
    const telemetry = new RecordingTelemetry();
    const logger = new Logger({
      context: new Sessions(telemetry),
      system: {
        sinks: [sink],
        layout: {
          trace: { id: resolver(({ log }) => (log as LogRecord).trace?.id) },
          span: { id: resolver(({ log }) => (log as LogRecord).trace?.spanId) },
        },
      },
    });
    await telemetry.handle('Workflow').span('work', {}, () => {
      logger.info('traced');
    });
    await logger.flush();
    const [span] = telemetry.spans;
    expect(sink.outputs.flat()).toEqual([{ trace: { id: span?.traceId }, span: { id: span?.spanId } }]);
  });

  it('calls a log factory, and awaits the promise it returns', async () => {
    const sink = new MemorySink();
    const logger = new Logger('info', new Sessions(), [sink]);
    logger.info('lazy', () => Promise.resolve({ built: true }));
    await logger.flush();
    expect(sink.batches[0]?.[0]?.event).toEqual({ built: true });
  });

  it('keeps delivering to other sinks when one fails, and reports it to them', async () => {
    const good = new MemorySink();
    const bad: ILogSink = {
      write: () => Promise.reject(new Error('down')),
      flush: () => Promise.resolve(),
    };
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const logger = new Logger('info', new Sessions(), [bad, good]);
    logger.info('still delivered');
    await logger.flush();

    expect(summary(good)).toEqual([
      [{ level: 'INFO', stream: 'system', message: 'still delivered' }],
      [{ level: 'WARN', stream: 'system', message: 'A log sink failed to deliver records' }],
    ]);
    expect(errors).not.toHaveBeenCalled();
  });

  describe('reports on its sinks', () => {
    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    // Fake clocks, with the turns of the event loop and the promises real.
    function fakeClock(): void {
      jest.useFakeTimers({
        now: Date.parse('2026-12-04T09:00:00.000Z'),
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
    }

    it('reports a sink that fails to the system log, in a record of no execution', async () => {
      const system = new MemorySink();
      const otel = new KeepingSink();
      otel.down = 'connect ECONNREFUSED 10.0.4.7:4318';
      otel.held = 12;
      const sessions = new Sessions();
      const logger = new Logger('info', sessions, [system]);
      new AppLog(undefined, undefined, [otel], logger);
      sessions.start('7f3c', {}, () => {
        sessions.within({ workflowId: 'orders' }, () => {
          logger.receive(event(LogLevel.INFO));
        });
      });
      await logger.flush();

      expect(system.batches.flat()).toEqual([
        {
          timestamp: expect.any(String),
          level: 'WARN',
          stream: 'system',
          message: 'A log sink failed to deliver records',
          event: {
            name: 'sink.failed',
            sink: 'KeepingSink',
            streams: ['app'],
            error: 'connect ECONNREFUSED 10.0.4.7:4318',
            failures: 1,
            held: 12,
          },
        },
      ]);
    });

    it("reports failures at most once a minute, with the count of the minute's, and the sink's recovery", async () => {
      fakeClock();
      const system = new MemorySink();
      const flaky = new FlakySink();
      flaky.down = 'down';
      const logger = new Logger('info', new Sessions(), [system]);
      new AppLog(undefined, undefined, [flaky], logger);
      const at = async (seconds: number): Promise<void> => {
        jest.setSystemTime(Date.parse('2026-12-04T09:00:00.000Z') + seconds * 1000);
        logger.receive(event(LogLevel.INFO));
        await delivered();
      };

      await at(0);
      await at(10);
      await at(20);
      expect(reports(system)).toHaveLength(1);
      await at(61);
      flaky.down = undefined;
      await at(70);

      const about = { sink: 'FlakySink', streams: ['app'] };
      expect(reports(system)).toEqual([
        { level: 'WARN', event: { name: 'sink.failed', ...about, error: 'down', failures: 1 } },
        { level: 'WARN', event: { name: 'sink.failed', ...about, error: 'down', failures: 3 } },
        { level: 'INFO', event: { name: 'sink.recovered', ...about, duration: 70_000, failures: 0 } },
      ]);
      expect(summary(flaky)).toEqual([[{ level: 'INFO', stream: 'app', message: 'The request was answered' }]]);
    });

    it('counts a failure once when the sink gives it for several writes, and its flush', async () => {
      const system = new MemorySink();
      const failure = new Error('The collector is down');
      let fail: (error: Error) => void = () => undefined;
      const shared = new Promise<void>((_resolve, reject) => {
        fail = reject;
      });
      const batching: ILogSink = {
        write: () => shared,
        flush: () => shared,
      };
      const logger = new Logger('info', new Sessions(), [system]);
      new AppLog(undefined, undefined, [batching], logger);
      logger.receive(event(LogLevel.INFO));
      await delivered();
      logger.receive(event(LogLevel.INFO));
      await delivered();

      const flushed = logger.flush();
      fail(failure);
      await flushed;

      expect(reports(system).map(({ event }) => event)).toEqual([
        { name: 'sink.failed', sink: 'sink', streams: ['app'], error: 'The collector is down', failures: 1 },
      ]);
    });

    it('writes a report on stderr when it has no sink to go to', async () => {
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const only = new FlakySink();
      only.down = 'EPIPE';
      const logger = new Logger('info', new Sessions(), [only]);
      logger.info('lost');
      await logger.flush();

      expect(errors.mock.calls).toEqual([
        [
          'A log sink failed to deliver records: {"name":"sink.failed","sink":"FlakySink","streams":["system","app"],"error":"EPIPE","failures":1}',
        ],
      ]);
    });

    it("reports only from the system log's level", async () => {
      const system = new MemorySink();
      const flaky = new FlakySink();
      flaky.down = 'down';
      const logger = new Logger('error', new Sessions(), [system]);
      new AppLog('info', undefined, [flaky], logger);
      logger.receive(event(LogLevel.INFO));
      await logger.flush();

      expect(system.batches).toEqual([]);
    });

    it('reports the records a sink drops, by level, at most once a minute, and the rest when the log is flushed', async () => {
      fakeClock();
      const system = new MemorySink();
      const keeping = new KeepingSink();
      const logger = new Logger('info', new Sessions(), [system]);
      new AppLog(undefined, undefined, [keeping], logger);
      const at = async (seconds: number, dropped: LogSinkStats['dropped']): Promise<void> => {
        jest.setSystemTime(Date.parse('2026-12-04T09:00:00.000Z') + seconds * 1000);
        keeping.dropped = dropped;
        logger.receive(event(LogLevel.INFO));
        await delivered();
      };

      await at(0, {});
      await at(1, { DEBUG: 3 });
      await at(30, { DEBUG: 5, INFO: 1 });
      expect(reports(system)).toHaveLength(1);
      await logger.flush();

      const about = { name: 'records.dropped', sink: 'KeepingSink', streams: ['app'] };
      expect(reports(system)).toEqual([
        { level: 'ERROR', event: { ...about, count: 3, dropped: { DEBUG: 3 } } },
        { level: 'ERROR', event: { ...about, count: 3, dropped: { DEBUG: 2, INFO: 1 } } },
      ]);
    });
  });

  describe('flush', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('waits for the deliveries in flight', async () => {
      let release: () => void = () => undefined;
      const slow: ILogSink = {
        write: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
        flush: () => Promise.resolve(),
      };
      const logger = new Logger('info', new Sessions(), [slow]);
      logger.info('slow');
      await delivered();

      let flushed = false;
      const flushing = logger.flush().then(() => {
        flushed = true;
      });
      await delivered();
      expect(flushed).toBe(false);
      release();
      await flushing;
      expect(flushed).toBe(true);
    });

    it("stops at its deadline, which aborts the signal each sink's flush is given, and writes what is left on stderr", async () => {
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const hanging = new HangingSink();
      const logger = new Logger({ context: new Sessions(), system: { sinks: [hanging] }, flushTimeout: '20' });
      logger.info('never delivered');

      await logger.flush();

      expect(hanging.signal?.aborted).toBe(true);
      expect(errors.mock.calls).toEqual([
        [
          "A log sink had not delivered everything by the deadline of the log's flush: " +
            '{"sink":"HangingSink","streams":["system","app"],"finished":false,"held":4,"count":2,"dropped":{"DEBUG":2}}',
        ],
      ]);
    });

    it('stops when the signal it is given aborts', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const hanging = new HangingSink();
      const logger = new Logger('info', new Sessions(), [hanging]);
      logger.info('never delivered');
      const controller = new AbortController();

      const flushed = logger.flush(controller.signal);
      await delivered();
      controller.abort();
      await flushed;

      expect(hanging.signal?.aborted).toBe(true);
    });

    it('takes its timeout as a number or as text, and refuses anything else', () => {
      const context = new Sessions();
      expect(() => new Logger({ context, system: { sinks: [] }, flushTimeout: 1000 })).not.toThrow();
      expect(() => new Logger({ context, system: { sinks: [] }, flushTimeout: ' ' })).not.toThrow();
      expect(() => new Logger({ context, system: { sinks: [] }, flushTimeout: 'soon' })).toThrow(
        'The logger\'s flushTimeout is a number of milliseconds, not "soon"',
      );
      expect(() => new Logger({ context, system: { sinks: [] }, flushTimeout: -1 })).toThrow(
        "The logger's flushTimeout is a number of milliseconds, not -1",
      );
    });
  });

  describe('app log', () => {
    it('writes events as app records, with the system log until a script configures one', async () => {
      const sink = new MemorySink();
      const sessions = new Sessions();
      const logger = new Logger('info', sessions, [sink]);
      logger.receive(event(LogLevel.DEBUG));
      logger.info('The service started');
      sessions.start('s1', {}, () => {
        sessions.within({ workflowId: 'w', stepId: 'a' }, () => {
          logger.receive(event(LogLevel.INFO, { statusCode: 200 }));
        });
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
      const logger = new Logger('info', new Sessions(), [sink]);
      logger.receive(event(LogLevel.INFO));
      await logger.flush();
      expect(sink.batches[0]?.[0]?.event).toEqual({ name: 'request.completed', type: 'HttpListener' });
    });

    it('reads the data only for an event it writes, and awaits a promise of it', async () => {
      const sink = new MemorySink();
      const logger = new Logger('info', new Sessions(), [sink]);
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
      const logger = new Logger('warn', new Sessions(), [system]);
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
      const logger = new Logger('info', new Sessions(), [system]);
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

    it('applies the level a workflow or step sets for the code it runs, without writing it to records', async () => {
      const sink = new MemorySink();
      const sessions = new Sessions();
      const logger = new Logger('info', sessions, [sink]);
      sessions.within({ workflowId: 'w' }, () => {
        sessions.withValue(APP_LOG_LEVEL, LogLevel.DEBUG, () => {
          logger.receive(event(LogLevel.DEBUG, undefined, { name: 'step.started' }));
          // The system log keeps its own level.
          logger.debug('hidden');
          sessions.within({ stepId: 's' }, () => {
            sessions.withValue(APP_LOG_LEVEL, LogLevel.ERROR, () => {
              logger.receive(event(LogLevel.WARN, undefined, { name: 'step.failed' }));
            });
          });
        });
      });
      await logger.flush();
      const records = sink.batches.flat();
      expect(records.map(({ event, workflow }) => [(event as { name: string }).name, workflow])).toEqual([
        ['step.started', { id: 'w' }],
      ]);
      expect(JSON.stringify(records)).not.toContain('appLogLevel');
    });

    it('gives the level and the sinks a script configured', () => {
      const logger = new Logger('info', new Sessions(), []);
      const sink = new MemorySink();
      const configured = new AppLog('debug', undefined, [sink], logger);
      expect(configured.getLevel()).toBe('debug');
      expect(configured.getSinks()).toEqual([sink]);
      expect(new AppLog(undefined, undefined, undefined, logger).getSinks()).toEqual([]);
    });

    it('rejects a level that is not one', () => {
      const logger = new Logger('info', new Sessions(), []);
      expect(() => new AppLog('loud', undefined, undefined, logger)).toThrow("'loud' is not a log level");
    });

    it('needs a logger that has an app log', () => {
      expect(() => new AppLog('info', undefined, undefined, {} as AppLogTarget)).toThrow('cannot configure an app log');
    });

    it('replaces the app layout of the distribution with its own', async () => {
      const sink = new MemorySink();
      const context = new Values({ config: { service: 'orders' } });
      const logger = new Logger({ context, system: { sinks: [sink] }, app: { layout: { from: 'distribution' } } });
      const layout = resolver(({ log, config }) => ({ text: (log as LogRecord).message, config }));
      new AppLog('info', layout, undefined, logger);
      logger.receive(done('done'));
      await logger.flush();
      expect(sink.outputs.flat()).toEqual([{ text: 'Done', config: { service: 'orders' } }]);
    });
  });
});

// An execution context whose values a test sets, outside any session.
class Values implements IExecutionContext {
  constructor(private current: ExecutionValues) {}

  set(values: ExecutionValues): void {
    this.current = values;
  }

  session(): Session | undefined {
    return this.current.session as Session | undefined;
  }

  values(): ExecutionValues {
    return this.current;
  }

  scope(): ExecutionScope {
    return {};
  }

  get<T>(_key: ScopeKey<T>): T | undefined {
    return undefined;
  }

  trace(): undefined {
    return undefined;
  }

  within<T>(_scope: ExecutionScope, fn: () => T): T {
    return fn();
  }

  withValue<V, T>(_key: ScopeKey<V>, _value: V, fn: () => T): T {
    return fn();
  }
}

function resolver(read: (context: ExecutionValues) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

function done(name: string): ComponentEvent {
  return { name, type: 'Test', component: 'c', level: LogLevel.INFO, message: 'Done', data: { n: 1 } };
}

describe('layouts', () => {
  it("write what each stream's layout gives, with the values of the moment the record was written", async () => {
    const sink = new MemorySink();
    const context = new Values({ config: { env: 'test' }, session: { id: 's1', user: 'ada' }, vars: { a: 1 } });
    const logger = new Logger({
      context,
      system: {
        sinks: [sink],
        layout: {
          message: resolver(({ log }) => (log as LogRecord).message),
          service: { environment: resolver(({ config }) => (config as { env: string }).env), absent: undefined },
          http: { request: { id: resolver(({ session }) => (session as { requestId?: string }).requestId) } },
          user: resolver(({ session, vars }) => [(session as { user: string }).user, vars]),
          kind: 'system',
        },
      },
      app: {
        layout: {
          event: resolver(({ log }) => (log as LogRecord).event),
          workflow: resolver(({ workflow }) => workflow),
          step: resolver(({ log }) => (log as LogRecord).workflow?.stepId),
        },
      },
    });
    logger.info('Started');
    logger.receive(done('done'));
    // Values set after the records were written do not reach them.
    context.set({ config: { env: 'later' }, session: { id: 's2' }, workflow: { status: 'ok' }, vars: {} });
    await logger.flush();
    expect(sink.outputs.flat()).toEqual([
      { message: 'Started', service: { environment: 'test' }, user: ['ada', { a: 1 }], kind: 'system' },
      { event: { name: 'done', type: 'Test', data: { n: 1 } } },
    ]);
    expect(sink.batches.flat().map(({ message }) => message)).toEqual(['Started', 'Done']);
  });

  it('write a record as it is, with what went wrong, when its layout fails', async () => {
    const sink = new MemorySink();
    const failing = resolver(() => {
      throw new Error('no such field');
    });
    const logger = new Logger({ context: new Values({ config: {} }), system: { sinks: [sink], layout: failing } });
    logger.warn('Careful');
    await logger.flush();
    expect(sink.outputs.flat()).toEqual([
      expect.objectContaining({ message: 'Careful', layoutFailed: 'no such field' }),
    ]);
    // Sinks are given the error on its own too, so that they can tell it
    // from a layout's field of that name.
    expect(sink.entries.map(({ layoutFailed }) => layoutFailed)).toEqual(['no such field']);
  });

  it('give sinks no error when a layout gives a field named like it', async () => {
    const sink = new MemorySink();
    const logger = new Logger({
      context: new Values({ config: {} }),
      system: { sinks: [sink], layout: { layoutFailed: 'mine' } },
    });
    logger.info('Fine');
    await logger.flush();
    expect(sink.entries.map(({ output, layoutFailed }) => ({ output, layoutFailed }))).toEqual([
      { output: { layoutFailed: 'mine' }, layoutFailed: undefined },
    ]);
  });

  it('write the record itself for a stream without a layout, and give config and vars even outside an execution', async () => {
    const sink = new MemorySink();
    const seen: unknown[] = [];
    const logger = new Logger({
      context: new Values({}),
      system: { sinks: [sink] },
      app: {
        layout: resolver((context) => {
          seen.push(context);
          return { ok: true };
        }),
      },
    });
    logger.info('Plain');
    logger.receive(done('done'));
    await logger.flush();
    const [plain, app] = sink.outputs.flat();
    // The record itself, the same object, so that a sink can tell it from
    // what a layout gave (CORE-034).
    expect(plain).toBe(sink.batches.flat()[0]);
    expect(app).toEqual({ ok: true });
    expect(sink.entries.map(({ layoutFailed }) => layoutFailed)).toEqual([undefined, undefined]);
    expect(seen).toEqual([{ config: {}, session: undefined, workflow: undefined, vars: {}, log: expect.any(Object) }]);
  });
});
