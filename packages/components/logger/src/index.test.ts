import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from '@jest/globals';
import type {
  IResolver,
  ComponentEvent,
  ILogSink,
  ExecutionScope,
  ExecutionValues,
  IExecutionContext,
  LogEntry,
  LogRecord,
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

  write(entries: readonly LogEntry[]): Promise<void> {
    this.batches.push(entries.map(({ record }) => record));
    this.outputs.push(entries.map(({ output }) => output));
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
      [{ id: 's2' }, undefined],
      [undefined, undefined],
    ]);
    // What does not apply is left out, rather than written as undefined.
    expect(Object.keys(records[0]?.workflow ?? {})).toEqual(['id']);
    expect(Object.keys(records[2]?.session ?? {})).toEqual(['id']);
    expect(Object.keys(records[3] ?? {})).toEqual(['timestamp', 'level', 'stream', 'message']);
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
      const logger = new Logger('info', new Sessions(), [bad, good]);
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
    expect(plain).toEqual(sink.batches.flat()[0]);
    expect(app).toEqual({ ok: true });
    expect(seen).toEqual([{ config: {}, session: undefined, workflow: undefined, vars: {}, log: expect.any(Object) }]);
  });
});
