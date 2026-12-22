import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { SECRET_MASK, sessionTelemetry, type LogEntry, type LogRecord, type Session } from '@tessere/core';
import {
  OpenTelemetry,
  type BatchSettings,
  type LogDisposition,
  type LogScope,
  type TelemetryLogRecord,
} from '@tessere/telemetry-otel';
import { OpenTelemetrySink, toTelemetry, type LogExporter } from './index';

// Most tests give the sink an engine of their own, which keeps what it is
// given to export. The last one exports through the real engine, to a
// receiver of the test's own that speaks OTLP over HTTP (NFR-017).

class Engine implements LogExporter {
  logs: LogDisposition = 'exported';
  logBatch: BatchSettings | undefined;
  readonly exported: { records: readonly TelemetryLogRecord[]; scope: LogScope }[] = [];
  /** When each export began. */
  readonly attempts: number[] = [];
  /** How many of the next exports fail. */
  failing = 0;
  /** True to keep exports waiting until `release` is called. */
  paused = false;
  private readonly waiting: (() => void)[] = [];
  /** The sessions the sink asked for the attributes of. */
  readonly sessions: Session[] = [];

  sessionTelemetry(session: Session) {
    this.sessions.push(session);
    return sessionTelemetry(session);
  }

  exportLogs(records: readonly TelemetryLogRecord[], scope: LogScope): Promise<void> {
    this.attempts.push(Date.now());
    const settle = (): Promise<void> => {
      if (this.failing > 0) {
        this.failing -= 1;
        return Promise.reject(new Error('The collector is down'));
      }
      this.exported.push({ records, scope });
      return Promise.resolve();
    };
    if (!this.paused) {
      return settle();
    }
    return new Promise((resolve, reject) => {
      this.waiting.push(() => {
        settle().then(resolve, reject);
      });
    });
  }

  /** How many exports are waiting. */
  get pending(): number {
    return this.waiting.length;
  }

  /** Lets the exports that wait go on, and those to come. */
  release(): void {
    this.paused = false;
    for (const go of this.waiting.splice(0)) {
      go();
    }
  }

  /** The bodies of the records exported, batch by batch. */
  batches(): string[][] {
    return this.exported.map(({ records }) => records.map(({ body }) => body));
  }
}

function entry(message: string, fields: Partial<LogRecord> = {}): LogEntry {
  const record: LogRecord = {
    timestamp: '2026-11-29T09:30:12.418Z',
    level: 'INFO',
    stream: 'system',
    message,
    ...fields,
  };
  return { record, output: record };
}

describe('toTelemetry', () => {
  it("maps an app record's level, message, event and context, and its trace", () => {
    expect(
      toTelemetry({
        timestamp: '2026-11-29T09:30:12.418Z',
        level: 'WARN',
        stream: 'app',
        message: 'The request was answered',
        event: {
          name: 'request.completed',
          type: 'HttpListener',
          data: { route: 'get-order', at: new Date('2026-11-29T09:30:12.000Z'), left: undefined },
        },
        component: 'api',
        session: { id: '7f3c', tenant: 'acme' },
        workflow: { id: 'orders', stepId: 'lookup', index: 2 },
        trace: { id: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: true },
      }),
    ).toEqual({
      timestamp: Date.parse('2026-11-29T09:30:12.418Z'),
      severityNumber: 13,
      severityText: 'WARN',
      body: 'The request was answered',
      eventName: 'request.completed',
      attributes: {
        'tessere.log.stream': 'app',
        'tessere.component.id': 'api',
        'tessere.event.type': 'HttpListener',
        'tessere.session.id': '7f3c',
        'tessere.workflow.id': 'orders',
        'tessere.step.id': 'lookup',
        'tessere.step.index': 2,
        // As JSON writes it, which the other sinks show.
        'tessere.event.data': { route: 'get-order', at: '2026-11-29T09:30:12.000Z' },
      },
      trace: { id: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: true },
    });
  });

  it.each([
    ['TRACE', 1],
    ['DEBUG', 5],
    ['INFO', 9],
    ['WARN', 13],
    ['ERROR', 17],
    ['FATAL', 21],
  ] as const)("gives %s OpenTelemetry's severity number %d", (level, severity) => {
    expect(toTelemetry(entry('x', { level }).record)).toMatchObject({ severityNumber: severity, severityText: level });
  });

  it("gives a system record's fields as its event's data, without an event name", () => {
    const telemetry = toTelemetry(
      entry('The service is starting', { event: { distribution: '@tessere/tessere', size: 10n } }).record,
    );
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;

    expect(telemetry.eventName).toBeUndefined();
    expect(telemetry.attributes['tessere.event.data']).toEqual({ distribution: '@tessere/tessere', size: '10' });
    expect(toTelemetry(entry('x', { event: cycle }).record).attributes['tessere.event.data']).toBe(
      '<ref *1> { self: [Circular *1] }',
    );
    expect(toTelemetry(entry('The service is starting', { event: { workers: 2 } }).record).attributes).toMatchObject({
      'tessere.log.stream': 'system',
      'tessere.event.data': { workers: 2 },
      'tessere.event.type': undefined,
    });
    expect(toTelemetry(entry('x').record).attributes['tessere.event.data']).toBeUndefined();
  });

  describe("with what the record's layout gave", () => {
    const record: LogRecord = {
      timestamp: '2026-11-29T09:30:12.418Z',
      level: 'INFO',
      stream: 'app',
      message: 'The request was answered',
      event: { name: 'request.completed', type: 'HttpListener', data: { route: 'get-order' } },
      component: 'api',
      session: { id: '7f3c', correlationId: 'c-1', customer: 'Ada' },
    };
    const own = {
      'tessere.log.stream': 'app',
      'tessere.component.id': 'api',
      'tessere.event.type': 'HttpListener',
      'tessere.session.id': '7f3c',
      'tessere.workflow.id': undefined,
      'tessere.step.id': undefined,
      'tessere.step.index': undefined,
      'tessere.event.data': { route: 'get-order' },
    };

    it("gives none of a session's values but its id without the session's attributes", () => {
      expect(toTelemetry(record, { output: record }).attributes).toEqual(own);
    });

    it('gives each value of the session the engine wrote, and how many it left out', () => {
      const written = {
        attributes: { 'tessere.session.id': '7f3c', 'tessere.session.correlationId': 'c-1' },
        dropped: [],
      };
      expect(toTelemetry(record, { output: record }, written).attributes).toEqual({
        ...own,
        'tessere.session.correlationId': 'c-1',
      });

      const capped = { ...written, dropped: ['tessere.session.customer'] };
      expect(toTelemetry(record, { output: record }, capped).attributes).toEqual({
        ...own,
        'tessere.session.correlationId': 'c-1',
        'tessere.session_dropped': 1,
      });
    });

    it("doesn't let a layout's field replace or forge the session's attributes", () => {
      const output = {
        'tessere.session.correlationId': 'forged',
        'tessere.session.customer': 'forged',
        'tessere.session_dropped': 7,
        kept: true,
      };
      const written = {
        attributes: { 'tessere.session.id': '7f3c', 'tessere.session.correlationId': 'c-1' },
        dropped: [],
      };

      expect(toTelemetry(record, { output }, written).attributes).toEqual({
        ...own,
        'tessere.session.correlationId': 'c-1',
        kept: true,
      });
      expect(toTelemetry(record, { output }).attributes).toEqual({ ...own, kept: true });
    });

    it('gives each field of an object a layout gave, under its own name, as JSON writes it', () => {
      const output = {
        message: 'The request was answered',
        serviceDomain: 'orders',
        depth: { a: 1 },
        tags: ['eu', 'beta'],
        none: null,
        at: new Date('2026-11-29T09:30:12.000Z'),
        size: 10n,
        call: () => 'x',
        left: undefined,
      };

      expect(toTelemetry(record, { output }).attributes).toEqual({
        ...own,
        message: 'The request was answered',
        serviceDomain: 'orders',
        depth: { a: 1 },
        tags: ['eu', 'beta'],
        none: null,
        at: '2026-11-29T09:30:12.000Z',
        size: '10',
      });
    });

    it("doesn't let a field replace the sink's own attributes, even those the record has no value for", () => {
      const output = {
        'tessere.session.id': 'forged',
        'tessere.workflow.id': 'forged',
        'tessere.event.data': 'forged',
        layoutFailed: 'forged',
        kept: true,
      };

      expect(toTelemetry(record, { output }).attributes).toEqual({ ...own, kept: true });
    });

    it.each([
      ['a list', ['a', 'b']],
      ['text', 'The request was answered'],
      ['a number', 42],
      ['null', null],
      ['nothing', undefined],
    ])('gives only its own attributes for %s', (_what, output) => {
      expect(toTelemetry(record, { output }).attributes).toEqual(own);
    });

    it('gives only its own attributes and why, for a layout that failed', () => {
      const failed = { ...record, layoutFailed: 'no such field' };

      expect(toTelemetry(record, { output: failed, layoutFailed: 'no such field' }).attributes).toEqual({
        ...own,
        layoutFailed: 'no such field',
      });
    });
  });
});

describe('OpenTelemetrySink', () => {
  const START = Date.parse('2026-12-04T09:00:00.000Z');

  afterEach(() => {
    jest.useRealTimers();
  });

  // A fake clock for the delay and the retries, with the promises real.
  function fakeClock(): void {
    jest.useFakeTimers({ now: START, doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  }

  // Lets the exports begin and settle.
  async function settled(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
  }

  it('exports a full batch at once, and the rest once the oldest record has waited the delay, under its own scope', async () => {
    fakeClock();
    const engine = new Engine();
    engine.logBatch = { maxExportBatchSize: 2, scheduledDelayMillis: 100 };
    const sink = new OpenTelemetrySink(engine, 'Exports the app log over OTLP.');

    await sink.write([entry('one'), entry('two'), entry('three')]);
    expect(engine.batches()).toEqual([['one', 'two']]);
    await jest.advanceTimersByTimeAsync(99);
    expect(engine.batches()).toEqual([['one', 'two']]);
    await jest.advanceTimersByTimeAsync(1);

    expect(engine.batches()).toEqual([['one', 'two'], ['three']]);
    expect(engine.exported[0]?.scope).toEqual({ name: '@tessere/sink-otel' });
    expect(sink.description).toBe('Exports the app log over OTLP.');
  });

  it('batches as OpenTelemetry does by default: 512 records, or after a second', async () => {
    fakeClock();
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine);

    await sink.write(Array.from({ length: 513 }, (_, index) => entry(`record ${index}`)));
    expect(engine.batches().map((batch) => batch.length)).toEqual([512]);
    await jest.advanceTimersByTimeAsync(1000);

    expect(engine.batches().map((batch) => batch.length)).toEqual([512, 1]);
  });

  it('exports one batch at a time', async () => {
    const engine = new Engine();
    engine.logBatch = { maxExportBatchSize: 2 };
    engine.paused = true;
    const sink = new OpenTelemetrySink(engine);

    const first = sink.write([entry('one'), entry('two')]);
    const second = sink.write([entry('three'), entry('four')]);
    await settled();
    expect(engine.pending).toBe(1);
    expect(sink.stats()).toEqual({ held: 4, dropped: {} });
    engine.release();
    await Promise.all([first, second]);

    expect(engine.batches()).toEqual([
      ['one', 'two'],
      ['three', 'four'],
    ]);
    expect(sink.stats()).toEqual({ held: 0, dropped: {} });
  });

  it('gives every write that waits for the same export the same promise', async () => {
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine);

    const first = sink.write([entry('one')]);
    const second = sink.write([entry('two')]);
    expect(second).toBe(first);
    await sink.flush();
    await first;

    expect(engine.batches()).toEqual([['one', 'two']]);
  });

  it('rejects the writes an export fails, and exports again after a second, twice as long after each failure in a row, up to 30 seconds', async () => {
    fakeClock();
    const engine = new Engine();
    engine.failing = 7;
    const sink = new OpenTelemetrySink(engine);

    const rejected = expect(sink.write([entry('one')])).rejects.toThrow('The collector is down');
    await jest.advanceTimersByTimeAsync(1000);
    await rejected;
    await jest.advanceTimersByTimeAsync(91_000);

    expect(engine.attempts.map((at) => at - START)).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 62_000, 92_000]);
    expect(engine.batches()).toEqual([['one']]);
    expect(sink.stats()).toEqual({ held: 0, dropped: {} });
  });

  it('keeps the records written before the service starts, and exports them once it has', async () => {
    fakeClock();
    const engine = new Engine();
    engine.logs = 'waiting';
    const sink = new OpenTelemetrySink(engine);

    await sink.write([entry('before')]);
    expect(sink.stats()).toEqual({ held: 1, dropped: {} });
    await jest.advanceTimersByTimeAsync(1000);
    expect(engine.exported).toEqual([]);
    engine.logs = 'exported';
    await jest.advanceTimersByTimeAsync(1000);

    expect(engine.batches()).toEqual([['before']]);
  });

  it('holds no more than its limit, counting those being exported, and drops the newest record of the lowest level', async () => {
    const engine = new Engine();
    engine.logBatch = { maxQueueSize: 5, maxExportBatchSize: 2 };
    engine.paused = true;
    const sink = new OpenTelemetrySink(engine);
    const levels = { T: 'TRACE', D: 'DEBUG', I: 'INFO', W: 'WARN', E: 'ERROR' } as const;
    const at = (message: string): LogEntry => entry(message, { level: levels[message[0] as keyof typeof levels] });

    const writes = [
      sink.write([at('I1'), at('I2')]),
      sink.write([at('D1'), at('W1'), at('D2')]),
      sink.write([at('I3')]),
      sink.write([at('T1')]),
      sink.write([at('E1')]),
      sink.write([at('I4')]),
    ];
    expect(sink.stats()).toEqual({ held: 5, dropped: { DEBUG: 2, TRACE: 1, INFO: 1 } });
    engine.release();
    await sink.flush();
    await Promise.all(writes);

    expect(engine.batches()).toEqual([['I1', 'I2'], ['W1', 'I3'], ['E1']]);
  });

  it('holds 2048 records by default, and of records of one level drops the latest', async () => {
    const engine = new Engine();
    engine.logs = 'waiting';
    const sink = new OpenTelemetrySink(engine);

    await sink.write(Array.from({ length: 2050 }, (_, index) => entry(`record ${index}`)));
    expect(sink.stats()).toEqual({ held: 2048, dropped: { INFO: 2 } });
    engine.logs = 'exported';
    await sink.flush();

    const exported = engine.batches();
    expect(exported.map((batch) => batch.length)).toEqual([512, 512, 512, 512]);
    expect(exported.flat()[0]).toBe('record 0');
    expect(exported.flat()[2047]).toBe('record 2047');
  });

  it('drops every record while telemetry or its logs are off, and those it held, without counting them', async () => {
    const engine = new Engine();
    engine.logs = 'waiting';
    const sink = new OpenTelemetrySink(engine);

    await sink.write([entry('held')]);
    engine.logs = 'dropped';
    await sink.write([entry('dropped')]);
    engine.logs = 'exported';
    await sink.flush();

    expect(engine.exported).toEqual([]);
    expect(sink.stats()).toEqual({ held: 0, dropped: {} });
  });

  it('drops every record when it is not enabled', async () => {
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine, undefined, false);

    await sink.write([entry('one', { session: { id: '7f3c', requestId: 'r-1' } })]);
    await sink.flush();

    expect(engine.exported).toEqual([]);
    expect(engine.sessions).toEqual([]);
    expect(sink.stats()).toEqual({ held: 0, dropped: {} });
  });

  it("gives each record its session's id and values, as the engine writes them, and asks for nothing while telemetry is off", async () => {
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine);
    const session = Object.freeze({ id: '7f3c', requestId: 'r-1', customer: 'Ada' });

    engine.logs = 'dropped';
    await sink.write([entry('dropped', { session })]);
    expect(engine.sessions).toEqual([]);

    engine.logs = 'exported';
    await sink.write([entry('one', { session }), entry('two', { session }), entry('none')]);
    await sink.flush();

    expect(engine.sessions).toEqual([session, session]);
    const [one, two, none] = engine.exported.flatMap(({ records }) => records);
    for (const record of [one, two]) {
      expect(record?.attributes).toMatchObject({
        'tessere.session.id': '7f3c',
        'tessere.session.requestId': 'r-1',
        'tessere.session.customer': 'Ada',
      });
    }
    expect(Object.keys(none?.attributes ?? {}).filter((name) => name.startsWith('tessere.session'))).toEqual([
      'tessere.session.id',
    ]);
    expect(none?.attributes['tessere.session.id']).toBeUndefined();
  });

  it("gives a record its session's id alone with an engine that can't write the session's values", async () => {
    const engine = new Engine();
    const { exported } = engine;
    const sink = new OpenTelemetrySink({
      logs: 'exported',
      exportLogs: (records, scope) => engine.exportLogs(records, scope),
    });

    await sink.write([entry('one', { session: { id: '7f3c', requestId: 'r-1' } })]);
    await sink.flush();

    const [record] = exported.flatMap(({ records }) => records);
    expect(record?.attributes['tessere.session.id']).toBe('7f3c');
    expect(record?.attributes).not.toHaveProperty(['tessere.session.requestId']);
  });

  it('exports at once when it is flushed, one batch after another, without waiting to retry', async () => {
    fakeClock();
    const engine = new Engine();
    engine.logBatch = { maxExportBatchSize: 2 };
    engine.failing = 1;
    const sink = new OpenTelemetrySink(engine);
    const rejected = expect(sink.write([entry('one')])).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(1000);
    await rejected;

    const written = sink.write([entry('two'), entry('three')]);
    await sink.flush();
    await written;

    expect(engine.batches()).toEqual([['one', 'two'], ['three']]);
    expect(Date.now() - START).toBe(1000);
  });

  it('rejects a flush whose export fails, keeps nothing after it, and counts what it did not export', async () => {
    const engine = new Engine();
    engine.logBatch = { maxExportBatchSize: 2 };
    const sink = new OpenTelemetrySink(engine);
    await sink.write([entry('one'), entry('two'), entry('three', { level: 'WARN' })]);
    engine.failing = 1;

    const rejected = expect(sink.write([entry('four')])).rejects.toThrow('The collector is down');
    await expect(sink.flush()).rejects.toThrow('The collector is down');
    await rejected;
    await sink.flush();

    expect(engine.batches()).toEqual([['one', 'two']]);
    expect(sink.stats()).toEqual({ held: 0, dropped: { WARN: 1, INFO: 1 } });
  });

  it('gives up when the signal of its flush aborts: drops what waits, and the batch being exported if that fails', async () => {
    const engine = new Engine();
    engine.logBatch = { maxExportBatchSize: 2 };
    engine.paused = true;
    const sink = new OpenTelemetrySink(engine);
    const rejected = expect(
      sink.write([entry('one'), entry('two'), entry('three', { level: 'DEBUG' })]),
    ).rejects.toThrow();
    const controller = new AbortController();

    const flushed = sink.flush(controller.signal);
    controller.abort();
    expect(sink.stats()).toEqual({ held: 2, dropped: { DEBUG: 1 } });
    await flushed;
    engine.failing = 1;
    engine.release();
    await rejected;

    expect(sink.stats()).toEqual({ held: 0, dropped: { DEBUG: 1, INFO: 2 } });
  });

  it('gives up at once on a flush whose signal has already aborted', async () => {
    const engine = new Engine();
    engine.logBatch = { maxExportBatchSize: 2 };
    engine.paused = true;
    const sink = new OpenTelemetrySink(engine);
    const rejected = expect(sink.write([entry('one'), entry('two'), entry('three')])).rejects.toThrow();

    await sink.flush(AbortSignal.abort());
    engine.failing = 1;
    engine.release();
    await rejected;

    expect(engine.exported).toEqual([]);
    expect(sink.stats()).toEqual({ held: 0, dropped: { INFO: 3 } });
  });

  it('counts nothing as dropped when the engine never started', async () => {
    const engine = new Engine();
    engine.logs = 'waiting';
    const sink = new OpenTelemetrySink(engine);

    await sink.write([entry('one')]);
    await sink.flush();

    expect(engine.exported).toEqual([]);
    expect(sink.stats()).toEqual({ held: 0, dropped: {} });
  });

  it('needs the OpenTelemetry engine', () => {
    expect(() => new OpenTelemetrySink({} as LogExporter)).toThrow(
      "The OpenTelemetry sink exports through the OpenTelemetry engine of '@tessere/telemetry-otel', which the distribution gives as @Telemetry",
    );
  });

  describe('through the engine', () => {
    const saved = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('OTEL_')));
    let telemetry: OpenTelemetry | undefined;

    afterEach(async () => {
      await telemetry?.flush();
      for (const name of Object.keys(process.env).filter((key) => key.startsWith('OTEL_'))) {
        Reflect.deleteProperty(process.env, name);
      }
      Object.assign(process.env, saved);
    });

    it("exports records over OTLP, with the trace of the code that wrote them, and their session's values, masked", async () => {
      const bodies: string[] = [];
      const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          if (request.url === '/v1/logs') {
            bodies.push(Buffer.concat(chunks).toString('utf8'));
          }
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{}');
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
        process.env.OTEL_TRACES_EXPORTER = 'none';
        process.env.OTEL_METRICS_EXPORTER = 'none';
        process.env.OTEL_BLRP_SCHEDULE_DELAY = '10';
        telemetry = new OpenTelemetry('true');
        const sink = new OpenTelemetrySink(telemetry);
        const silent = () => undefined;
        const log = { trace: silent, debug: silent, info: silent, warn: silent, error: silent, fatal: silent };
        await telemetry.start({ name: 'orders', secrets: ['hunter2'] }, log);

        const answered = entry('The request was answered', {
          stream: 'app',
          event: { name: 'request.completed', type: 'HttpListener' },
          session: { id: '7f3c', correlationId: 'c-1', token: 'Bearer hunter2' },
          trace: { id: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: true },
        });
        await sink.write([
          {
            record: answered.record,
            output: { 'tessere.session.correlationId': 'forged', depth: { a: 1 } },
          },
        ]);

        expect(bodies).toHaveLength(1);
        expect(bodies[0]).not.toMatch(/hunter2/);
        const [record] = (
          JSON.parse(bodies[0] ?? '{}') as {
            resourceLogs: { scopeLogs: { logRecords: Record<string, unknown>[] }[] }[];
          }
        ).resourceLogs.flatMap(({ scopeLogs }) => scopeLogs.flatMap(({ logRecords }) => logRecords));
        expect(record).toMatchObject({
          severityNumber: 9,
          severityText: 'INFO',
          body: { stringValue: 'The request was answered' },
          eventName: 'request.completed',
          traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
          spanId: '00f067aa0ba902b7',
        });
        // A layout's object arrives as a map.
        expect(record?.attributes).toEqual(
          expect.arrayContaining([
            { key: 'tessere.session.id', value: { stringValue: '7f3c' } },
            { key: 'tessere.session.correlationId', value: { stringValue: 'c-1' } },
            // The engine masks the script's secrets in the session's values.
            { key: 'tessere.session.token', value: { stringValue: `Bearer ${SECRET_MASK}` } },
            {
              key: 'depth',
              value: { kvlistValue: { values: [{ key: 'a', value: { intValue: 1 } }] } },
            },
          ]),
        );
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
});
