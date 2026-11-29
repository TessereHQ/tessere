import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from '@jest/globals';
import type { LogEntry, LogRecord } from '@tessere/core';
import { OpenTelemetry, type LogDisposition, type LogScope, type TelemetryLogRecord } from '@tessere/telemetry-otel';
import { OpenTelemetrySink, toTelemetry, type LogExporter } from './index';

// Most tests give the sink an engine of their own, which keeps what it is
// given to export. The last one exports through the real engine, to a
// receiver of the test's own that speaks OTLP over HTTP (NFR-017).

class Engine implements LogExporter {
  logs: LogDisposition = 'exported';
  readonly exported: { records: readonly TelemetryLogRecord[]; scope: LogScope }[] = [];
  /** How many of the next exports fail. */
  failing = 0;

  exportLogs(records: readonly TelemetryLogRecord[], scope: LogScope): Promise<void> {
    if (this.failing > 0) {
      this.failing -= 1;
      return Promise.reject(new Error('The collector is down'));
    }
    this.exported.push({ records, scope });
    return Promise.resolve();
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
        workflow: { id: 'orders', stepId: 'lookup' },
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
});

describe('OpenTelemetrySink', () => {
  it('exports each batch it is given, under its own scope', async () => {
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine, 'Exports the system log over OTLP.');

    await sink.write([entry('one'), entry('two')]);
    await sink.write([entry('three')]);

    expect(engine.batches()).toEqual([['one', 'two'], ['three']]);
    expect(engine.exported[0]?.scope).toEqual({ name: '@tessere/sink-otel' });
    expect(sink.description).toBe('Exports the system log over OTLP.');
  });

  it('rejects when an export fails, and sends the records again with the next batch', async () => {
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine);
    engine.failing = 1;

    await expect(sink.write([entry('one')])).rejects.toThrow('The collector is down');
    await sink.write([entry('two')]);

    expect(engine.batches()).toEqual([['one', 'two']]);
  });

  it('keeps the records written before the service starts, and sends them once it has', async () => {
    const engine = new Engine();
    engine.logs = 'waiting';
    const sink = new OpenTelemetrySink(engine);

    await sink.write([entry('before')]);
    expect(engine.exported).toEqual([]);
    engine.logs = 'exported';
    await sink.write([entry('after')]);

    expect(engine.batches()).toEqual([['before', 'after']]);
  });

  it('keeps no more than its limit, and drops the oldest', async () => {
    const engine = new Engine();
    engine.logs = 'waiting';
    const sink = new OpenTelemetrySink(engine);

    await sink.write(Array.from({ length: 2050 }, (_, index) => entry(`record ${index}`)));
    engine.logs = 'exported';
    await sink.flush();

    const [batch = []] = engine.batches();
    expect(batch).toHaveLength(2048);
    expect(batch[0]).toBe('record 2');
  });

  it('drops every record while telemetry or its logs are off, and those it held', async () => {
    const engine = new Engine();
    engine.logs = 'waiting';
    const sink = new OpenTelemetrySink(engine);

    await sink.write([entry('held')]);
    engine.logs = 'dropped';
    await sink.write([entry('dropped')]);
    engine.logs = 'exported';
    await sink.flush();

    expect(engine.exported).toEqual([]);
  });

  it('drops every record when it is not enabled', async () => {
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine, undefined, false);

    await sink.write([entry('one')]);
    await sink.flush();

    expect(engine.exported).toEqual([]);
  });

  it('sends what it holds when it is flushed, and holds nothing after, even if that fails', async () => {
    const engine = new Engine();
    const sink = new OpenTelemetrySink(engine);
    engine.failing = 2;

    await expect(sink.write([entry('one')])).rejects.toThrow();
    await expect(sink.flush()).rejects.toThrow();
    await sink.flush();

    expect(engine.exported).toEqual([]);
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

    it('exports records over OTLP, with the trace of the code that wrote them', async () => {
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
        telemetry = new OpenTelemetry('true');
        const sink = new OpenTelemetrySink(telemetry);
        const silent = () => undefined;
        const log = { trace: silent, debug: silent, info: silent, warn: silent, error: silent, fatal: silent };
        await telemetry.start({ name: 'orders' }, log);

        await sink.write([
          entry('The request was answered', {
            stream: 'app',
            event: { name: 'request.completed', type: 'HttpListener' },
            trace: { id: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: true },
          }),
        ]);

        expect(bodies).toHaveLength(1);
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
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
});
