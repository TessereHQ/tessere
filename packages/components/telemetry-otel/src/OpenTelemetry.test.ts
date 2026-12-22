import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import {
  capture,
  capturedHeaders,
  captures,
  errorCauses,
  headerAttributes,
  NOOP_TELEMETRY,
  refuse,
  SECRET_MASK,
  SENSITIVE_MASK,
  sessionAttributes,
  traced,
  type ILogger,
  type Session,
  type TelemetryService,
} from '@tessere/core';
import { OpenTelemetry, type OpenTelemetryOptions } from './OpenTelemetry';

// These tests run the real SDK and its exporters, against a receiver of the
// test's own that speaks OTLP over HTTP (NFR-017), mostly as JSON, which the
// tests read. A flush exports all the engine holds.

type AnyValue = {
  stringValue?: string;
  intValue?: number | string;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values?: AnyValue[] };
  kvlistValue?: { values?: KeyValue[] };
};
type KeyValue = { key: string; value: AnyValue };
type Resource = { attributes: KeyValue[] };
type Scope = { name: string; version?: string };
type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: KeyValue[];
  status?: { code?: number; message?: string };
  links?: { traceId: string; spanId: string }[];
};
type DataPoint = {
  attributes: KeyValue[];
  sum?: number;
  count?: number | string;
  explicitBounds?: number[];
  asDouble?: number;
  asInt?: number | string;
};
type OtlpMetric = {
  name: string;
  description?: string;
  unit?: string;
  histogram?: { dataPoints: DataPoint[] };
  sum?: { dataPoints: DataPoint[]; isMonotonic?: boolean };
};
type OtlpLogRecord = {
  severityNumber?: number;
  severityText?: string;
  body?: AnyValue;
  attributes: KeyValue[];
  traceId?: string;
  spanId?: string;
  flags?: number;
  eventName?: string;
  timeUnixNano?: string;
};
type Received = { path: string; contentType: string | undefined; body: Buffer };

// A value as JavaScript has it, from OTLP's JSON.
function valueOf(value: AnyValue): unknown {
  if (value.stringValue !== undefined) {
    return value.stringValue;
  }
  if (value.intValue !== undefined) {
    return Number(value.intValue);
  }
  if (value.doubleValue !== undefined) {
    return value.doubleValue;
  }
  if (value.boolValue !== undefined) {
    return value.boolValue;
  }
  if (value.arrayValue !== undefined) {
    return (value.arrayValue.values ?? []).map(valueOf);
  }
  if (value.kvlistValue !== undefined) {
    return attributesOf(value.kvlistValue.values ?? []);
  }
  return undefined;
}

function attributesOf(attributes: KeyValue[]): Record<string, unknown> {
  return Object.fromEntries(attributes.map(({ key, value }) => [key, valueOf(value)]));
}

class Receiver {
  readonly received: Received[] = [];
  /** The status of every answer. */
  status = 200;
  url = '';
  private readonly server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const contentType = request.headers['content-type'];
      this.received.push({ path: request.url ?? '', contentType, body: Buffer.concat(chunks) });
      const json = contentType?.includes('json') === true;
      response.writeHead(this.status, { 'content-type': json ? 'application/json' : 'application/x-protobuf' });
      response.end(json ? '{}' : '');
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) =>
      this.server.close(() => {
        resolve();
      }),
    );
  }

  private bodies<T>(path: string): T[] {
    return this.received
      .filter((request) => request.path === path)
      .map((request) => JSON.parse(request.body.toString('utf8')) as T);
  }

  spans(): (OtlpSpan & { scope: Scope; resource: Resource })[] {
    type Request = { resourceSpans: { resource: Resource; scopeSpans: { scope: Scope; spans: OtlpSpan[] }[] }[] };
    return this.bodies<Request>('/v1/traces').flatMap(({ resourceSpans }) =>
      resourceSpans.flatMap(({ resource, scopeSpans }) =>
        scopeSpans.flatMap(({ scope, spans }) => spans.map((span) => ({ ...span, scope, resource }))),
      ),
    );
  }

  span(name: string): OtlpSpan & { scope: Scope; resource: Resource } {
    const found = this.spans().find((span) => span.name === name);
    if (found === undefined) {
      throw new Error(
        `No span named ${name}: ${this.spans()
          .map((span) => span.name)
          .join(', ')}`,
      );
    }
    return found;
  }

  metric(name: string): OtlpMetric {
    type Request = { resourceMetrics: { scopeMetrics: { metrics: OtlpMetric[] }[] }[] };
    const found = this.bodies<Request>('/v1/metrics')
      .flatMap(({ resourceMetrics }) => resourceMetrics.flatMap(({ scopeMetrics }) => scopeMetrics))
      .flatMap(({ metrics }) => metrics)
      .find((metric) => metric.name === name);
    if (found === undefined) {
      throw new Error(`No metric named ${name}`);
    }
    return found;
  }

  logs(): (OtlpLogRecord & { scope: Scope; resource: Resource })[] {
    type Request = {
      resourceLogs: { resource: Resource; scopeLogs: { scope: Scope; logRecords: OtlpLogRecord[] }[] }[];
    };
    return this.bodies<Request>('/v1/logs').flatMap(({ resourceLogs }) =>
      resourceLogs.flatMap(({ resource, scopeLogs }) =>
        scopeLogs.flatMap(({ scope, logRecords }) => logRecords.map((record) => ({ ...record, scope, resource }))),
      ),
    );
  }
}

type Written = { level: keyof ILogger; message: string; event?: unknown };

// A system log that keeps what is written to it.
function systemLog(): { log: ILogger; written: Written[] } {
  const written: Written[] = [];
  const at =
    (level: keyof ILogger) =>
    (message: string, event?: unknown): void => {
      written.push(event === undefined ? { level, message } : { level, message, event });
    };
  return {
    log: {
      trace: at('trace'),
      debug: at('debug'),
      info: at('info'),
      warn: at('warn'),
      error: at('error'),
      fatal: at('fatal'),
    },
    written,
  };
}

const SERVICE: TelemetryService = {
  name: 'orders',
  version: '1.2.0',
  distribution: { name: '@tessere/tessere', version: '0.1.0' },
};

const CONNECTOR = { type: 'HttpConnector', id: 'shop', package: { name: '@tessere/connector-http', version: '0.1.0' } };

const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

let receiver: Receiver;
let engine: OpenTelemetry | undefined;
let saved: Record<string, string | undefined>;

// A started engine, which `afterEach` flushes.
async function started(
  service: TelemetryService = SERVICE,
  log = systemLog().log,
  options: OpenTelemetryOptions = {},
): Promise<OpenTelemetry> {
  engine = new OpenTelemetry('true', options);
  await engine.start(service, log);
  return engine;
}

beforeEach(async () => {
  saved = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('OTEL_')));
  for (const name of Object.keys(saved)) {
    Reflect.deleteProperty(process.env, name);
  }
  receiver = new Receiver();
  await receiver.start();
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = receiver.url;
  process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
});

afterEach(async () => {
  await engine?.flush();
  engine = undefined;
  await receiver.stop();
  for (const name of Object.keys(process.env).filter((key) => key.startsWith('OTEL_'))) {
    Reflect.deleteProperty(process.env, name);
  }
  Object.assign(process.env, saved);
  jest.restoreAllMocks();
});

describe('OpenTelemetry', () => {
  describe('its switch', () => {
    it.each([[undefined], [''], ['false'], [' FALSE '], [false]])(
      'is off for %p: it records nothing, and starts nothing',
      async (value) => {
        const { log, written } = systemLog();
        engine = new OpenTelemetry(value);

        expect(engine.forComponent(CONNECTOR)).toBe(NOOP_TELEMETRY);
        expect(engine.logs).toBe('dropped');
        await engine.start(SERVICE, log);

        expect(written).toEqual([{ level: 'debug', message: 'Telemetry is off' }]);
        expect(engine.logs).toBe('dropped');
        expect(engine.current()).toBeUndefined();
      },
    );

    it('is read in any case', async () => {
      engine = new OpenTelemetry(' TRUE ');
      const handle = engine.forComponent(CONNECTOR);
      await engine.start(SERVICE, systemLog().log);

      expect(handle.enabled).toBe(true);
    });

    it('fails the start, not the construction, on a value that is neither true nor false', async () => {
      engine = new OpenTelemetry('yes');

      await expect(engine.start(SERVICE, systemLog().log)).rejects.toThrow(
        "'yes' is not a telemetry switch: use true or false, as in TESSERE_TELEMETRY=true",
      );
      expect(engine.forComponent(CONNECTOR)).toBe(NOOP_TELEMETRY);
    });

    it('gives way to OTEL_SDK_DISABLED', async () => {
      process.env.OTEL_SDK_DISABLED = 'true';
      const { log, written } = systemLog();
      engine = new OpenTelemetry(true);
      const handle = engine.forComponent(CONNECTOR);
      await engine.start(SERVICE, log);

      expect(handle.enabled).toBe(false);
      expect(written).toEqual([{ level: 'info', message: 'Telemetry is off, since OTEL_SDK_DISABLED is true' }]);
      await handle.span('call', {}, () => undefined);
      await engine.flush();
      expect(receiver.received).toEqual([]);
    });
  });

  it('writes what it exports, and where, to the system log, and warns about variables it cannot use', async () => {
    process.env.OTEL_TRACES_EXPORTER = 'zipkin';
    process.env.OTEL_METRICS_EXPORTER = 'none';
    process.env.OTEL_TRACES_SAMPLER = 'traceidratio';
    process.env.OTEL_TRACES_SAMPLER_ARG = '0.5';
    process.env.OTEL_SERVICE_NAME = 'checkout';
    const { log, written } = systemLog();
    await started(SERVICE, log);

    expect(written).toEqual([
      {
        level: 'warn',
        message:
          'Telemetry: OTEL_TRACES_EXPORTER names zipkin, which is not an exporter of the engine: otlp, console or none',
      },
      {
        level: 'info',
        message: 'Telemetry is on',
        event: {
          service: 'checkout',
          instance: expect.stringMatching(/^[0-9a-f-]{36}$/),
          traces: 'none',
          metrics: 'none',
          logs: `${receiver.url}/v1/logs (http/json)`,
          sampler: 'traceidratio 0.5',
          propagators: 'tracecontext',
          capture: 'none',
          captureWhen: 'failed',
          captureHeaders: 'none',
        },
      },
    ]);
  });

  it('starts once', async () => {
    const { log, written } = systemLog();
    const telemetry = await started(SERVICE, log);
    await telemetry.start(SERVICE, log);

    expect(written.filter(({ message }) => message === 'Telemetry is on')).toHaveLength(1);
  });

  describe('spans', () => {
    it('exports spans with their parents, kinds, attributes and component', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);

      await handle.span(
        'GET /orders',
        { kind: 'server', attributes: { 'http.request.method': 'GET', left: undefined } },
        async (span) => {
          span.setAttributes({ 'http.response.status_code': 200, tags: ['a', 'b'] });
          await handle.span('SELECT orders', { kind: 'client' }, () => Promise.resolve());
        },
      );
      await telemetry.flush();

      const server = receiver.span('GET /orders');
      const client = receiver.span('SELECT orders');
      expect(server.kind).toBe(2);
      expect(client.kind).toBe(3);
      expect(client.traceId).toBe(server.traceId);
      expect(client.parentSpanId).toBe(server.spanId);
      expect(server.parentSpanId).toBeFalsy();
      expect(attributesOf(server.attributes)).toEqual({
        'tessere.component.type': 'HttpConnector',
        'tessere.component.id': 'shop',
        'http.request.method': 'GET',
        'http.response.status_code': 200,
        tags: ['a', 'b'],
      });
      expect(server.scope).toEqual({ name: '@tessere/connector-http', version: '0.1.0' });
    });

    it('marks a span failed with the error type and message, and throws the error on', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent({ type: 'Workflow' });
      const error = Object.assign(new Error('The order is not there'), { code: 'NOT_FOUND' });

      await expect(
        handle.span('workflow orders', {}, () => {
          throw error;
        }),
      ).rejects.toBe(error);
      const status = handle.startSpan('status');
      status.fail('503');
      status.end();
      await telemetry.flush();

      const failed = receiver.span('workflow orders');
      expect(failed.status).toEqual({ code: 2, message: 'The order is not there' });
      expect(attributesOf(failed.attributes)).toMatchObject({ 'error.type': 'NOT_FOUND' });
      // A component without a package is its own scope, and one without an
      // id has no tessere.component.id.
      expect(failed.scope.name).toBe('Workflow');
      expect(attributesOf(failed.attributes)['tessere.component.id']).toBeUndefined();
      expect(receiver.span('status').status).toEqual({ code: 2 });
      expect(attributesOf(receiver.span('status').attributes)).toMatchObject({ 'error.type': '503' });
    });

    describe("the script's secrets", () => {
      // A service whose secrets the build reads as it goes, as the runtime's.
      function withSecrets(secrets: string[]): TelemetryService {
        return {
          ...SERVICE,
          get secrets() {
            return secrets;
          },
        };
      }

      it('are masked in every string a span records: its attributes, at its start and after, its error and its status', async () => {
        const telemetry = await started(withSecrets(['hunter2', 's3cr3t']));
        const handle = telemetry.forComponent(CONNECTOR);
        const cause = new Error('connect to user:s3cr3t@db failed');
        const error = Object.assign(new Error('Login with hunter2 refused', { cause }), { code: 'E_hunter2' });

        await expect(
          handle.span(
            'call',
            { kind: 'client', attributes: { 'url.full': 'https://user:hunter2@shop/orders', port: 8080 } },
            (span) => {
              span.setAttributes({ 'tessere.step.case': 'key s3cr3t', tags: ['a', 'hunter2'], ok: true });
              throw error;
            },
          ),
        ).rejects.toBe(error);
        const text = handle.startSpan('text');
        text.fail('hunter2');
        text.end();
        await telemetry.flush();

        const call = receiver.span('call');
        expect(attributesOf(call.attributes)).toEqual({
          'tessere.component.type': 'HttpConnector',
          'tessere.component.id': 'shop',
          'url.full': `https://user:${SECRET_MASK}@shop/orders`,
          port: 8080,
          'tessere.step.case': `key ${SECRET_MASK}`,
          tags: ['a', SECRET_MASK],
          ok: true,
          'error.type': `E_${SECRET_MASK}`,
        });
        expect(call.status).toEqual({ code: 2, message: `Login with ${SECRET_MASK} refused` });
        // What the error's cause holds isn't recorded at all.
        expect(JSON.stringify(receiver.spans())).not.toMatch(/hunter2|s3cr3t/);
        expect(attributesOf(receiver.span('text').attributes)).toMatchObject({ 'error.type': SECRET_MASK });
      });

      it('are read when a span records, since the build reads them after the engine starts', async () => {
        const secrets: string[] = [];
        const telemetry = await started(withSecrets(secrets));
        const handle = telemetry.forComponent(CONNECTOR);

        handle.startSpan('before', { attributes: { key: 'hunter2' } }).end();
        secrets.push('hunter2');
        handle.startSpan('after', { attributes: { key: 'hunter2' } }).end();
        await telemetry.flush();

        expect(attributesOf(receiver.span('before').attributes)).toMatchObject({ key: 'hunter2' });
        expect(attributesOf(receiver.span('after').attributes)).toMatchObject({ key: SECRET_MASK });
      });

      it('leave every other value as it is, and a service without secrets records as before', async () => {
        const telemetry = await started();
        const handle = telemetry.forComponent(CONNECTOR);

        await expect(
          handle.span('call', { attributes: { key: 'hunter2', tags: ['hunter2'] } }, () => {
            throw new Error('Login with hunter2 refused');
          }),
        ).rejects.toThrow();
        await telemetry.flush();

        const call = receiver.span('call');
        expect(attributesOf(call.attributes)).toMatchObject({
          key: 'hunter2',
          tags: ['hunter2'],
          'error.type': 'Error',
        });
        expect(call.status).toEqual({ code: 2, message: 'Login with hunter2 refused' });
      });
    });

    it('ends a span whose start it was given on the clock of its start, never before it', async () => {
      const warnings = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);

      const arrived = performance.timeOrigin + performance.now();
      handle.startSpan('arrived', { kind: 'server', startTime: arrived }).end();
      // A start in the future, from a clock that runs ahead.
      handle.startSpan('ahead', { startTime: arrived + 60_000 }).end();
      await telemetry.flush();

      expect(warnings).not.toHaveBeenCalled();
      for (const name of ['arrived', 'ahead']) {
        const { startTimeUnixNano, endTimeUnixNano } = receiver.span(name);
        expect(BigInt(endTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(startTimeUnixNano));
      }
    });

    describe('times', () => {
      // A wall clock's time, in milliseconds since the epoch.
      const WALL = 1_800_000_000_000;

      // The two clocks, which stand still where the test sets them: the
      // performance clock's reading, `performance.now()`, and the wall
      // clock's time, `Date.now()`. Each test restores them before it
      // flushes.
      function clocks(): { set: (reading: number, wall: number) => void; restore: () => void } {
        let reading = 0;
        let wall = 0;
        const now = jest.spyOn(performance, 'now').mockImplementation(() => reading);
        const date = jest.spyOn(Date, 'now').mockImplementation(() => wall);
        return {
          set: (at, time) => {
            reading = at;
            wall = time;
          },
          restore: () => {
            now.mockRestore();
            date.mockRestore();
          },
        };
      }

      // The time on the performance clock at a reading.
      const at = (reading: number) => performance.timeOrigin + reading;

      // Expects a span's start, or its end, to be a time to the microsecond,
      // within which a sum of times since the epoch rounds.
      function expectTime(nanos: string, time: number): void {
        const difference = BigInt(nanos) - BigInt(Math.round(time * 1e6));
        expect(difference >= -1000n && difference <= 1000n).toBe(true);
      }

      const start = (name: string) => receiver.span(name).startTimeUnixNano;
      const end = (name: string) => receiver.span(name).endTimeUnixNano;

      it('anchors a trace to the wall clock when it starts, and times its spans on the performance clock, to a fraction of a millisecond', async () => {
        const telemetry = await started();
        const handle = telemetry.forComponent(CONNECTOR);
        const clock = clocks();

        clock.set(1000, WALL);
        const root = handle.startSpan('root', { kind: 'server' });
        root.run(() => {
          // The wall clock no longer counts for the trace's spans, wherever
          // it goes.
          for (const [index, name] of ['first', 'second', 'third'].entries()) {
            clock.set(1000.25 * (index + 1), WALL + 7 - index * 5);
            handle.startSpan(name).end();
          }
          clock.set(3001, WALL + 60_000);
          const grandparent = handle.startSpan('grandparent');
          grandparent.run(() => {
            clock.set(3001.5, WALL - 60_000);
            handle.startSpan('grandchild').end();
          });
          clock.set(3002, WALL);
          grandparent.end();
        });
        clock.set(4000, WALL + 2);
        root.end();
        clock.restore();
        await telemetry.flush();

        expectTime(start('root'), WALL);
        expectTime(end('root'), WALL + 3000);
        expectTime(start('first'), WALL + 0.25);
        expectTime(end('first'), WALL + 0.25);
        expectTime(start('second'), WALL + 1000.5);
        expectTime(start('third'), WALL + 2000.75);
        expectTime(start('grandparent'), WALL + 2001);
        expectTime(start('grandchild'), WALL + 2001.5);
        expectTime(end('grandparent'), WALL + 2002);
        expect(receiver.span('first').parentSpanId).toBe(receiver.span('root').spanId);
        expect(receiver.span('grandchild').parentSpanId).toBe(receiver.span('grandparent').spanId);
        // Siblings in the order they started, each after its parent.
        const starts = ['root', 'first', 'second', 'third', 'grandparent', 'grandchild'].map((name) =>
          BigInt(start(name)),
        );
        expect(starts).toEqual([...starts].sort((one, other) => (one < other ? -1 : one > other ? 1 : 0)));
      });

      it('takes a start and an end it is given on the performance clock, anchored as the trace is, never ending before the start', async () => {
        const warnings = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const telemetry = await started();
        const handle = telemetry.forComponent(CONNECTOR);
        const clock = clocks();

        // A request that arrived a tenth of a millisecond before its span
        // starts.
        clock.set(1000, WALL);
        const request = handle.startSpan('request', { kind: 'server', startTime: at(999.9) });
        request.run(() => {
          clock.set(1500, WALL + 3);
          const field = handle.startSpan('field', { startTime: at(1200.5) });
          field.end(at(1300.25));
          // An end before the start.
          handle.startSpan('early', { startTime: at(1400) }).end(at(1399));
        });
        request.end(at(2000));
        clock.restore();
        await telemetry.flush();

        expect(warnings).not.toHaveBeenCalled();
        expectTime(start('request'), WALL - 0.1);
        expectTime(end('request'), WALL + 1000);
        expectTime(start('field'), WALL + 200.5);
        expectTime(end('field'), WALL + 300.25);
        expectTime(start('early'), WALL + 400);
        expectTime(end('early'), WALL + 400);
      });

      it('anchors a span anew under the trace of an incoming event, or in a trace of its own', async () => {
        const telemetry = await started();
        const handle = telemetry.forComponent(CONNECTOR);
        const clock = clocks();

        clock.set(1000, WALL);
        const local = handle.startSpan('local');
        local.run(() => {
          // The wall clock has run five seconds ahead of the performance
          // clock since the local trace started.
          clock.set(2000, WALL + 6000);
          const incoming = handle.startSpan('incoming', {
            kind: 'server',
            parent: handle.extract({ traceparent: TRACEPARENT }),
          });
          incoming.run(() => {
            clock.set(2000.5, WALL);
            handle.startSpan('under incoming').end();
          });
          incoming.end();
          clock.set(3000, WALL + 9000);
          handle.startSpan('own', { root: true }).end();
          clock.set(3000.5, WALL);
          handle.startSpan('under local').end();
        });
        local.end();
        clock.restore();
        await telemetry.flush();

        expectTime(start('local'), WALL);
        expectTime(start('under local'), WALL + 2000.5);
        expectTime(start('incoming'), WALL + 6000);
        expectTime(start('under incoming'), WALL + 6000.5);
        expectTime(start('own'), WALL + 9000);
        expect(receiver.span('incoming').parentSpanId).toBe('00f067aa0ba902b7');
        expect(receiver.span('under incoming').parentSpanId).toBe(receiver.span('incoming').spanId);
      });

      it('anchors each trace to the wall clock at its own start, however far the performance clock has drifted', async () => {
        const telemetry = await started();
        const handle = telemetry.forComponent(CONNECTOR);
        const clock = clocks();

        const traces = [
          { reading: 1000, wall: WALL },
          // An hour later on the wall clock, after the host was suspended
          // for half of it, and the performance clock stood still.
          { reading: 1_801_000, wall: WALL + 3_600_000 },
        ];
        for (const [index, { reading, wall }] of traces.entries()) {
          clock.set(reading, wall);
          const root = handle.startSpan(`root ${index}`);
          root.run(() => {
            clock.set(reading + 10.5, wall - 20);
            handle.startSpan(`child ${index}`).end();
          });
          clock.set(reading + 11, wall + 20);
          root.end();
        }
        clock.restore();
        await telemetry.flush();

        for (const [index, { wall }] of traces.entries()) {
          expectTime(start(`root ${index}`), wall);
          expectTime(start(`child ${index}`), wall + 10.5);
          expectTime(end(`root ${index}`), wall + 11);
        }
      });
    });

    it('renames a span, and does nothing to one that has ended', async () => {
      const telemetry = await started();
      const span = telemetry
        .forComponent(CONNECTOR)
        .startSpan('GET', { startTime: performance.timeOrigin + performance.now() - 1000 });
      span.setName('GET /orders/{id}');
      expect(span.isRecording()).toBe(true);
      span.end();
      span.setName('changed');
      span.setAttributes({ late: true });
      span.fail(new Error('late'));
      span.end();

      expect(span.isRecording()).toBe(false);
      await telemetry.flush();
      const ended = receiver.span('GET /orders/{id}');
      expect(attributesOf(ended.attributes).late).toBeUndefined();
      expect(ended.status?.code ?? 0).toBe(0);
    });

    it('continues an incoming trace, and writes the trace of the code running now into outgoing calls', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);
      const parent = handle.extract({ traceparent: TRACEPARENT });
      const carrier: Record<string, string> = {};

      expect(parent).toBeDefined();
      await handle.span('POST /orders', { kind: 'server', parent }, (span) => {
        expect(span.isRecording()).toBe(true);
        handle.inject(carrier);
      });
      await telemetry.flush();

      const server = receiver.span('POST /orders');
      expect(server.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
      expect(server.parentSpanId).toBe('00f067aa0ba902b7');
      expect(carrier).toEqual({ traceparent: `00-${server.traceId}-${server.spanId}-01` });
    });

    it('reads a trace context from headers as a list, and nothing from one that is not one', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);

      expect(handle.extract({ traceparent: [TRACEPARENT] })).toBeDefined();
      expect(handle.extract({ traceparent: 'not a trace' })).toBeUndefined();
      expect(handle.extract({})).toBeUndefined();
    });

    it('starts a trace of its own for a root span, linked to the trace it would have continued', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent({ type: 'ScheduleListener', id: 'nightly' });
      const parent = handle.extract({ traceparent: TRACEPARENT });
      const other = handle.extract({ traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' });
      const links = other === undefined ? [] : [other];

      await handle.span('outer', {}, () =>
        handle.span('schedule nightly', { root: true, parent, links }, () => undefined),
      );
      await telemetry.flush();

      const root = receiver.span('schedule nightly');
      expect(root.traceId).not.toBe('4bf92f3577b34da6a3ce929d0e0e4736');
      expect(root.traceId).not.toBe(receiver.span('outer').traceId);
      expect(root.parentSpanId).toBeFalsy();
      expect(root.links?.map(({ traceId, spanId }) => ({ traceId, spanId }))).toEqual([
        { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7' },
        { traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331' },
      ]);
    });

    it('forwards no baggage, unless OTEL_PROPAGATORS names it', async () => {
      const incoming = { traceparent: TRACEPARENT, baggage: 'tenant=acme' };
      const forwarded = async (): Promise<Record<string, string>> => {
        const telemetry = await started();
        const handle = telemetry.forComponent(CONNECTOR);
        const carrier: Record<string, string> = {};
        await handle.span('call', { parent: handle.extract(incoming) }, () => {
          handle.inject(carrier);
        });
        await telemetry.flush();
        return carrier;
      };

      expect(Object.keys(await forwarded())).toEqual(['traceparent']);
      process.env.OTEL_PROPAGATORS = 'tracecontext,baggage';
      expect(await forwarded()).toMatchObject({ baggage: 'tenant=acme' });
    });

    it('gives the trace and span of the code running now', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);
      let current: ReturnType<OpenTelemetry['current']>;

      expect(telemetry.current()).toBeUndefined();
      await handle.span('call', {}, async () => {
        await Promise.resolve();
        current = telemetry.current();
      });
      await telemetry.flush();

      const span = receiver.span('call');
      expect(current).toEqual({ traceId: span.traceId, spanId: span.spanId, sampled: true });
    });

    it('propagates the trace of a span that is not sampled, and exports nothing of it', async () => {
      process.env.OTEL_TRACES_SAMPLER = 'always_off';
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);
      const carrier: Record<string, string> = {};

      await handle.span('call', {}, (span) => {
        expect(span.isRecording()).toBe(false);
        expect(telemetry.current()?.sampled).toBe(false);
        handle.inject(carrier);
      });
      await telemetry.flush();

      expect(carrier.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
      expect(receiver.spans()).toEqual([]);
    });

    it('sends OTLP as protobuf by default', async () => {
      delete process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
      process.env.OTEL_METRICS_EXPORTER = 'none';
      const telemetry = await started();

      await telemetry.forComponent(CONNECTOR).span('protobuf span', {}, () => undefined);
      await telemetry.flush();

      const [request] = receiver.received;
      expect(request?.path).toBe('/v1/traces');
      expect(request?.contentType).toBe('application/x-protobuf');
      expect(request?.body.includes('protobuf span')).toBe(true);
    });
  });

  it('gives every span the resource of its process', async () => {
    const telemetry = await started({ ...SERVICE, worker: { number: 2, count: 4 } });
    await telemetry.forComponent(CONNECTOR).span('call', {}, () => undefined);
    await telemetry.flush();

    const resource = attributesOf(receiver.span('call').resource.attributes);
    expect(resource).toMatchObject({
      'service.name': 'orders',
      'service.version': '1.2.0',
      'service.instance.id': expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
      'telemetry.distro.name': '@tessere/tessere',
      'telemetry.distro.version': '0.1.0',
      'telemetry.sdk.name': 'opentelemetry',
      'tessere.worker': 2,
      'process.pid': process.pid,
    });
  });

  it("takes OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES over the script's title", async () => {
    process.env.OTEL_SERVICE_NAME = 'checkout';
    process.env.OTEL_RESOURCE_ATTRIBUTES = 'deployment.environment.name=production,service.version=9';
    const telemetry = await started();
    await telemetry.forComponent(CONNECTOR).span('call', {}, () => undefined);
    await telemetry.flush();

    expect(attributesOf(receiver.span('call').resource.attributes)).toMatchObject({
      'service.name': 'checkout',
      'service.version': '9',
      'deployment.environment.name': 'production',
    });
  });

  it('is live: a handle made before the start records once the engine has started', async () => {
    engine = new OpenTelemetry('true');
    const handle = engine.forComponent(CONNECTOR);
    const requests = handle.counter('tessere.test.requests', { description: 'Requests', unit: '{request}' });

    expect(handle.enabled).toBe(false);
    let before = 0;
    await handle.span('before', {}, (span) => {
      before += 1;
      expect(span.isRecording()).toBe(false);
    });
    expect(handle.startSpan('before').isRecording()).toBe(false);
    expect(handle.extract({ traceparent: TRACEPARENT })).toBeUndefined();
    requests.add(5);

    await engine.start(SERVICE, systemLog().log);
    expect(handle.enabled).toBe(true);
    await handle.span('after', {}, () => undefined);
    requests.add(2);
    await engine.flush();

    expect(before).toBe(1);
    expect(receiver.spans().map(({ name }) => name)).toEqual(['after']);
    expect(receiver.metric('tessere.test.requests').sum?.dataPoints[0]?.asDouble).toBe(2);
  });

  describe('metrics', () => {
    it("exports a duration in seconds, into the buckets of OpenTelemetry's HTTP conventions", async () => {
      const telemetry = await started();
      const duration = telemetry
        .forComponent(CONNECTOR)
        .histogram('http.client.request.duration', { description: 'How long requests take', duration: true });

      duration.record(1500, { 'http.request.method': 'GET', left: undefined });
      duration.record(500, { 'http.request.method': 'GET' });
      await telemetry.flush();

      const metric = receiver.metric('http.client.request.duration');
      expect(metric).toMatchObject({ description: 'How long requests take', unit: 's' });
      const [point] = metric.histogram?.dataPoints ?? [];
      expect(point?.sum).toBe(2);
      expect(Number(point?.count)).toBe(2);
      expect(attributesOf(point?.attributes ?? [])).toEqual({ 'http.request.method': 'GET' });
      expect(point?.explicitBounds).toEqual([
        0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
      ]);
    });

    it('takes the buckets an instrument gives, in the unit it records', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);

      handle
        .histogram('tessere.test.duration', { description: 'Durations', duration: true, buckets: [100, 1000] })
        .record(250);
      handle
        .histogram('tessere.test.tokens', { description: 'Tokens', unit: '{token}', buckets: [10, 100] })
        .record(42);
      await telemetry.flush();

      expect(receiver.metric('tessere.test.duration').histogram?.dataPoints[0]?.explicitBounds).toEqual([0.1, 1]);
      const tokens = receiver.metric('tessere.test.tokens');
      expect(tokens.unit).toBe('{token}');
      expect(tokens.histogram?.dataPoints[0]).toMatchObject({ sum: 42, explicitBounds: [10, 100] });
    });

    it('counts with counters and up-down counters', async () => {
      const telemetry = await started();
      const handle = telemetry.forComponent(CONNECTOR);

      const skipped = handle.counter('tessere.test.skipped', { description: 'Skipped' });
      skipped.add(2);
      skipped.add(3);
      const active = handle.upDownCounter('tessere.test.active', { description: 'Active', unit: '{request}' });
      active.add(1);
      active.add(1);
      active.add(-1);
      await telemetry.flush();

      expect(receiver.metric('tessere.test.skipped').sum).toMatchObject({ isMonotonic: true });
      expect(receiver.metric('tessere.test.skipped').sum?.dataPoints[0]?.asDouble).toBe(5);
      expect(receiver.metric('tessere.test.active').sum).toMatchObject({ isMonotonic: false });
      expect(receiver.metric('tessere.test.active').sum?.dataPoints[0]?.asDouble).toBe(1);
    });

    it('asks an observer for its values when metrics are collected, even one given before the start', async () => {
      engine = new OpenTelemetry('true');
      const handle = engine.forComponent({ type: 'PostgresConnector', id: 'db' });
      handle.observableUpDownCounter('db.client.connection.count', { description: 'Connections' }, (record) => {
        record(3, { 'db.client.connection.state': 'idle' });
        record(1, { 'db.client.connection.state': 'used' });
      });
      await engine.start(SERVICE, systemLog().log);
      handle.observableUpDownCounter('tessere.test.later', { description: 'Later' }, (record) => {
        record(7);
      });
      await engine.flush();

      const points = receiver.metric('db.client.connection.count').sum?.dataPoints ?? [];
      expect(
        points.map(({ attributes, asDouble }) => [attributesOf(attributes)['db.client.connection.state'], asDouble]),
      ).toEqual(
        expect.arrayContaining([
          ['idle', 3],
          ['used', 1],
        ]),
      );
      expect(receiver.metric('tessere.test.later').sum?.dataPoints[0]?.asDouble).toBe(7);
    });
  });

  describe('log records', () => {
    const record = {
      timestamp: Date.parse('2026-11-29T09:30:12.418Z'),
      severityNumber: 9,
      severityText: 'INFO',
      body: 'The request was answered',
      eventName: 'request.completed',
      attributes: {
        'tessere.log.stream': 'app',
        'tessere.event.data': { route: 'get-order', statusCode: 200 },
        left: undefined,
      },
      trace: { id: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: true },
    };

    it('are waiting until the engine starts, exported once it has, and dropped once it stops', async () => {
      engine = new OpenTelemetry('true');
      expect(engine.logs).toBe('waiting');
      await engine.start(SERVICE, systemLog().log);
      expect(engine.logs).toBe('exported');
      await engine.flush();
      expect(engine.logs).toBe('dropped');
    });

    it('are exported for sink-otel, with their trace, event and attributes, as they are given', async () => {
      const telemetry = await started();

      await telemetry.exportLogs([record], { name: '@tessere/sink-otel' });

      const [exported] = receiver.logs();
      expect(exported).toMatchObject({
        severityNumber: 9,
        severityText: 'INFO',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
        flags: 1,
        eventName: 'request.completed',
        timeUnixNano: '1795944612418000000',
        scope: { name: '@tessere/sink-otel' },
      });
      expect(valueOf(exported?.body ?? {})).toBe('The request was answered');
      expect(attributesOf(exported?.attributes ?? [])).toEqual({
        'tessere.log.stream': 'app',
        'tessere.event.data': { route: 'get-order', statusCode: 200 },
      });
      expect(attributesOf(exported?.resource.attributes ?? [])).toMatchObject({ 'service.name': 'orders' });
    });

    it("are batched by sink-otel as OTEL_BLRP_* said when the engine started, or by OpenTelemetry's defaults before", async () => {
      process.env.OTEL_BLRP_MAX_QUEUE_SIZE = '100';
      process.env.OTEL_BLRP_MAX_EXPORT_BATCH_SIZE = '10';
      process.env.OTEL_BLRP_SCHEDULE_DELAY = '250';
      engine = new OpenTelemetry('true');
      expect(engine.logBatch).toBeUndefined();

      await engine.start(SERVICE, systemLog().log);

      expect(engine.logBatch).toEqual({ maxQueueSize: 100, maxExportBatchSize: 10, scheduledDelayMillis: 250 });
    });

    it('reject when the export fails', async () => {
      const telemetry = await started();
      receiver.status = 400;

      await expect(telemetry.exportLogs([record], { name: '@tessere/sink-otel' })).rejects.toThrow();
    });

    it('are dropped while OTEL_LOGS_EXPORTER is none', async () => {
      process.env.OTEL_LOGS_EXPORTER = 'none';
      process.env.OTEL_METRICS_EXPORTER = 'none';
      const telemetry = await started();

      expect(telemetry.logs).toBe('dropped');
      await telemetry.exportLogs([record], { name: '@tessere/sink-otel' });
      await telemetry.flush();
      expect(receiver.received).toEqual([]);
    });
  });

  it('reports a failed export on stderr, once for each kind in an interval, and never to the system log', async () => {
    process.env.OTEL_METRICS_EXPORTER = 'none';
    process.env.OTEL_LOGS_EXPORTER = 'none';
    process.env.OTEL_BSP_MAX_EXPORT_BATCH_SIZE = '1';
    receiver.status = 400;
    const failures = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { log, written } = systemLog();
    const telemetry = await started(SERVICE, log);
    const handle = telemetry.forComponent(CONNECTOR);

    await handle.span('first', {}, () => undefined);
    await handle.span('second', {}, () => undefined);
    await telemetry.flush();
    // The SDK reports a failure a few turns after the export settles.
    await new Promise((resolve) => setImmediate(resolve));

    expect(receiver.received.length).toBeGreaterThan(1);
    expect(failures).toHaveBeenCalledTimes(1);
    expect(failures.mock.calls[0]?.[0]).toMatch(/^Telemetry failed to export: Bad Request \(400\)/);
    expect(written.filter(({ level }) => level !== 'info')).toEqual([]);
  });

  it('stops recording once flushed', async () => {
    const telemetry = await started();
    const handle = telemetry.forComponent(CONNECTOR);
    await telemetry.flush();
    await telemetry.flush();

    expect(handle.enabled).toBe(false);
    expect(telemetry.current()).toBeUndefined();
    const carrier: Record<string, string> = {};
    handle.inject(carrier);
    expect(carrier).toEqual({});
    await handle.span('late', {}, () => undefined);
    expect(receiver.spans()).toEqual([]);
  });

  describe('capture', () => {
    const WORKFLOW = { type: 'Workflow', id: 'order', package: { name: '@tessere/workflow', version: '0.1.0' } };

    it.each([
      ['params, RESULTS', 'params, results'],
      [['outputs', 'params'], 'outputs, params'],
      ['all', 'params, results, outputs, calls, requests, conditions, prompts'],
      ['Prompts', 'prompts'],
      ['', 'none'],
    ])('names the kinds of %p in the record of its start, and when', async (capture, named) => {
      const { log, written } = systemLog();
      await started(SERVICE, log, { capture, captureWhen: ' Always ' });

      expect(written.find(({ message }) => message === 'Telemetry is on')?.event).toMatchObject({
        capture: named,
        captureWhen: 'always',
      });
    });

    it.each([['param'], ['params,condition'], ['condition'], [['prompt']]])(
      'fails the start, not the construction, on a kind it does not capture: %p',
      async (capture) => {
        engine = new OpenTelemetry('true', { capture });

        await expect(engine.start(SERVICE, systemLog().log)).rejects.toThrow(
          /^'\w+' is not a kind of value to capture: use params, results, outputs, calls, requests, conditions, prompts or all, as in TESSERE_TELEMETRY_CAPTURE=params,results$/,
        );
      },
    );

    it('fails the start on a when that is neither failed nor always, even while telemetry is off', async () => {
      engine = new OpenTelemetry(undefined, { captureWhen: 'sometimes' });

      await expect(engine.start(SERVICE, systemLog().log)).rejects.toThrow(
        "'sometimes' is not when to capture: use failed or always, as in TESSERE_TELEMETRY_CAPTURE_WHEN=failed",
      );
    });

    it.each([['OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT'], ['OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT']])(
      'warns once, at its start, that it ignores %s, which prompts replaces',
      async (name) => {
        process.env[name] = 'true';
        const { log, written } = systemLog();
        const telemetry = await started(SERVICE, log, { capture: 'prompts' });
        // A second start does nothing, and so warns no more.
        await telemetry.start(SERVICE, log);

        expect(written.filter(({ level }) => level === 'warn')).toEqual([
          {
            level: 'warn',
            message: `Telemetry ignores ${name}: Tessere's spans capture a model's messages, and the arguments and results of tool calls, only when TESSERE_TELEMETRY_CAPTURE names prompts`,
          },
        ]);
        expect(captures(telemetry.forComponent(WORKFLOW), 'prompts')).toBe(true);
      },
    );

    it('warns that it ignores the variables of generative AI while telemetry is off too', async () => {
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = 'span_only';
      process.env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT = 'true';
      const { log, written } = systemLog();
      engine = new OpenTelemetry('false');
      await engine.start(SERVICE, log);

      expect(written).toEqual([
        {
          level: 'warn',
          message:
            "Telemetry ignores OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT and OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: Tessere's spans capture a model's messages, and the arguments and results of tool calls, only when TESSERE_TELEMETRY_CAPTURE names prompts",
        },
        { level: 'debug', message: 'Telemetry is off' },
      ]);
    });

    it('warns that its settings capture nothing while telemetry is off', async () => {
      const { log, written } = systemLog();
      engine = new OpenTelemetry('false', { capture: 'all', captureWhen: undefined });
      await engine.start(SERVICE, log);

      expect(written).toEqual([
        { level: 'debug', message: 'Telemetry is off' },
        {
          level: 'warn',
          message:
            'Telemetry is off, so TESSERE_TELEMETRY_CAPTURE, TESSERE_TELEMETRY_CAPTURE_WHEN and TESSERE_TELEMETRY_CAPTURE_HEADERS capture nothing: set TESSERE_TELEMETRY=true to capture values',
        },
      ]);
      expect(captures(engine.forComponent(WORKFLOW), 'params')).toBe(false);
    });

    it('names the headers it captures in the record of its start, in lower case, and warns of those it never captures', async () => {
      const { log, written } = systemLog();
      await started(SERVICE, log, {
        capture: 'calls',
        captureHeaders: ' X-Request-Id, Authorization,content-type,COOKIE ',
      });

      expect(written.find(({ message }) => message === 'Telemetry is on')?.event).toMatchObject({
        capture: 'calls',
        captureHeaders: 'x-request-id, content-type',
      });
      expect(written.filter(({ level }) => level === 'warn')).toEqual([
        {
          level: 'warn',
          message:
            "Telemetry never captures the headers authorization, cookie, which hold credentials or a client's address, so TESSERE_TELEMETRY_CAPTURE_HEADERS leaves them out",
        },
      ]);
    });

    it('gives its handles the headers it captures, once it has started, as a list too', async () => {
      engine = new OpenTelemetry('true', { capture: ['calls'], captureHeaders: ['X-Request-Id', 'x-request-id'] });
      const handle = engine.forComponent(CONNECTOR);
      expect(capturedHeaders(handle)).toEqual([]);
      await engine.start(SERVICE, systemLog().log);

      expect(capturedHeaders(handle)).toEqual(['x-request-id']);
      await engine.flush();
      expect(capturedHeaders(handle)).toEqual([]);
    });

    it('fails the start on headers that are not a list, even while telemetry is off', async () => {
      engine = new OpenTelemetry(undefined, { captureHeaders: { name: 'x' } as never });

      await expect(engine.start(SERVICE, systemLog().log)).rejects.toThrow(
        `'{"name":"x"}' is not a list of headers to capture: name them, separated by commas, as in TESSERE_TELEMETRY_CAPTURE_HEADERS=content-type,x-request-id`,
      );
    });

    it("records a call's headers and the causes of its error as lists of strings, with the script's secrets masked", async () => {
      const telemetry = await started({ ...SERVICE, secrets: ['hunter2'] }, systemLog().log, {
        capture: 'calls',
        captureHeaders: 'x-request-id',
      });
      const handle = telemetry.forComponent(CONNECTOR);
      const error = new TypeError('fetch failed', { cause: new Error('refused by hunter2') });
      await expect(
        handle.span('call', { kind: 'client' }, (span) => {
          capture(span, 'calls', () => ({
            'tessere.error.causes': errorCauses(error),
            ...headerAttributes(handle, 'http.request.header.', { 'x-request-id': 'r-1', authorization: 'Bearer x' }),
          }));
          throw error;
        }),
      ).rejects.toThrow('fetch failed');
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('call').attributes);
      expect(attributes).toMatchObject({
        'tessere.error.causes': [`refused by ${SECRET_MASK}`],
        'http.request.header.x-request-id': ['r-1'],
      });
      expect(attributes).not.toHaveProperty(['http.request.header.authorization']);
    });

    it('captures only the kinds it is given, once it has started', async () => {
      engine = new OpenTelemetry('true', { capture: 'params' });
      const handle = engine.forComponent(WORKFLOW);
      expect(captures(handle, 'params')).toBe(false);
      await engine.start(SERVICE, systemLog().log);

      expect(captures(handle, 'params')).toBe(true);
      expect(captures(handle, 'results')).toBe(false);
      await engine.flush();
      expect(captures(handle, 'params')).toBe(false);
    });

    it("records what a span that failed captured, when it ends, under 'failed', and builds nothing for one that succeeded", async () => {
      const telemetry = await started(SERVICE, systemLog().log, { capture: 'params,results' });
      const handle = telemetry.forComponent(WORKFLOW);
      const built: string[] = [];

      await handle.span('succeeded', {}, (span) => {
        capture(span, 'params', () => {
          built.push('succeeded');
          return { 'tessere.params': { id: 3 } };
        });
      });
      await expect(
        handle.span('failed', {}, (span) => {
          capture(span, 'params', () => {
            built.push('failed');
            return { 'tessere.params': { id: 3, card: SENSITIVE_MASK } };
          });
          capture(span, 'results', () => ({ 'tessere.result': null }));
          // A kind that the operator doesn't capture keeps nothing.
          capture(span, 'conditions', () => {
            built.push('conditions');
            return { 'http.request.body.content': 'x' };
          });
          throw new Error('refused');
        }),
      ).rejects.toThrow('refused');
      await telemetry.flush();

      expect(built).toEqual(['failed']);
      expect(attributesOf(receiver.span('succeeded').attributes)).not.toHaveProperty(['tessere.params']);
      expect(attributesOf(receiver.span('failed').attributes)).toMatchObject({
        'tessere.params': `{"id":3,"card":"${SENSITIVE_MASK}"}`,
        'tessere.result': 'null',
      });
    });

    it("records what a span that its protocol refused captured, under 'failed', and keeps its status unset", async () => {
      const telemetry = await started(SERVICE, systemLog().log, { capture: 'requests' });
      const handle = telemetry.forComponent({ type: 'HttpListener', id: 'api' });
      const built: string[] = [];

      for (const name of ['refused', 'answered']) {
        const span = handle.startSpan(name, { kind: 'server' });
        capture(span, 'requests', () => {
          built.push(name);
          return { 'http.response.body.content': { message: 'No such order' } };
        });
        if (name === 'refused') {
          refuse(span);
        }
        span.end();
      }
      // Refusing a span that has ended changes nothing.
      const ended = handle.startSpan('ended');
      ended.end();
      refuse(ended);
      await telemetry.flush();

      expect(built).toEqual(['refused']);
      const refused = receiver.span('refused');
      expect(refused.status?.code ?? 0).toBe(0);
      expect(attributesOf(refused.attributes)).toMatchObject({
        'http.response.body.content': '{"message":"No such order"}',
      });
      expect(attributesOf(refused.attributes)).not.toHaveProperty(['error.type']);
      expect(attributesOf(receiver.span('answered').attributes)).not.toHaveProperty(['http.response.body.content']);
    });

    it("records what every span captured, under 'always'", async () => {
      const telemetry = await started(SERVICE, systemLog().log, { capture: 'outputs', captureWhen: 'always' });
      await telemetry.forComponent(WORKFLOW).span('step', {}, (span) => {
        capture(span, 'outputs', () => ({ 'tessere.output': 'awaiting stock' }));
      });
      await telemetry.flush();

      expect(attributesOf(receiver.span('step').attributes)).toMatchObject({ 'tessere.output': 'awaiting stock' });
    });

    it("masks the script's secrets in the value before it is written, so JSON's escapes can't hide one", async () => {
      const telemetry = await started({ ...SERVICE, secrets: ['pa"ss', 'hunter2'] }, systemLog().log, {
        capture: 'all',
        captureWhen: 'always',
      });
      await telemetry.forComponent(WORKFLOW).span('run', {}, (span) => {
        capture(span, 'params', () => ({ 'tessere.params': { password: 'pa"ss', note: 'hunter2' } }));
        traced(span, { login: 'pa"ss' });
      });
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('run').attributes);
      expect(JSON.parse(attributes['tessere.params'] as string)).toEqual({ password: SECRET_MASK, note: SECRET_MASK });
      expect(attributes['tessere.telemetry.login']).toBe(SECRET_MASK);
      expect(JSON.stringify(receiver.spans())).not.toMatch(/hunter2|pa\\+"ss/);
    });

    it('keeps to its budget, the first captured first, and counts what it left out', async () => {
      const telemetry = await started(SERVICE, systemLog().log, { capture: 'all', captureWhen: 'always' });
      await telemetry.forComponent(WORKFLOW).span('run', {}, (span) => {
        capture(span, 'outputs', () =>
          Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`tessere.output.${index}`, index])),
        );
      });
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('run').attributes);
      expect(attributes['tessere.output.31']).toBe(31);
      expect(attributes).not.toHaveProperty(['tessere.output.32']);
      expect(attributes['tessere.capture.dropped']).toBe(8);
    });

    it("leaves room within the SDK's limits: the count of attributes, less those the span has, and their length, as valid JSON", async () => {
      process.env.OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT = '10';
      process.env.OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT = '64';
      const telemetry = await started(SERVICE, systemLog().log, { capture: 'all', captureWhen: 'always' });
      await telemetry.forComponent(WORKFLOW).span('run', { attributes: { a: 1, b: 2, c: 3, d: 4 } }, (span) => {
        span.setAttributes({ e: 5 });
        capture(span, 'outputs', () => ({
          'tessere.output': { items: Array.from({ length: 50 }, (_, index) => `item ${index}`) },
          'tessere.output.1': 1,
          'tessere.output.2': 2,
          'tessere.output.3': 3,
        }));
      });
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('run').attributes);
      // Ten, less the seven it has, the component's two among them, less one for the count.
      expect(Object.keys(attributes)).toHaveLength(10);
      expect(attributes['tessere.capture.dropped']).toBe(2);
      const output = attributes['tessere.output'] as string;
      expect(output.length).toBeLessThanOrEqual(64);
      expect((JSON.parse(output) as { items: string[] }).items.at(-1)).toMatch(/^… \d+ more$/);
    });

    it('records the values the script names at once, as tessere.telemetry.<name>, cut', async () => {
      const telemetry = await started();
      await telemetry.forComponent(WORKFLOW).span('run', {}, (span) => {
        traced(span, { order: 3, stage: 'awaiting stock', items: ['kettle'], note: 'x'.repeat(5000), none: null });
      });
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('run').attributes);
      expect(attributes).toMatchObject({
        'tessere.telemetry.order': 3,
        'tessere.telemetry.stage': 'awaiting stock',
        'tessere.telemetry.items': ['kettle'],
      });
      expect(attributes['tessere.telemetry.note']).toHaveLength(4096);
      expect(attributes).not.toHaveProperty(['tessere.telemetry.none']);
    });

    it("builds nothing for a span that isn't sampled", async () => {
      process.env.OTEL_TRACES_SAMPLER = 'always_off';
      const telemetry = await started(SERVICE, systemLog().log, { capture: 'all', captureWhen: 'always' });
      let built = 0;
      const handle = telemetry.forComponent(WORKFLOW);
      await expect(
        handle.span('run', {}, (span) => {
          expect(captures(handle, 'params')).toBe(true);
          span.capture?.('params', () => {
            built += 1;
            return { 'tessere.params': 1 };
          });
          throw new Error('failed');
        }),
      ).rejects.toThrow();
      await telemetry.flush();

      expect(built).toBe(0);
      expect(receiver.spans()).toEqual([]);
    });

    it('records no values, and builds none, while telemetry is off', async () => {
      engine = new OpenTelemetry('false', { capture: 'all', captureWhen: 'always' });
      await engine.start(SERVICE, systemLog().log);
      const handle = engine.forComponent(WORKFLOW);

      expect(captures(handle, 'params')).toBe(false);
      let built = 0;
      await handle.span('run', {}, (span) => {
        capture(span, 'params', () => {
          built += 1;
          return {};
        });
        traced(span, { order: 3 });
      });
      expect(built).toBe(0);
    });

    it('adds nothing for a function that throws, and fails nothing', async () => {
      const telemetry = await started(SERVICE, systemLog().log, { capture: 'all', captureWhen: 'always' });
      await telemetry.forComponent(WORKFLOW).span('run', {}, (span) => {
        capture(span, 'params', () => {
          throw new Error('broken');
        });
        capture(span, 'results', () => ({ 'tessere.result': 'ok' }));
      });
      await telemetry.flush();

      expect(attributesOf(receiver.span('run').attributes)).toMatchObject({ 'tessere.result': 'ok' });
    });
  });

  describe('the session', () => {
    const WORKFLOW = { type: 'Workflow', id: 'order', package: { name: '@tessere/workflow', version: '0.1.0' } };

    // The executions of a service, as the runtime keeps them, and a service
    // that gives the session of the code running now, counting how often it
    // is asked.
    function withSessions(secrets: string[] = []): {
      service: TelemetryService;
      run: <T>(session: Session, fn: () => T) => T;
      asked: () => number;
    } {
      const store = new AsyncLocalStorage<Session>();
      let asked = 0;
      return {
        service: {
          ...SERVICE,
          secrets,
          session: () => {
            asked += 1;
            return store.getStore();
          },
        },
        run: (session, fn) => store.run(session, fn),
        asked: () => asked,
      };
    }

    it('goes on every span that starts in an execution, its id and each of its values, and on none outside', async () => {
      const { service, run } = withSessions();
      const telemetry = await started(service);
      const handle = telemetry.forComponent(WORKFLOW);
      const request = Object.freeze({ id: 'f3c1', requestId: 'r-1', attempt: 2, tags: ['a'], customer: { id: 7 } });
      const schedule = Object.freeze({ id: '9e07', requestId: 'clock-1' });

      handle.startSpan('outside').end();
      await run(request, () =>
        handle.span('listener', { attributes: { 'tessere.session.id': 'f3c1' } }, () =>
          handle.span('step', {}, () => handle.span('client', { kind: 'client' }, () => undefined)),
        ),
      );
      await run(schedule, () => handle.span('other run', {}, () => undefined));
      await telemetry.flush();

      expect(attributesOf(receiver.span('outside').attributes)).not.toHaveProperty(['tessere.session.id']);
      for (const name of ['listener', 'step', 'client']) {
        expect(attributesOf(receiver.span(name).attributes)).toMatchObject({
          'tessere.session.id': 'f3c1',
          'tessere.session.requestId': 'r-1',
          'tessere.session.attempt': 2,
          'tessere.session.tags': ['a'],
          'tessere.session.customer': '{"id":7}',
        });
        expect(attributesOf(receiver.span(name).attributes)).not.toHaveProperty(['tessere.session_dropped']);
      }
      expect(attributesOf(receiver.span('other run').attributes)).toMatchObject({
        'tessere.session.id': '9e07',
        'tessere.session.requestId': 'clock-1',
      });
    });

    it("masks the script's secrets in its values, and cuts them", async () => {
      process.env.OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT = '64';
      const { service, run } = withSessions(['hunter2']);
      const telemetry = await started(service);
      await run(Object.freeze({ id: 'f3c1', token: 'Bearer hunter2', note: 'x'.repeat(5000) }), () =>
        telemetry.forComponent(WORKFLOW).span('run', {}, () => undefined),
      );
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('run').attributes);
      expect(attributes['tessere.session.token']).toBe(`Bearer ${SECRET_MASK}`);
      expect(attributes['tessere.session.note']).toBe(`${'x'.repeat(63)}…`);
      expect(JSON.stringify(receiver.spans())).not.toMatch(/hunter2/);
    });

    it('takes 16 of its values, the first first, and counts those it leaves out', async () => {
      const { service, run } = withSessions();
      const telemetry = await started(service);
      const values = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`v${index}`, index]));
      await run(Object.freeze({ id: 'f3c1', ...values }), () =>
        telemetry.forComponent(WORKFLOW).span('run', {}, () => undefined),
      );
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('run').attributes);
      expect(attributes['tessere.session.v15']).toBe(15);
      expect(attributes).not.toHaveProperty(['tessere.session.v16']);
      expect(attributes['tessere.session_dropped']).toBe(4);
    });

    it('keeps what a span started with under the names of the session, and counts nothing twice', async () => {
      const { service, run } = withSessions();
      const telemetry = await started(service);
      const values = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`v${index}`, index]));
      const session = Object.freeze({ id: 'f3c1', note: 'from the session', ...values });
      // A component's own value, under a name the engine would set too.
      const given = {
        ...sessionAttributes(session),
        'tessere.session.v18': 18,
        'tessere.session.note': 'as the component gave it',
      };
      await run(session, () =>
        telemetry.forComponent(WORKFLOW).span('listener', { attributes: given }, () => undefined),
      );
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('listener').attributes);
      expect(attributes['tessere.session.note']).toBe('as the component gave it');
      expect(attributes['tessere.session.v18']).toBe(18);
      // The note and v0 to v14 fill the 16; v15 to v19 are left out, but for
      // v18, which the span has.
      expect(attributes['tessere.session.v14']).toBe(14);
      expect(attributes).not.toHaveProperty(['tessere.session.v15']);
      expect(attributes['tessere.session_dropped']).toBe(4);
    });

    it('is counted among the attributes of a span, so that what it captures leaves room for it', async () => {
      process.env.OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT = '30';
      const { service, run } = withSessions();
      const telemetry = await started(service, systemLog().log, { capture: 'all', captureWhen: 'always' });
      const session = Object.freeze({ id: 'f3c1', requestId: 'r-1', tenant: 'acme' });
      await run(session, () =>
        telemetry.forComponent(WORKFLOW).span('listener', { attributes: sessionAttributes(session) }, (span) => {
          capture(span, 'outputs', () =>
            Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`tessere.output.${index}`, index])),
          );
        }),
      );
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('listener').attributes);
      // Thirty, less the five it has, the component's two, the session's id,
      // its requestId and its tenant, less one for the count: 24 captured.
      expect(Object.keys(attributes)).toHaveLength(30);
      expect(attributes['tessere.session.tenant']).toBe('acme');
      expect(attributes['tessere.output.23']).toBe(23);
      expect(attributes).not.toHaveProperty(['tessere.output.24']);
      expect(attributes['tessere.capture.dropped']).toBe(16);
    });

    it("yields to the span's count limit, leaving room for what the component sets after the span starts", async () => {
      process.env.OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT = '24';
      const { service, run } = withSessions();
      const telemetry = await started(service);
      const values = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`v${index}`, index]));
      await expect(
        run(Object.freeze({ id: 'f3c1', ...values }), () =>
          telemetry
            .forComponent(WORKFLOW)
            .span(
              'listener',
              { kind: 'server', attributes: { 'http.request.method': 'GET', 'url.path': '/' } },
              (span) => {
                span.setAttributes({ 'http.response.status_code': 500, 'tessere.outcome': 'failed' });
                throw Object.assign(new Error('failed'), { code: 'BROKEN' });
              },
            ),
        ),
      ).rejects.toThrow('failed');
      await telemetry.flush();

      const attributes = attributesOf(receiver.span('listener').attributes);
      // 24, less the four it started with, less 16 for what the component
      // sets after: four, the id, two values and the count.
      expect(attributes).toMatchObject({
        'tessere.session.id': 'f3c1',
        'tessere.session.v0': 0,
        'tessere.session.v1': 1,
        'tessere.session_dropped': 18,
        'http.response.status_code': 500,
        'tessere.outcome': 'failed',
        'error.type': 'BROKEN',
      });
      expect(attributes).not.toHaveProperty(['tessere.session.v2']);
    });

    it('keeps its id first, when the limit leaves room for nothing else', async () => {
      process.env.OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT = '20';
      const { service, run } = withSessions();
      const telemetry = await started(service);
      await run(Object.freeze({ id: 'f3c1', requestId: 'r-1' }), () =>
        telemetry.forComponent(WORKFLOW).span('run', { attributes: { a: 1 } }, () => undefined),
      );
      await telemetry.flush();

      // 20, less the three it started with, less 16: room for the id alone.
      const attributes = attributesOf(receiver.span('run').attributes);
      expect(attributes['tessere.session.id']).toBe('f3c1');
      expect(attributes).not.toHaveProperty(['tessere.session.requestId']);
      expect(attributes).not.toHaveProperty(['tessere.session_dropped']);
    });

    it('is written once for each session, however many of its spans record', async () => {
      const { service, run } = withSessions();
      const telemetry = await started(service);
      const handle = telemetry.forComponent(WORKFLOW);
      let reads = 0;
      const session = Object.freeze({
        id: 'f3c1',
        get requestId() {
          reads += 1;
          return 'r-1';
        },
      });
      await run(session, () => handle.span('first', {}, () => handle.span('second', {}, () => undefined)));
      await run(session, () => handle.span('third', {}, () => undefined));
      await telemetry.flush();

      expect(reads).toBe(1);
      expect(attributesOf(receiver.span('third').attributes)).toMatchObject({ 'tessere.session.requestId': 'r-1' });
    });

    it("isn't asked for while telemetry is off, nor for a span that isn't sampled", async () => {
      const off = withSessions();
      engine = new OpenTelemetry('false');
      await engine.start(off.service, systemLog().log);
      const handle = engine.forComponent(WORKFLOW);
      await off.run(Object.freeze({ id: 'f3c1' }), () => handle.span('run', {}, () => undefined));
      expect(off.asked()).toBe(0);
      await engine.flush();

      process.env.OTEL_TRACES_SAMPLER = 'always_off';
      const unsampled = withSessions();
      const telemetry = await started(unsampled.service);
      await unsampled.run(Object.freeze({ id: 'f3c1' }), () =>
        telemetry.forComponent(WORKFLOW).span('run', {}, () => undefined),
      );
      await telemetry.flush();
      expect(unsampled.asked()).toBe(0);
      expect(receiver.spans()).toEqual([]);
    });

    it('is given to sink-otel for its records as its spans carry it, masked, cut and capped, and written once for both (TOTEL-019)', async () => {
      process.env.OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT = '64';
      const { service, run } = withSessions(['hunter2']);
      const telemetry = await started(service);
      let reads = 0;
      const values = Object.fromEntries(Array.from({ length: 18 }, (_, index) => [`v${index}`, index]));
      const session = Object.freeze({
        id: 'f3c1',
        get token() {
          reads += 1;
          return 'Bearer hunter2';
        },
        note: 'x'.repeat(5000),
        ...values,
      });
      await run(session, () => telemetry.forComponent(WORKFLOW).span('run', {}, () => undefined));

      const written = telemetry.sessionTelemetry(session);
      expect(written.attributes).toMatchObject({
        'tessere.session.id': 'f3c1',
        'tessere.session.token': `Bearer ${SECRET_MASK}`,
        'tessere.session.note': `${'x'.repeat(63)}…`,
        'tessere.session.v13': 13,
      });
      expect(written.attributes).not.toHaveProperty(['tessere.session.v14']);
      expect(written.dropped).toEqual([
        'tessere.session.v14',
        'tessere.session.v15',
        'tessere.session.v16',
        'tessere.session.v17',
      ]);
      expect(telemetry.sessionTelemetry(session)).toBe(written);
      expect(reads).toBe(1);

      // The record's other attributes are exported as they are given.
      await telemetry.exportLogs(
        [
          {
            timestamp: Date.now(),
            severityNumber: 9,
            severityText: 'INFO',
            body: 'The request was answered',
            attributes: { ...written.attributes, message: 'as given' },
          },
        ],
        { name: '@tessere/sink-otel' },
      );
      await telemetry.flush();
      const [exported] = receiver.logs();
      expect(attributesOf(exported?.attributes ?? [])).toMatchObject({
        'tessere.session.token': `Bearer ${SECRET_MASK}`,
        message: 'as given',
      });
      expect(JSON.stringify([receiver.spans(), receiver.logs()])).not.toMatch(/hunter2/);
    });

    it('adds nothing, and fails nothing, when the service fails to give the session', async () => {
      const telemetry = await started({
        ...SERVICE,
        session: () => {
          throw new Error('broken');
        },
      });
      await telemetry.forComponent(WORKFLOW).span('run', {}, () => undefined);
      await telemetry.flush();

      expect(attributesOf(receiver.span('run').attributes)).not.toHaveProperty(['tessere.session.id']);
    });
  });

  describe('in library mode', () => {
    it("records through the application's SDK, and registers nothing of its own", async () => {
      const exporter = new InMemorySpanExporter();
      const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
      trace.setGlobalTracerProvider(provider);
      context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
      try {
        const { log, written } = systemLog();
        engine = new OpenTelemetry(true, { register: false });
        const handle = engine.forComponent(CONNECTOR);
        await engine.start(SERVICE, log);
        // The application's SDK batches what the engine gives it.
        expect(engine.logBatch).toBeUndefined();

        await handle.span('outer', {}, () => handle.span('inner', {}, () => undefined));
        await engine.exportLogs(
          [{ timestamp: Date.now(), severityNumber: 9, severityText: 'INFO', body: 'x', attributes: {} }],
          {
            name: '@tessere/sink-otel',
          },
        );
        await engine.flush();
        // The application's provider is still the global one.
        trace.getTracer('app').startSpan('the application').end();

        const spans = exporter.getFinishedSpans();
        expect(spans.map(({ name }) => name)).toEqual(['inner', 'outer', 'the application']);
        expect(spans[0]?.parentSpanContext?.spanId).toBe(spans[1]?.spanContext().spanId);
        expect(written).toEqual([
          {
            level: 'info',
            message: "Telemetry is on, through the application's OpenTelemetry SDK",
            event: { capture: 'none', captureWhen: 'failed', captureHeaders: 'none' },
          },
        ]);
        expect(receiver.received).toEqual([]);
      } finally {
        await provider.shutdown();
        trace.disable();
        context.disable();
      }
    });
  });
});
