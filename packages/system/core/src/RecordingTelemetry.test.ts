import { describe, expect, it } from '@jest/globals';
import { DomainError } from './Error';
import type { Session } from './ExecutionContext';
import { RecordingTelemetry } from './RecordingTelemetry';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';

class Rejected extends DomainError {
  readonly code = 'ORDER_REJECTED';
}

describe('RecordingTelemetry', () => {
  it('records a span with its kind, its attributes and the component that started it', async () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('HttpConnector', 'warehouse');
    await telemetry.span(
      'GET',
      { kind: 'client', attributes: { 'http.request.method': 'GET', absent: undefined } },
      () => {
        return 'done';
      },
    );

    expect(recording.spans).toEqual([
      expect.objectContaining({
        name: 'GET',
        kind: 'client',
        component: { type: 'HttpConnector', id: 'warehouse' },
        parentSpanId: undefined,
        remoteParent: false,
        attributes: {
          'tessere.component.type': 'HttpConnector',
          'tessere.component.id': 'warehouse',
          'http.request.method': 'GET',
        },
        failure: undefined,
      }),
    ]);
    const [span] = recording.spans;
    expect(span?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(span?.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(span?.endTime).toBeGreaterThanOrEqual(span?.startTime ?? Infinity);
  });

  it("leaves out an instance's id it doesn't have", async () => {
    const recording = new RecordingTelemetry();
    await recording.handle('LogStep').span('step', {}, () => undefined);
    expect(recording.spans[0]?.attributes).toEqual({ 'tessere.component.type': 'LogStep' });
  });

  it('nests the spans that start while a span is current, across await and between components', async () => {
    const recording = new RecordingTelemetry();
    const workflow = recording.handle('Workflow', 'order');
    const connector = recording.handle('HttpConnector', 'warehouse');
    await workflow.span('workflow order', {}, async () => {
      await Promise.all([
        connector.span('GET', { kind: 'client' }, async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }),
        connector.span('POST', { kind: 'client' }, () => undefined),
      ]);
    });

    const [root] = recording.named('workflow order');
    expect(root).toBeDefined();
    if (root === undefined) {
      return;
    }
    expect(
      recording
        .childrenOf(root)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(['GET', 'POST']);
    expect(recording.named('GET')[0]?.traceId).toBe(root.traceId);
    expect(recording.current()).toBeUndefined();
  });

  it('gives the trace and span of the code running now', async () => {
    const recording = new RecordingTelemetry();
    const ids = await recording.handle('Workflow').span('work', {}, () => recording.current());
    expect(ids).toEqual({ traceId: recording.spans[0]?.traceId, spanId: recording.spans[0]?.spanId, sampled: true });
  });

  it("continues the trace of an incoming event's traceparent", async () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('HttpListener', 'api');
    const parent = telemetry.extract({ traceparent: `00-${TRACE_ID}-${SPAN_ID}-01` });
    await telemetry.span('GET /orders', { kind: 'server', parent }, () => undefined);

    expect(recording.spans[0]).toEqual(
      expect.objectContaining({ traceId: TRACE_ID, parentSpanId: SPAN_ID, remoteParent: true }),
    );
  });

  it('reads the first traceparent of a list of headers, in any case', () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('HttpListener', 'api');
    expect(telemetry.extract({ traceparent: [`00-${TRACE_ID.toUpperCase()}-${SPAN_ID}-00`] })).toBeDefined();
  });

  it.each([
    ['no traceparent', {}],
    ['one that is malformed', { traceparent: 'not-a-traceparent' }],
    ['version ff', { traceparent: `ff-${TRACE_ID}-${SPAN_ID}-01` }],
    ['a trace id of zeros', { traceparent: `00-${'0'.repeat(32)}-${SPAN_ID}-01` }],
    ['a span id of zeros', { traceparent: `00-${TRACE_ID}-${'0'.repeat(16)}-01` }],
  ])('extracts nothing from %s', (_what, carrier) => {
    expect(new RecordingTelemetry().handle('HttpListener').extract(carrier)).toBeUndefined();
  });

  it('starts a new trace for a root span, with a link to the incoming one', async () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('HttpListener', 'api');
    const parent = telemetry.extract({ traceparent: `00-${TRACE_ID}-${SPAN_ID}-01` });
    await telemetry.span('outer', {}, () => telemetry.span('run', { root: true, parent }, () => undefined));

    const [, run] = recording.spans;
    expect(run?.traceId).not.toBe(TRACE_ID);
    expect(run?.parentSpanId).toBeUndefined();
    expect(run?.links).toEqual([{ traceId: TRACE_ID, spanId: SPAN_ID, sampled: true }]);
  });

  it('keeps the links a span is given', async () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('Workflow');
    const link = telemetry.extract({ traceparent: `00-${TRACE_ID}-${SPAN_ID}-00` });
    await telemetry.span('resumed', { links: link === undefined ? [] : [link] }, () => undefined);
    expect(recording.spans[0]?.links).toEqual([{ traceId: TRACE_ID, spanId: SPAN_ID, sampled: false }]);
  });

  it('writes the traceparent of the current span, and nothing outside one', async () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('HttpConnector', 'warehouse');
    const outside: Record<string, string> = {};
    telemetry.inject(outside);
    expect(outside).toEqual({});

    const headers: Record<string, string> = {};
    await telemetry.span('GET', { kind: 'client' }, () => {
      telemetry.inject(headers);
    });
    const [span] = recording.spans;
    expect(headers).toEqual({ traceparent: `00-${span?.traceId ?? ''}-${span?.spanId ?? ''}-01` });
  });

  it('marks a span failed when its function throws, and throws on', async () => {
    const recording = new RecordingTelemetry();
    await expect(
      recording.handle('Workflow', 'order').span('workflow order', {}, () => {
        throw new Rejected('The order was rejected');
      }),
    ).rejects.toThrow('The order was rejected');
    expect(recording.spans[0]?.failure).toEqual({ type: 'ORDER_REJECTED', message: 'The order was rejected' });
    expect(recording.spans[0]?.endTime).toBeDefined();
  });

  it('records a failure without a message', () => {
    const recording = new RecordingTelemetry();
    const span = recording.handle('HttpListener').startSpan('GET');
    span.fail('500');
    expect(recording.spans[0]?.failure).toEqual({ type: '500' });
  });

  it('changes a span until it ends, and not after', () => {
    const recording = new RecordingTelemetry();
    const span = recording.handle('HttpListener', 'api').startSpan('GET', { kind: 'server', startTime: 1_000 });
    expect(span.isRecording()).toBe(true);
    span.setName('GET /orders/{id}');
    span.setAttributes({ 'http.route': '/orders/{id}' });
    span.end(2_000);
    span.setName('late');
    span.setAttributes({ late: true });
    span.fail(new Error('late'));
    span.end(3_000);

    expect(span.isRecording()).toBe(false);
    expect(recording.spans[0]).toEqual(
      expect.objectContaining({
        name: 'GET /orders/{id}',
        startTime: 1_000,
        endTime: 2_000,
        failure: undefined,
        attributes: expect.objectContaining({ 'http.route': '/orders/{id}' }) as unknown,
      }),
    );
  });

  it('ends a span whose start it was given on the clock of its start, never before it', () => {
    const recording = new RecordingTelemetry();
    const handle = recording.handle('HttpListener', 'api');
    // A request's arrival, which a listener takes from the performance
    // clock, to a fraction of a millisecond.
    const arrived = performance.timeOrigin + performance.now();
    handle.startSpan('arrived', { kind: 'server', startTime: arrived }).end();
    // A start in the future, from a clock that runs ahead.
    handle.startSpan('ahead', { startTime: arrived + 60_000 }).end();

    const [now, ahead] = recording.spans;
    expect(now?.endTime).toBeGreaterThanOrEqual(arrived);
    expect(ahead?.endTime).toBe(arrived + 60_000);
  });

  it('runs code in a span that was started on its own', async () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('HttpListener', 'api');
    const span = telemetry.startSpan('GET');
    await span.run(() => telemetry.span('child', {}, () => undefined));
    span.end();
    expect(recording.named('child')[0]?.parentSpanId).toBe(recording.named('GET')[0]?.spanId);
  });

  it('records the values of instruments, without the attributes that are undefined', () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('HttpListener', 'api');
    const duration = { description: 'Duration of HTTP server requests', duration: true };
    telemetry
      .histogram('http.server.request.duration', duration)
      .record(3.2, { 'http.route': '/a', absent: undefined });
    telemetry.counter('runs', { description: 'Runs' }).add(1);
    telemetry.upDownCounter('active', { description: 'Active' }).add(-1);

    expect(recording.values('http.server.request.duration')).toEqual([
      {
        instrument: 'http.server.request.duration',
        kind: 'histogram',
        options: duration,
        component: { type: 'HttpListener', id: 'api' },
        value: 3.2,
        attributes: { 'http.route': '/a' },
      },
    ]);
    expect(recording.measurements.map(({ kind, value }) => [kind, value])).toEqual([
      ['histogram', 3.2],
      ['counter', 1],
      ['upDownCounter', -1],
    ]);
  });

  it('asks observable instruments for their values when metrics are collected', () => {
    const recording = new RecordingTelemetry();
    let idle = 2;
    recording
      .handle('PostgresConnector', 'shop')
      .observableUpDownCounter('db.client.connection.count', { description: 'Connections' }, (record) => {
        record(idle, { 'db.client.connection.state': 'idle' });
      });
    expect(recording.measurements).toEqual([]);
    recording.collect();
    idle = 1;
    recording.collect();
    expect(recording.values('db.client.connection.count').map(({ value }) => value)).toEqual([2, 1]);
  });

  it('records the services it starts for, and counts its flushes', async () => {
    const recording = new RecordingTelemetry();
    await recording.start({ name: 'Orders' });
    await recording.flush();
    expect(recording.services).toEqual([{ name: 'Orders' }]);
    expect(recording.flushes).toBe(1);
  });

  it('gives handles that are off while it is disabled, but still record what they are asked to', async () => {
    const recording = new RecordingTelemetry(false);
    const telemetry = recording.handle('Workflow');
    expect(telemetry.enabled).toBe(false);
    await telemetry.span('work', {}, () => undefined);
    telemetry.histogram('work.duration', { description: 'How long work takes', duration: true }).record(1);
    // A component that checks `enabled` records nothing; one that doesn't is seen.
    expect(recording.spans.map(({ name }) => name)).toEqual(['work']);
    expect(recording.measurements.map(({ instrument }) => instrument)).toEqual(['work.duration']);
  });

  describe('capture', () => {
    const PARAMS = { 'tessere.params': { id: 3, card: '‹sensitive›' } };

    it('captures nothing by default: no kind is captured, and no function is kept or called', async () => {
      const recording = new RecordingTelemetry();
      const telemetry = recording.handle('Workflow', 'order');
      expect(telemetry.captures?.('params')).toBe(false);
      await expect(
        telemetry.span('run', {}, (span) => {
          span.capture?.('params', () => PARAMS);
          throw new Error('failed');
        }),
      ).rejects.toThrow();
      expect(recording.captureCalls).toBe(1);
      expect(recording.capturesBuilt).toBe(0);
      expect(recording.spans[0]?.captured).toEqual([]);
    });

    it('records the kinds it captures on a span that failed, written as the engine writes them', async () => {
      const recording = new RecordingTelemetry(true, { capture: ['params'] });
      const telemetry = recording.handle('Workflow', 'order');
      await expect(
        telemetry.span('run', {}, (span) => {
          span.capture?.('params', () => PARAMS);
          span.capture?.('results', () => ({ 'tessere.result': 'never' }));
          throw new Error('failed');
        }),
      ).rejects.toThrow();
      const [span] = recording.spans;
      expect(span?.attributes['tessere.params']).toBe('{"id":3,"card":"‹sensitive›"}');
      expect(span?.attributes).not.toHaveProperty(['tessere.result']);
      expect(span?.captured).toEqual([{ kind: 'params', values: PARAMS }]);
      expect(recording.capturesBuilt).toBe(1);
    });

    it("builds nothing for a span that succeeded, under 'failed'", async () => {
      const recording = new RecordingTelemetry(true, { capture: 'all' });
      await recording.handle('Workflow', 'order').span('run', {}, (span) => {
        span.capture?.('params', () => PARAMS);
      });
      expect(recording.capturesBuilt).toBe(0);
      expect(recording.spans[0]?.attributes).not.toHaveProperty(['tessere.params']);
    });

    it("records what a span that its protocol refused captured, under 'failed', without failing it", () => {
      const recording = new RecordingTelemetry(true, { capture: ['requests'] });
      const telemetry = recording.handle('HttpListener', 'api');
      for (const refused of [true, false]) {
        const span = telemetry.startSpan('request', { kind: 'server' });
        span.capture?.('requests', () => ({ 'http.response.body.content': { message: 'No such order' } }));
        if (refused) {
          span.refuse?.();
        }
        span.end();
        // Once it has ended, refusing it changes nothing.
        span.refuse?.();
      }
      const [refused, answered] = recording.spans;
      expect(refused).toMatchObject({ refused: true, failure: undefined });
      expect(refused?.attributes['http.response.body.content']).toBe('{"message":"No such order"}');
      expect(answered?.refused).toBe(false);
      expect(answered?.attributes).not.toHaveProperty(['http.response.body.content']);
      expect(recording.capturesBuilt).toBe(1);
    });

    it("records on every span, under 'always', within the budget", async () => {
      const recording = new RecordingTelemetry(true, { capture: 'all', when: 'always' });
      await recording.handle('Workflow', 'order').span('run', {}, (span) => {
        span.capture?.('outputs', () =>
          Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`tessere.output.${index}`, index])),
        );
      });
      expect(recording.spans[0]?.attributes).toMatchObject({
        'tessere.output.0': 0,
        'tessere.capture.dropped': 8,
      });
    });

    it('captures nothing while it is off', () => {
      const recording = new RecordingTelemetry(false, { capture: 'all' });
      expect(recording.handle('Workflow').captures?.('params')).toBe(false);
    });

    it('records the values the script names at once, as tessere.telemetry.<name>', async () => {
      const recording = new RecordingTelemetry();
      await recording.handle('Workflow', 'order').span('run', {}, (span) => {
        span.traced?.({ order: 3, stage: 'awaiting stock', none: null });
      });
      expect(recording.spans[0]?.attributes).toMatchObject({
        'tessere.telemetry.order': 3,
        'tessere.telemetry.stage': 'awaiting stock',
      });
      expect(recording.spans[0]?.attributes).not.toHaveProperty(['tessere.telemetry.none']);
    });
  });

  it('records the session each span starts in, from the service it starts for', async () => {
    const recording = new RecordingTelemetry();
    const telemetry = recording.handle('Workflow', 'order');
    const running: { session?: Session } = {};
    telemetry.startSpan('before start').end();
    await recording.start({ session: () => running.session });
    telemetry.startSpan('outside').end();
    running.session = Object.freeze({ id: 'f3c1', requestId: 'r-1' });
    await telemetry.span('inside', {}, () => undefined);
    expect(recording.named('before start')[0]?.session).toBeUndefined();
    expect(recording.named('outside')[0]?.session).toBeUndefined();
    expect(recording.named('inside')[0]?.session).toEqual({ id: 'f3c1', requestId: 'r-1' });
    expect(recording.named('inside')[0]?.attributes).not.toHaveProperty(['tessere.session.requestId']);
  });
});
