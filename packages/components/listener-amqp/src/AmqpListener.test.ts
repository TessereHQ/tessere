import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IEventEmitter,
  ILogger,
  IResolver,
  ListenerContext,
  LogInput,
  RecordedSpan,
  Session,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import type {
  AmqpConsumerOptions,
  AmqpDelivery,
  ConsumedMessage,
  ConsumerHandlers,
  Settlement,
  Subscription,
} from '@tessere/amqp';

// The listener around a stand-in for @tessere/amqp's consumer: the test
// delivers the messages, as the broker would, and sees how the listener
// settles each. @tessere/amqp's own tests run the consumer against a broker
// that runs in the test.

type FakeConsumer = {
  options: AmqpConsumerOptions | undefined;
  subscriptions: readonly Subscription[];
  handlers: ConsumerHandlers | undefined;
  startError: Error | undefined;
  paused: number;
  stopped: number;
};

let consumer: FakeConsumer;

jest.unstable_mockModule('./Client', () => ({
  createConsumer: (options: AmqpConsumerOptions) => {
    consumer.options = options;
    return {
      start: (subscriptions: readonly Subscription[], handlers: ConsumerHandlers) => {
        consumer.subscriptions = subscriptions;
        consumer.handlers = handlers;
        return consumer.startError === undefined ? Promise.resolve() : Promise.reject(consumer.startError);
      },
      pause: () => {
        consumer.paused += 1;
      },
      stop: () => {
        consumer.stopped += 1;
        return Promise.resolve();
      },
    };
  },
}));

const { AmqpListener } = await import('./AmqpListener');
const { AmqpRoute } = await import('./AmqpRoute');
const { AgentCall, WorkflowCall } = await import('./WorkflowCall');
type Config = ConstructorParameters<typeof AmqpListener>[1];
type RouteOptions = NonNullable<ConstructorParameters<typeof AmqpRoute>[2]>;

class Logs implements ILogger {
  readonly entries: { level: string; message: string; details: unknown }[] = [];
  private log(level: string, message: string, details?: unknown): void {
    this.entries.push({ level, message, details });
  }
  trace = (message: string, details?: LogInput) => {
    this.log('trace', message, details);
  };
  debug = (message: string, details?: LogInput) => {
    this.log('debug', message, details);
  };
  info = (message: string, details?: LogInput) => {
    this.log('info', message, details);
  };
  warn = (message: string, details?: LogInput) => {
    this.log('warn', message, details);
  };
  error = (message: string, details?: LogInput) => {
    this.log('error', message, details);
  };
  fatal = (message: string, details?: LogInput) => {
    this.log('fatal', message, details);
  };
  messages(): string[] {
    return this.entries.map(({ message }) => message);
  }
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  // The span current when each was emitted, which its record carries.
  readonly spanIds: (string | undefined)[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
    this.spanIds.push(telemetry.current()?.spanId);
  }
  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }
  data(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

type Run = { values: ExecutionValues; set: Record<string, unknown> };

// Executions as the runtime starts them: with the message, and the session
// the mapping gives. The first `failures` can't keep a result: a fault the
// script did not cause.
function contextOf(resolve: WorkflowResolver, failures = 0): ListenerContext & { runs: Run[] } {
  let left = failures;
  const runs: Run[] = [];
  const execute: ExecutionStarter = async (input, fn) => {
    const id = `s${String(runs.length + 1)}`;
    const base: ExecutionValues = { config: { region: 'eu' }, ...input.values, session: { id } };
    let session: Record<string, unknown> = { id };
    let sessionError: string | undefined;
    try {
      session = { id, ...((await input.session?.resolve(base)) as object | undefined) };
    } catch (error) {
      sessionError = (error as Error).message;
    }
    const run: Run = { values: { ...base, session }, set: {} };
    runs.push(run);
    return fn({
      session: session as Session,
      ...(sessionError === undefined ? {} : { sessionError }),
      // What the run sets is read back, as the runtime's executions give it.
      values: () => ({ ...run.values, ...run.set }),
      set: (name, value) => {
        if (left > 0) {
          left -= 1;
          throw new Error('The store is gone');
        }
        run.set[name] = value;
      },
    });
  };
  return { config: { region: 'eu' }, execute, workflowResolver: resolve, runs };
}

function resolverOf(answer: (id: string, params: WorkflowRequest) => Promise<unknown> = () => Promise.resolve('done')) {
  const calls: [string, WorkflowRequest][] = [];
  const resolve: WorkflowResolver = (id, params) => {
    calls.push([id, params]);
    return answer(id, params);
  };
  return { calls, resolve };
}

async function until(condition: () => boolean, timeout = 5_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) {
      throw new Error('The condition never held');
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function message(
  id: string,
  value: unknown,
  fields: Partial<ConsumedMessage> = {},
  address = '/queues/orders',
): ConsumedMessage {
  const body = bytes(typeof value === 'string' ? value : JSON.stringify(value));
  return {
    address,
    body: { kind: 'data', bytes: body },
    messageId: id,
    correlationId: null,
    subject: 'OrderPlaced',
    replyTo: null,
    to: null,
    contentType: 'application/json',
    creationTime: Date.UTC(2026, 10, 30, 9, 30),
    properties: {},
    annotations: {},
    durable: true,
    priority: 4,
    deliveryCount: 0,
    size: body.byteLength,
    ...fields,
  };
}

// The deliveries given to the listener, and how each was settled.
type Given = AmqpDelivery & { controller: AbortController; settled: [Settlement, string | undefined][] };

let given: Given[];

function deliver(delivered: ConsumedMessage): Given {
  const controller = new AbortController();
  const settled: [Settlement, string | undefined][] = [];
  const delivery: Given = {
    message: delivered,
    signal: controller.signal,
    controller,
    settled,
    settle: (settlement, reason) => {
      if (settled.length > 0 || controller.signal.aborted) {
        return false;
      }
      settled.push([settlement, reason]);
      return true;
    },
  };
  given.push(delivery);
  handlers().message(delivery);
  return delivery;
}

// The condition of a route of the subject a message gives.
const ofSubject = (subject: string): IResolver => ({
  resolve: (context) => Promise.resolve((context.message as { subject: string }).subject === subject),
});

// The parameters of an order, from the message's value.
const order: IResolver = {
  resolve: (context) => {
    const { value } = context.message as { value: { orderId: string } };
    return Promise.resolve({ orderId: value.orderId });
  },
};

let logs: Logs;
let events: Events;
let telemetry: RecordingTelemetry;

function route(id: string, options: Partial<RouteOptions> = {}, address = '/queues/orders') {
  return new AmqpRoute(id, address, { workflow: new WorkflowCall(`${id}-workflow`, order), retryDelay: 1, ...options });
}

// The spans that are children of a span, which the test expects to be there.
function childrenOf(span: RecordedSpan | undefined): RecordedSpan[] {
  if (span === undefined) {
    throw new Error('There is no such span');
  }
  return telemetry.childrenOf(span);
}

// Where a block is written, as the DSL gives it, with the line counted from 0.
const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });

function listener(
  config: Partial<Config> = {},
  routes = [route('placed', { condition: ofSubject('OrderPlaced') })],
  session?: IResolver,
  traced?: readonly string[] | Readonly<Record<string, IResolver>>,
) {
  const made = new AmqpListener('shop', { brokers: 'rabbit:5672', ...config }, logs, events, {
    description: "The shop's orders",
    session,
    traced,
    telemetry: telemetry.handle('AmqpListener', 'shop'),
    source: at(9),
  });
  made.setRoutes(routes);
  return made;
}

beforeEach(() => {
  logs = new Logs();
  events = new Events();
  telemetry = new RecordingTelemetry();
  given = [];
  consumer = {
    options: undefined,
    subscriptions: [],
    handlers: undefined,
    startError: undefined,
    paused: 0,
    stopped: 0,
  };
});

function handlers(): ConsumerHandlers {
  if (consumer.handlers === undefined) {
    throw new Error('The listener has not started its consumer');
  }
  return consumer.handlers;
}

describe('AmqpListener', () => {
  it('names itself and keeps its settings', () => {
    const shop = listener();
    expect([shop.getId(), shop.getType(), shop.getDescription()]).toEqual([
      'shop',
      'AmqpListener',
      "The shop's orders",
    ]);
    expect(shop.getConfig()).toEqual({ brokers: 'rabbit:5672' });
  });

  it.each([
    [{ prefetch: 0 }, 'prefetch must be a whole number, 1 or more'],
    [{ concurrency: 1.5 }, 'concurrency must be a whole number, 1 or more'],
    [{ drainTimeout: -1 }, 'drainTimeout must be a whole number, 0 or more'],
    [{ ssl: 'sometimes' }, 'ssl must be one of disable, require, verify'],
  ])('refuses %j', (config, error) => {
    expect(() => listener(config as never)).toThrow(`AmqpListener 'shop': ${error}`);
  });

  it('warns of a password sent unencrypted', () => {
    listener({ user: 'shop', password: 'secret' });
    expect(logs.entries).toEqual([
      {
        level: 'warn',
        message: `AmqpListener 'shop': sasl = "plain" without ssl sends the password unencrypted`,
        details: { listener: 'shop' },
      },
    ]);
  });

  it('refuses routes of one address that read it in different formats', () => {
    expect(() => listener({}, [route('placed'), route('raw', { format: 'text' })])).toThrow(
      "AmqpListener 'shop': the routes 'placed' and 'raw' read the address '/queues/orders' in different formats",
    );
  });

  it("reads its routes' addresses, each once, with the credit it gives", async () => {
    const shop = listener({ prefetch: 3 }, [
      route('placed', { condition: ofSubject('OrderPlaced') }),
      route('cancelled'),
      route('returns', {}, '/queues/returns'),
    ]);
    await shop.start(contextOf(resolverOf().resolve));
    expect(consumer.options).toMatchObject({
      name: 'shop',
      what: "AmqpListener 'shop'",
      logFields: { listener: 'shop' },
      connection: { brokers: [{ host: 'rabbit', port: 5672 }], sasl: 'anonymous' },
    });
    expect(consumer.subscriptions).toEqual([
      { address: '/queues/orders', prefetch: 3 },
      { address: '/queues/returns', prefetch: 3 },
    ]);
    expect(logs.entries).toEqual([
      {
        level: 'info',
        message: 'The AMQP listener started',
        details: { listener: 'shop', addresses: ['/queues/orders', '/queues/returns'] },
      },
    ]);
    await expect(shop.start(contextOf(resolverOf().resolve))).rejects.toThrow("AmqpListener 'shop' is already started");
    await shop.stop();
    expect(consumer.stopped).toBe(1);
  });

  it('refuses two routes with one id, and fails as its consumer does, and can then start again', async () => {
    await expect(
      listener({}, [route('placed'), route('placed')]).start(contextOf(resolverOf().resolve)),
    ).rejects.toThrow("AmqpListener 'shop' has two routes with the id 'placed'");
    const shop = listener();
    consumer.startError = new Error('no queue');
    await expect(shop.start(contextOf(resolverOf().resolve))).rejects.toThrow('no queue');
    consumer.startError = undefined;
    await shop.start(contextOf(resolverOf().resolve));
    await shop.stop();
  });

  it('consumes nothing when it is turned off', async () => {
    const shop = new AmqpListener('shop', { brokers: 'rabbit' }, logs, events, { enabled: false });
    shop.setRoutes([route('placed')]);
    await shop.start(contextOf(resolverOf().resolve));
    expect(consumer.options).toBeUndefined();
    expect(logs.messages()).toEqual(['The AMQP listener is disabled, so it consumes nothing']);
    await shop.stop();
  });

  it('handles a message in an execution of its own, with the workflow its route calls, and accepts it', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ status: 'fulfilled' }));
    const context = contextOf(resolve);
    const session: IResolver = {
      resolve: (values) =>
        Promise.resolve({ correlationId: (values.message as { correlationId: string }).correlationId }),
    };
    const shop = listener({}, undefined, session);
    await shop.start(context);
    const delivery = deliver(
      message(
        'm-41',
        { orderId: 'o-41' },
        {
          correlationId: 'c-1',
          properties: { type: 'order' },
          annotations: { 'x-routing-key': 'order.placed' },
          deliveryCount: 1,
        },
      ),
    );
    await until(() => delivery.settled.length === 1);
    expect(delivery.settled).toEqual([['accept', undefined]]);
    expect(calls).toEqual([['placed-workflow', { orderId: 'o-41' }]]);
    expect(context.runs[0]?.values).toMatchObject({
      message: {
        address: '/queues/orders',
        value: { orderId: 'o-41' },
        messageId: 'm-41',
        correlationId: 'c-1',
        subject: 'OrderPlaced',
        contentType: 'application/json',
        properties: { type: 'order' },
        annotations: { 'x-routing-key': 'order.placed' },
        durable: true,
        priority: 4,
        deliveryCount: 1,
        creationTime: '2026-11-30T09:30:00.000Z',
      },
      session: { id: 's1', correlationId: 'c-1' },
    });
    expect(context.runs[0]?.set).toEqual({ workflow: { status: 'fulfilled' } });
    const fields = { route: 'placed', address: '/queues/orders', messageId: 'm-41', workflow: 'placed-workflow' };
    expect(events.emitted).toEqual([
      { name: 'message.received', data: { ...fields, deliveryCount: 1 } },
      { name: 'message.completed', data: { ...fields, attempts: 1, duration: expect.any(Number) as unknown } },
    ]);
    await shop.stop();
  });

  it("goes on with the publisher's trace, in a consumer span of its own, and records how long it took", async () => {
    const shop = listener();
    await shop.start(contextOf(resolverOf().resolve));
    const delivery = deliver(
      message(
        'm-7',
        { orderId: 'o-7' },
        {
          correlationId: 'c-7',
          properties: { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
        },
      ),
    );
    await until(() => delivery.settled.length === 1);
    // Named for the listener, as the script writes it (OBS-011).
    const [span] = telemetry.named('AmqpListener(shop)');
    expect(span).toMatchObject({
      kind: 'consumer',
      traceId: '0af7651916cd43dd8448eb211c80319c',
      parentSpanId: 'b7ad6b7169203331',
      remoteParent: true,
      attributes: {
        'tessere.block.type': 'AmqpListener',
        'tessere.block.id': 'shop',
        'code.file.path': 'index.tess',
        'code.line.number': 10,
        'messaging.system': 'amqp',
        'messaging.operation.name': 'process',
        'messaging.destination.name': '/queues/orders',
        'messaging.message.id': 'm-7',
        'messaging.message.conversation_id': 'c-7',
        'messaging.message.body.size': 17,
        'tessere.route.id': 'placed',
        'tessere.session.id': 's1',
        'tessere.outcome': 'completed',
      },
      failure: undefined,
    });
    // The route that took it has a span inside it, with its condition.
    expect(childrenOf(span)).toMatchObject([
      {
        name: 'Route(placed)',
        kind: 'internal',
        attributes: { 'tessere.block.type': 'Route', 'tessere.block.id': 'placed', 'tessere.condition': true },
        endTime: expect.any(Number) as unknown,
        failure: undefined,
      },
    ]);
    expect(telemetry.values('messaging.process.duration')[0]?.attributes).toMatchObject({
      'tessere.outcome': 'completed',
      'tessere.route.id': 'placed',
    });
    await shop.stop();
  });

  it('puts the session values traced names on the span, and only those (LSN-011)', async () => {
    const session: IResolver = {
      resolve: (values) =>
        Promise.resolve({
          correlationId: (values.message as { correlationId: string }).correlationId,
          customer: 'Ada',
        }),
    };
    const shop = listener(undefined, undefined, session, ['correlationId']);
    await shop.start(contextOf(resolverOf().resolve));
    const delivery = deliver(message('m-7', { orderId: 'o-7' }, { correlationId: 'c-1' }));
    await until(() => delivery.settled.length === 1);

    const [span] = telemetry.named('AmqpListener(shop)');
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1', 'tessere.session.correlationId': 'c-1' });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
    expect(telemetry.measurements.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain(
      'tessere.session.correlationId',
    );
    await shop.stop();
  });

  it('starts the span of a message on the performance clock, which the spans under it start by', async () => {
    // A wall clock a minute ahead of the performance clock, as after its
    // host was suspended.
    const wall = jest.spyOn(Date, 'now').mockImplementation(() => performance.timeOrigin + performance.now() + 60_000);
    try {
      const shop = listener({}, [route('placed')]);
      await shop.start(contextOf(resolverOf().resolve));
      const before = performance.timeOrigin + performance.now();
      const delivery = deliver(message('m-7', { orderId: 'o-7' }));
      await until(() => delivery.settled.length === 1);

      const [span] = telemetry.named('AmqpListener(shop)');
      const [placed] = telemetry.named('Route(placed)');
      expect(span?.startTime).toBeGreaterThanOrEqual(before);
      expect(span?.startTime).toBeLessThanOrEqual(placed?.startTime ?? -Infinity);
      await shop.stop();
    } finally {
      wall.mockRestore();
    }
  });

  it('records no telemetry while it is off', async () => {
    // Its handles still record what they are asked for, so any span or measurement shows.
    telemetry = new RecordingTelemetry(false);
    const { calls, resolve } = resolverOf();
    const shop = listener();
    await shop.start(contextOf(resolve));
    const delivery = deliver(
      message(
        'm-9',
        { orderId: 'o-9' },
        { properties: { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' } },
      ),
    );
    // Nor does one no route takes, or one it can't read.
    const unmatched = deliver(message('m-10', { orderId: 'o-10' }, { subject: 'OrderShipped' }));
    const unread = deliver(message('m-11', 'not json'));
    await until(() => [delivery, unmatched, unread].every(({ settled }) => settled.length === 1));
    expect(delivery.settled).toEqual([['accept', undefined]]);
    expect(unmatched.settled[0]?.[0]).toBe('reject');
    expect(unread.settled[0]?.[0]).toBe('reject');
    expect(calls).toEqual([['placed-workflow', { orderId: 'o-9' }]]);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
    await shop.stop();
  });

  it("reads a trace from a message's annotations before its properties", async () => {
    const shop = listener();
    await shop.start(contextOf(resolverOf().resolve));
    const delivery = deliver(
      message(
        'm-8',
        { orderId: 'o-8' },
        {
          annotations: { traceparent: '00-11111111111111111111111111111111-2222222222222222-01' },
          properties: { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
        },
      ),
    );
    await until(() => delivery.settled.length === 1);
    expect(telemetry.spans[0]?.traceId).toBe('11111111111111111111111111111111');
    await shop.stop();
  });

  it('rejects a message no route takes, for the broker to dead-letter, in its span, with a false route for each route of its address', async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [
      route('placed', { condition: ofSubject('OrderPlaced') }),
      route('cancelled', { condition: ofSubject('OrderCancelled') }),
      route('returned', {}, '/queues/returns'),
    ]);
    await shop.start(contextOf(resolve));
    const delivery = deliver(message('m-3', { orderId: 'o-3' }, { subject: 'OrderShipped' }));
    await until(() => delivery.settled.length === 1);
    expect(delivery.settled).toEqual([['reject', 'no route of the listener takes it']]);
    expect(events.emitted).toEqual([
      { name: 'message.unmatched', data: { address: '/queues/orders', messageId: 'm-3' } },
    ]);
    expect(calls).toEqual([]);

    // It isn't a failure of the service's, as a request no route takes isn't.
    const [span] = telemetry.named('AmqpListener(shop)');
    expect(span).toMatchObject({ kind: 'consumer', failure: undefined, endTime: expect.any(Number) as unknown });
    expect(span?.attributes).toMatchObject({
      'tessere.outcome': 'unmatched',
      'messaging.destination.name': '/queues/orders',
    });
    expect(span?.attributes).not.toHaveProperty(['tessere.route.id']);
    // The routes of its address, and only those, each with its false
    // condition, ended at once.
    const routes = childrenOf(span);
    expect(routes.map(({ name, attributes }) => [name, attributes['tessere.condition']])).toEqual([
      ['Route(placed)', false],
      ['Route(cancelled)', false],
    ]);
    for (const tried of routes) {
      expect(tried).toMatchObject({ failure: undefined, endTime: expect.any(Number) as unknown });
    }
    expect(telemetry.spans).toHaveLength(3);
    // Its duration isn't recorded, as no route handled it.
    expect(telemetry.values('messaging.process.duration')).toEqual([]);
    // Its event is in the listener's span.
    expect(events.spanIds).toEqual([span?.spanId]);
    await shop.stop();
  });

  it("tries the routes of a message's address in its span, in order, until one takes it", async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [
      route('audit', { condition: ofSubject('Audit'), source: at(12) }),
      route('placed', { condition: ofSubject('OrderPlaced'), source: at(16) }),
      route('rest', {}),
    ]);
    await shop.start(contextOf(resolve));
    const first = deliver(message('m-1', { orderId: 'o-1' }));
    await until(() => first.settled.length === 1);
    expect(calls).toEqual([['placed-workflow', { orderId: 'o-1' }]]);

    const [span] = telemetry.named('AmqpListener(shop)');
    expect(span?.attributes['tessere.route.id']).toBe('placed');
    // A route whose condition is false ends at once; the one that takes the
    // message is the last tried: the route after it has no span.
    expect(childrenOf(span)).toMatchObject([
      {
        name: 'Route(audit)',
        attributes: {
          'tessere.block.type': 'Route',
          'tessere.block.id': 'audit',
          'code.file.path': 'index.tess',
          'code.line.number': 13,
          'tessere.condition': false,
        },
        failure: undefined,
      },
      {
        name: 'Route(placed)',
        attributes: { 'code.line.number': 17, 'tessere.condition': true },
        failure: undefined,
      },
    ]);
    expect(telemetry.named('Route(rest)')).toEqual([]);

    // A route without a condition takes every message, and its span has no
    // tessere.condition.
    const second = deliver(message('m-2', { orderId: 'o-2' }, { subject: 'Other' }));
    await until(() => second.settled.length === 1);
    const [rest] = telemetry.named('Route(rest)');
    expect(rest?.parentSpanId).toBe(telemetry.named('AmqpListener(shop)')[1]?.spanId);
    expect(rest?.attributes).not.toHaveProperty(['tessere.condition']);
    await shop.stop();
  });

  it('runs the workflow of a route again in spans that are siblings, in the span of the route', async () => {
    let failures = 2;
    const runs = () => telemetry.named('Workflow(@placed-workflow)');
    // As the workflow names the span of each run.
    const { resolve } = resolverOf(() =>
      telemetry
        .handle('Workflow', 'placed-workflow')
        .span('Workflow(@placed-workflow)', {}, () =>
          failures-- > 0 ? Promise.reject(new Error('down')) : Promise.resolve('done'),
        ),
    );
    const shop = listener({}, [route('placed', { retryDelay: 1, maxRetryDelay: 2 })]);
    await shop.start(contextOf(resolve));
    const delivery = deliver(message('m-5', { orderId: 'o-5' }));
    await until(() => delivery.settled.length === 1);

    const [span] = telemetry.named('AmqpListener(shop)');
    const [placed] = telemetry.named('Route(placed)');
    expect(placed?.parentSpanId).toBe(span?.spanId);
    expect(runs().map(({ parentSpanId, failure }) => [parentSpanId, failure?.message])).toEqual([
      [placed?.spanId, 'down'],
      [placed?.spanId, 'down'],
      [placed?.spanId, undefined],
    ]);
    // The runs that failed don't fail the route, whose last run completed.
    expect(placed?.failure).toBeUndefined();
    expect(span).toMatchObject({ failure: undefined, attributes: { 'tessere.outcome': 'completed' } });
    expect(telemetry.named('AmqpListener(shop)')).toHaveLength(1);
    await shop.stop();
  });

  it('emits its own events in the span of the message, not that of its route', async () => {
    let failures = 1;
    const session: IResolver = { resolve: () => Promise.reject(new Error('no correlation id')) };
    const { resolve } = resolverOf(() =>
      failures-- > 0 ? Promise.reject(new Error('down')) : Promise.resolve('done'),
    );
    const shop = listener({}, [route('placed', { retryDelay: 1 })], session);
    await shop.start(contextOf(resolve));
    const delivery = deliver(message('m-5', { orderId: 'o-5' }));
    await until(() => delivery.settled.length === 1);
    expect(events.names()).toEqual(['session.unmapped', 'message.received', 'message.retried', 'message.completed']);
    const [span] = telemetry.named('AmqpListener(shop)');
    expect(span?.spanId).toEqual(expect.any(String));
    expect(events.spanIds).toEqual(events.names().map(() => span?.spanId));
    await shop.stop();
  });

  it('takes a message by the first route of its address whose condition holds, and calls an agent', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ answer: 'ok' }));
    const context = contextOf(resolve);
    const shop = listener({}, [
      route('placed', { condition: ofSubject('OrderPlaced') }),
      new AmqpRoute('rest', '/queues/orders', { agent: new AgentCall('clerk', undefined) }),
    ]);
    await shop.start(context);
    const delivery = deliver(message('m-1', { orderId: 'o-1' }, { subject: 'Other', messageId: null }));
    await until(() => delivery.settled.length === 1);
    expect(calls).toEqual([['clerk', undefined]]);
    expect(context.runs[0]?.set).toEqual({ agent: { answer: 'ok' } });
    expect(events.data('message.received')[0]).toEqual({
      route: 'rest',
      address: '/queues/orders',
      agent: 'clerk',
      deliveryCount: 0,
    });
    await shop.stop();
  });

  it('reports a session mapping that failed first, and handles the message all the same', async () => {
    const session: IResolver = { resolve: () => Promise.reject(new Error('no correlation id')) };
    const shop = listener({}, undefined, session);
    await shop.start(contextOf(resolverOf().resolve));
    const delivery = deliver(message('m-1', { orderId: 'o-1' }));
    await until(() => delivery.settled.length === 1);
    expect(events.emitted[0]).toEqual({
      name: 'session.unmapped',
      data: { address: '/queues/orders', messageId: 'm-1', error: 'no correlation id' },
    });
    expect(delivery.settled).toEqual([['accept', undefined]]);
    await shop.stop();
  });

  it('runs a failed run again, with retry, until it completes, while it holds the message', async () => {
    let failures = 2;
    const { calls, resolve } = resolverOf(() =>
      failures-- > 0 ? Promise.reject(new Error('down')) : Promise.resolve('done'),
    );
    const shop = listener({}, [route('placed', { retryDelay: 1, maxRetryDelay: 2 })]);
    await shop.start(contextOf(resolve));
    const delivery = deliver(message('m-5', { orderId: 'o-5' }));
    await until(() => delivery.settled.length === 1);
    expect(calls).toHaveLength(3);
    expect(events.data('message.retried')).toEqual([
      expect.objectContaining({ messageId: 'm-5', reason: 'workflow', attempt: 1, delay: 1 }) as unknown,
      expect.objectContaining({ messageId: 'm-5', reason: 'workflow', attempt: 2, delay: 2 }) as unknown,
    ]);
    expect(events.data('message.completed')[0]).toMatchObject({ attempts: 3 });
    expect(delivery.settled).toEqual([['accept', undefined]]);
    await shop.stop();
  });

  it('hands a failed message back to the broker, counting the failure, with requeue', async () => {
    const { resolve } = resolverOf(() => Promise.reject(new Error('down')));
    const shop = listener({}, [route('placed', { onFailure: 'requeue' })]);
    await shop.start(contextOf(resolve));
    const delivery = deliver(message('m-6', { orderId: 'o-6' }));
    await until(() => delivery.settled.length === 1);
    expect(delivery.settled).toEqual([['requeue', undefined]]);
    expect(events.data('message.requeued')).toEqual([
      {
        route: 'placed',
        address: '/queues/orders',
        messageId: 'm-6',
        workflow: 'placed-workflow',
        reason: 'workflow',
        duration: expect.any(Number) as unknown,
      },
    ]);
    // The route's span fails with its message's.
    expect(telemetry.named('AmqpListener(shop)')[0]?.failure).toMatchObject({ message: 'down' });
    expect(telemetry.named('Route(placed)')[0]?.failure).toMatchObject({ message: 'down' });
    await shop.stop();
  });

  it.each([
    ['reject', 'reject'],
    ['skip', 'accept'],
  ] as const)(
    'gives a message whose run keeps failing up after its retries, with %s',
    async (onFailure, settlement) => {
      const { calls, resolve } = resolverOf(() =>
        Promise.reject(Object.assign(new Error('PG down'), { code: 'PG_CONNECTION' })),
      );
      const shop = listener({}, [route('placed', { onFailure, retryCount: 1 })]);
      await shop.start(contextOf(resolve));
      const delivery = deliver(message('m-9', { orderId: 'o-9' }));
      await until(() => delivery.settled.length === 1);
      expect(calls).toHaveLength(2);
      expect(delivery.settled).toEqual([[settlement, 'its workflow failed: PG down']]);
      expect(events.data('message.failed')).toEqual([
        expect.objectContaining({ reason: 'workflow', attempts: 2, action: onFailure }) as unknown,
      ]);
      await shop.stop();
    },
  );

  it.each([
    [
      'its body can not be read in its format',
      message('m-1', 'not json'),
      route('placed'),
      resolverOf().resolve,
      'format',
      ['its body is not JSON, as json reads it'],
    ],
    [
      'its condition fails',
      message('m-1', { orderId: 'o-1' }),
      route('placed', { condition: { resolve: () => Promise.reject(new TypeError('no subject')) } }),
      resolverOf().resolve,
      'condition',
      ['no subject'],
    ],
    [
      'its parameters can not be mapped',
      message('m-1', { orderId: 'o-1' }),
      new AmqpRoute('placed', '/queues/orders', {
        workflow: new WorkflowCall('placed-workflow', { resolve: () => Promise.reject(new RangeError('no order')) }),
      }),
      resolverOf().resolve,
      'mapping',
      ['no order'],
    ],
    [
      'its workflow refuses its parameters',
      message('m-1', { orderId: 'o-1' }),
      route('placed'),
      resolverOf(() =>
        Promise.reject(new WorkflowParamsError('placed-workflow', [{ path: 'orderId', message: 'is short' }])),
      ).resolve,
      'parameters',
      [{ path: 'orderId', message: 'is short' }],
    ],
  ])('rejects a message at once when %s', async (_case, delivered, taking, resolve, reason, problems) => {
    const shop = listener({}, [taking]);
    await shop.start(contextOf(resolve));
    const delivery = deliver(delivered);
    await until(() => delivery.settled.length === 1);
    expect(delivery.settled[0]?.[0]).toBe('reject');
    expect(delivery.settled[0]?.[1]).toMatch(new RegExp(`^${reason}: `));
    expect(events.data('message.rejected')).toEqual([
      expect.objectContaining({ route: 'placed', reason, problems, action: 'reject' }) as unknown,
    ]);
    // The route's span fails with the message's, but for a condition or a
    // mapping that throws, whose error occurred in the route, and is on its
    // span. A condition that throws gives no result, a route without one none
    // either, and the condition of the route that rejects a message it can't
    // read isn't evaluated.
    expect(telemetry.named('AmqpListener(shop)')[0]?.failure).toMatchObject({ type: reason });
    // The metric says why, as the span does.
    await until(() => telemetry.values('messaging.process.duration').length === 1);
    expect(telemetry.values('messaging.process.duration')[0]?.attributes).toMatchObject({ 'error.type': reason });
    const [placed] = telemetry.named('Route(placed)');
    expect(placed?.failure).toEqual(
      reason === 'condition'
        ? { type: 'TypeError', message: 'no subject' }
        : reason === 'mapping'
          ? { type: 'RangeError', message: 'no order' }
          : { type: reason },
    );
    expect(placed?.attributes).not.toHaveProperty(['tessere.condition']);
    await shop.stop();
  });

  it('skips a message it rejects, with skip', async () => {
    const shop = listener({}, [route('placed', { onFailure: 'skip' })]);
    await shop.start(contextOf(resolverOf().resolve));
    const delivery = deliver(message('m-1', 'not json'));
    await until(() => delivery.settled.length === 1);
    expect(delivery.settled[0]?.[0]).toBe('accept');
    expect(events.data('message.rejected')[0]).toMatchObject({ action: 'skip' });
    await shop.stop();
  });

  it('handles at most concurrency messages at once', async () => {
    const waiting: (() => void)[] = [];
    let running = 0;
    let most = 0;
    const { resolve } = resolverOf(
      () =>
        new Promise((done) => {
          running += 1;
          most = Math.max(most, running);
          waiting.push(() => {
            running -= 1;
            done('done');
          });
        }),
    );
    const shop = listener({ concurrency: 2 }, [route('placed')]);
    await shop.start(contextOf(resolve));
    const deliveries = [1, 2, 3].map((n) => deliver(message(`m-${String(n)}`, { orderId: `o-${String(n)}` })));
    await until(() => waiting.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(waiting).toHaveLength(2);
    waiting.shift()?.();
    await until(() => waiting.length === 2);
    for (const done of waiting.splice(0)) {
      done();
    }
    await until(() => deliveries.every(({ settled }) => settled.length === 1));
    expect(most).toBe(2);
    await shop.stop();
  });

  it('stops retrying a message whose delivery can no longer be settled, as after its connection was lost', async () => {
    const { calls, resolve } = resolverOf(() => Promise.reject(new Error('down')));
    const shop = listener({}, [route('placed', { retryDelay: 60_000 })]);
    await shop.start(contextOf(resolve));
    const delivery = deliver(message('m-1', { orderId: 'o-1' }));
    await until(() => events.names().includes('message.retried'));
    delivery.controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(1);
    expect(delivery.settled).toEqual([]);
    await shop.stop();
  });

  it('gives back what it holds when it stops: what waits, and what waits to run again; and lets runs finish', async () => {
    const release: (() => void)[] = [];
    const { resolve } = resolverOf((id) =>
      id === 'slow-workflow'
        ? new Promise((done) => {
            release.push(() => {
              done('done');
            });
          })
        : Promise.reject(new Error('down')),
    );
    const shop = listener({ concurrency: 2 }, [
      route('retried', { condition: ofSubject('Retried'), retryDelay: 60_000 }),
      new AmqpRoute('slow', '/queues/orders', { workflow: new WorkflowCall('slow-workflow', order) }),
    ]);
    await shop.start(contextOf(resolve));
    const retried = deliver(message('m-1', { orderId: 'o-1' }, { subject: 'Retried' }));
    const slow = deliver(message('m-2', { orderId: 'o-2' }, { subject: 'Slow' }));
    const waiting = deliver(message('m-3', { orderId: 'o-3' }, { subject: 'Slow' }));
    await until(() => release.length === 1 && events.names().includes('message.retried'));
    const stopping = shop.stop();
    await until(() => retried.settled.length === 1);
    expect(consumer.paused).toBe(1);
    expect(waiting.settled).toEqual([['release', undefined]]);
    expect(retried.settled).toEqual([['release', undefined]]);
    expect(slow.settled).toEqual([]);
    release.shift()?.();
    await stopping;
    expect(slow.settled).toEqual([['accept', undefined]]);
    expect(consumer.stopped).toBe(1);
    expect(logs.entries.at(-1)).toEqual({
      level: 'info',
      message: 'The AMQP listener stopped',
      details: { listener: 'shop', released: 1 },
    });
    // What comes after it stopped goes back too.
    const late = { ...retried, settled: [] as [Settlement, string | undefined][] };
    handlers().message({
      ...late,
      settle: (settlement, reason) => {
        late.settled.push([settlement, reason]);
        return true;
      },
    });
    expect(late.settled).toEqual([['release', undefined]]);
  });

  it('warns of runs still going after the drain timeout, and stops', async () => {
    const { resolve } = resolverOf(() => new Promise(() => undefined));
    const shop = listener({ drainTimeout: 20 }, [route('placed')]);
    await shop.start(contextOf(resolve));
    deliver(message('m-1', { orderId: 'o-1' }));
    await until(() => events.names().includes('message.received'));
    await shop.stop();
    expect(logs.entries.find(({ message: text }) => text === 'Runs were still going after the drain timeout')).toEqual({
      level: 'warn',
      message: 'Runs were still going after the drain timeout',
      details: { listener: 'shop', drainTimeout: 20, running: 1 },
    });
    expect(consumer.stopped).toBe(1);
  });

  it('handles a message again after a fault the script did not cause', async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [route('placed')]);
    await shop.start(contextOf(resolve, 2));
    const delivery = deliver(message('m-1', { orderId: 'o-1' }));
    await until(() => delivery.settled.length === 1);
    const fault = { route: 'placed', address: '/queues/orders', messageId: 'm-1', reason: 'internal' };
    expect(events.data('message.retried')).toEqual([
      { ...fault, attempt: 1, delay: 1 },
      { ...fault, attempt: 2, delay: 2 },
    ]);
    expect(calls).toHaveLength(3);
    expect(delivery.settled).toEqual([['accept', undefined]]);
    expect(logs.entries.find(({ level }) => level === 'error')).toMatchObject({
      message: 'An AMQP message failed unexpectedly',
      details: { listener: 'shop', address: '/queues/orders', messageId: 'm-1', error: 'The store is gone' },
    });
    expect(telemetry.values('messaging.process.duration')[0]?.attributes).toMatchObject({ 'error.type': 'internal' });
    // Each time it is handled again is in a new span, whose route's span
    // fails with it.
    const spans = telemetry.named('AmqpListener(shop)');
    expect(
      spans.map((span) => [
        span.attributes['tessere.outcome'],
        telemetry.childrenOf(span).map(({ name, failure }) => [name, failure?.message]),
      ]),
    ).toEqual([
      ['failed', [['Route(placed)', 'The store is gone']]],
      ['failed', [['Route(placed)', 'The store is gone']]],
      ['completed', [['Route(placed)', undefined]]],
    ]);
    await shop.stop();
  });

  it('handles a message again when no execution could be started for it, and gives it back when it stops', async () => {
    const { resolve } = resolverOf();
    const context = contextOf(resolve);
    let refusals = 1;
    const shop = listener({}, [route('placed', { retryDelay: 60_000 })]);
    await shop.start({
      ...context,
      execute: (input, fn) => {
        if (refusals > 0) {
          refusals -= 1;
          return Promise.reject(new Error('No room for another execution'));
        }
        return context.execute(input, fn);
      },
    });
    const delivery = deliver(message('m-1', { orderId: 'o-1' }));
    await until(() => events.names().includes('message.retried'));
    expect(events.data('message.retried')[0]).toMatchObject({ reason: 'internal', delay: 60_000 });
    await shop.stop();
    expect(delivery.settled).toEqual([['release', undefined]]);
  });

  describe('inject', () => {
    it('handles a message as one it reads, once, and gives the result', async () => {
      const { calls, resolve } = resolverOf(() => Promise.resolve({ status: 'fulfilled' }));
      const shop = listener();
      const reply = await shop.inject(contextOf(resolve), {
        address: '/queues/orders',
        subject: 'OrderPlaced',
        value: { orderId: 'o-7' },
      });
      expect(reply).toEqual({
        route: 'placed',
        outcome: 'completed',
        action: 'accept',
        result: { status: 'fulfilled' },
      });
      expect(calls).toEqual([['placed-workflow', { orderId: 'o-7' }]]);
      expect(consumer.options).toBeUndefined();
    });

    it('says a message no route takes is rejected', async () => {
      await expect(
        listener().inject(contextOf(resolverOf().resolve), { address: '/queues/orders', subject: 'Other', value: {} }),
      ).resolves.toEqual({ outcome: 'unmatched', action: 'reject' });
    });

    it('says when a failed run runs again, and what happens after the last retry', async () => {
      const { resolve } = resolverOf(() => Promise.reject(new Error('down')));
      const shop = listener({}, [route('placed', { onFailure: 'reject', retryCount: 2, retryDelay: 1_000 })]);
      const event = { address: '/queues/orders', value: { orderId: 'o-1' } };
      await expect(shop.inject(contextOf(resolve), event)).resolves.toEqual({
        route: 'placed',
        outcome: 'failed',
        action: 'retry',
        delay: 1_000,
      });
      await expect(shop.inject(contextOf(resolve), { ...event, attempt: 3 })).resolves.toEqual({
        route: 'placed',
        outcome: 'failed',
        action: 'reject',
      });
    });

    it('says a failed message goes back to the broker, with requeue', async () => {
      const { resolve } = resolverOf(() => Promise.reject(new Error('down')));
      await expect(
        listener({}, [route('placed', { onFailure: 'requeue' })]).inject(contextOf(resolve), {
          address: '/queues/orders',
          value: { orderId: 'o-1' },
        }),
      ).resolves.toEqual({ route: 'placed', outcome: 'failed', action: 'requeue' });
    });

    it("says a message it can't read is rejected, or skipped, with skip", async () => {
      const event = { address: '/queues/orders', value: 'not json' };
      await expect(listener({}, [route('placed')]).inject(contextOf(resolverOf().resolve), event)).resolves.toEqual({
        route: 'placed',
        outcome: 'rejected',
        action: 'reject',
      });
      await expect(
        listener({}, [route('placed', { onFailure: 'skip' })]).inject(contextOf(resolverOf().resolve), event),
      ).resolves.toEqual({ route: 'placed', outcome: 'rejected', action: 'skip' });
    });

    it('says a message that met a fault the script did not cause runs again', async () => {
      await expect(
        listener({}, [route('placed', { retryDelay: 500 })]).inject(contextOf(resolverOf().resolve, 1), {
          address: '/queues/orders',
          value: { orderId: 'o-1' },
        }),
      ).resolves.toEqual({ route: 'placed', outcome: 'failed', action: 'retry', delay: 500 });
    });

    it('refuses a message of an address no route reads', async () => {
      await expect(listener().inject(contextOf(resolverOf().resolve), { address: '/queues/ordrs' })).rejects.toThrow(
        "AmqpListener 'shop' has no route for the address '/queues/ordrs'. Its addresses: /queues/orders",
      );
    });
  });
});

describe('debug points (DBG-011)', () => {
  const placed = { address: '/queues/orders', messageId: 'm-7', value: { orderId: 'o-7' } };

  function debugged(recording: RecordingDebugger, options: Partial<RouteOptions> = {}, params: IResolver = order) {
    const made = new AmqpListener('shop', { brokers: 'rabbit:5672' }, logs, events, {
      debug: recording.handle('AmqpListener', 'shop'),
    });
    made.setRoutes([
      new AmqpRoute('placed', '/queues/orders', {
        workflow: new WorkflowCall('placed-workflow', params, at(5)),
        retryDelay: 1,
        source: at(4),
        ...options,
      }),
    ]);
    return made;
  }

  it('runs each message a route takes in a frame at the route, with a point at it and at each attempt of its call', async () => {
    const recording = new RecordingDebugger();
    await debugged(recording).inject(contextOf(resolverOf().resolve), placed);

    expect(recording.frames).toMatchObject([
      { name: 'Route(placed)', source: at(4), parent: undefined, threadName: '/queues/orders m-7' },
    ]);
    const [event, call] = recording.points;
    expect(event).toMatchObject({
      name: 'event',
      source: at(4),
      values: { message: { address: '/queues/orders', messageId: 'm-7', value: { orderId: 'o-7' } } },
    });
    expect(call).toMatchObject({ name: 'call', source: at(5), values: { params: { orderId: 'o-7' } } });
    expect(call?.values).toHaveProperty('message');
    expect(call?.note).toBeUndefined();

    // A later attempt says which it is, and a message without an id is named after its address.
    const retried = new RecordingDebugger();
    await debugged(retried).inject(contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve), {
      address: '/queues/orders',
      value: { orderId: 'o-1' },
      attempt: 3,
    });
    expect(retried.named('call')[0]?.note).toBe('attempt 3');
    expect(retried.frames[0]?.threadName).toBe('/queues/orders');
  });

  it("reports a failure at the route for a message it can't read or a condition that fails, and at the call for its parameters", async () => {
    const recording = new RecordingDebugger();
    const context = contextOf(resolverOf().resolve);
    await debugged(recording).inject(context, { address: '/queues/orders', value: 'not json' });
    const broken = new Error('No such name');
    await debugged(recording, { condition: { resolve: () => Promise.reject(broken) } }).inject(context, placed);
    const unmapped = new Error('Not mapped');
    await debugged(recording, {}, { resolve: () => Promise.reject(unmapped) }).inject(context, placed);
    const rejected = new WorkflowParamsError('placed-workflow', []);
    await debugged(recording).inject(contextOf(resolverOf(() => Promise.reject(rejected)).resolve), placed);

    expect(recording.trace()).toEqual([
      'event Route(placed)',
      'failure Route(placed)',
      'event Route(placed)',
      'failure Route(placed)',
      'event Route(placed)',
      'failure Route(placed)',
      'event Route(placed)',
      'call Route(placed)',
      'failure Route(placed)',
    ]);
    const [unread, condition, mapping, rejection] = recording.named('failure');
    expect(unread?.source).toEqual(at(4));
    expect(unread?.error).toBeInstanceOf(Error);
    expect(condition).toMatchObject({ source: at(4), error: broken });
    expect(mapping).toMatchObject({ source: at(5), error: unmapped });
    expect(rejection).toMatchObject({ source: at(5), error: rejected, values: { params: { orderId: 'o-7' } } });
  });

  it('reports nothing while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    await debugged(recording).inject(contextOf(resolverOf().resolve), placed);
    expect(recording.points).toEqual([]);
  });
});

// A resolver of a traced map, which says what it reads, as the builder's do.
function tracing(read: (context: ExecutionValues) => unknown, reads?: readonly string[]): IResolver {
  return {
    resolve: (context) => Promise.resolve(read(context)),
    ...(reads === undefined ? {} : { reads, readsComplete: true }),
  };
}

describe('detail in traces (OBS-012 to OBS-014)', () => {
  // What a message carries that its span may capture: an application
  // property the operator names, and one that holds credentials.
  const PROPERTIES = { 'x-request-id': 'r-1', authorization: 'Bearer s3cret' };
  const refusing = () =>
    resolverOf(() => Promise.reject(new WorkflowParamsError('w', [{ path: '/orderId', message: 'must be a string' }])));

  it("captures the body and the application properties of a message that its route rejects, under 'failed', and refuses its spans", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'], headers: ['X-Request-Id', 'authorization'] });
    const reply = await listener().inject(contextOf(refusing().resolve), {
      address: '/queues/orders',
      subject: 'OrderPlaced',
      value: { orderId: 7 },
      properties: PROPERTIES,
    });
    expect(reply.outcome).toBe('rejected');

    const [span] = telemetry.named('AmqpListener(shop)');
    expect(span?.refused).toBe(true);
    expect(telemetry.named('Route(placed)')[0]?.refused).toBe(true);
    expect(span?.attributes).toMatchObject({
      'tessere.messaging.message.body': '{"orderId":7}',
      'tessere.messaging.header.x-request-id': ['r-1'],
    });
    // Credentials never, even when the operator names them (OBS-012).
    expect(JSON.stringify(span?.attributes)).not.toMatch(/s3cret|authorization/);
    // The route's span captures nothing of its own.
    expect(telemetry.named('Route(placed)')[0]?.captured).toEqual([]);
  });

  it("captures a body that can't be read, or that is read in Base64, by its content type and size", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    await listener().inject(contextOf(resolverOf().resolve), {
      address: '/queues/orders',
      subject: 'OrderPlaced',
      value: 'not json',
      contentType: 'application/json',
    });
    expect(telemetry.spans[0]?.attributes['tessere.messaging.message.body']).toBe('‹binary application/json, 8 bytes›');

    telemetry = new RecordingTelemetry(true, { capture: ['requests'], when: 'always' });
    await listener({}, [route('placed', { format: 'base64' })]).inject(contextOf(resolverOf().resolve), {
      address: '/queues/orders',
      bytes: 'AAEC',
    });
    expect(telemetry.spans[0]?.attributes['tessere.messaging.message.body']).toBe('‹binary 3 bytes›');
  });

  it("captures nothing of a message that is handled under 'failed', and builds nothing for it", async () => {
    telemetry = new RecordingTelemetry(true, { capture: 'all' });
    await listener().inject(contextOf(resolverOf().resolve), {
      address: '/queues/orders',
      subject: 'OrderPlaced',
      value: { orderId: 'o-7' },
      properties: PROPERTIES,
    });

    expect(telemetry.spans[0]?.refused).toBe(false);
    // The message's request, and what its route's condition read.
    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
  });

  it("captures a message whose run fails under 'failed', and one that is handled under 'always'", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    await listener({}, [route('placed', { onFailure: 'skip', retryCount: 0 })]).inject(
      contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve),
      { address: '/queues/orders', value: { orderId: 'o-7' } },
    );
    expect(telemetry.spans[0]?.refused).toBe(false);
    expect(telemetry.spans[0]?.attributes['tessere.messaging.message.body']).toBe('{"orderId":"o-7"}');

    telemetry = new RecordingTelemetry(true, { capture: ['requests'], when: 'always', headers: ['x-request-id'] });
    await listener().inject(contextOf(resolverOf().resolve), {
      address: '/queues/orders',
      subject: 'OrderPlaced',
      value: { orderId: 'o-8' },
      properties: PROPERTIES,
    });
    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.messaging.message.body': '{"orderId":"o-8"}',
      'tessere.messaging.header.x-request-id': ['r-1'],
    });
  });

  describe('conditions', () => {
    // A condition of the message's subject that reads what `reads` says.
    const reading = (reads: string[], readsComplete = true): IResolver => ({
      ...ofSubject('OrderPlaced'),
      reads,
      readsComplete,
    });
    const tried = async (condition: IResolver, resolver = resolverOf()) => {
      await listener({}, [route('placed', { condition })]).inject(contextOf(resolver.resolve), {
        address: '/queues/orders',
        subject: 'OrderPlaced',
        value: { orderId: 7 },
        properties: PROPERTIES,
      });
      return telemetry.named('Route(placed)')[0]?.attributes['tessere.condition.reads'];
    };

    it("captures what a route's condition read on its span, a property of OBS-012 and vars as REDACTED, under 'always'", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const reads = await tried(
        reading(['message.subject', 'message.properties.authorization', 'message.value.orderId', 'vars.token']),
      );
      expect(JSON.parse(String(reads))).toEqual({
        'message.subject': 'OrderPlaced',
        'message.properties.authorization': 'REDACTED',
        'message.value.orderId': 7,
        'vars.token': 'REDACTED',
      });
      expect(String(reads)).not.toContain('s3cret');
    });

    it('records REDACTED, whole, for a condition whose reads are incomplete', async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      expect(await tried(reading(['message.subject'], false))).toBe('REDACTED');
    });

    it("captures what the condition of a route that rejects its message read, under 'failed', and nothing of one that takes it", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      expect(await tried(reading(['message.value.orderId']))).toBeUndefined();
      expect(telemetry.captureCalls).toBe(1);
      expect(telemetry.capturesBuilt).toBe(0);

      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      expect(await tried(reading(['message.value.orderId']), refusing())).toBe('{"message.value.orderId":7}');
    });

    it("keeps nothing while it doesn't capture conditions, or telemetry is off", async () => {
      for (const recording of [
        new RecordingTelemetry(true, { capture: ['params', 'calls'], when: 'always' }),
        new RecordingTelemetry(false, { capture: 'all', when: 'always' }),
      ]) {
        telemetry = recording;
        await tried(reading(['message.value.orderId']));
        expect(recording.captureCalls).toBe(0);
      }
    });
  });

  it("captures a message that no route takes only under 'always', and never refuses it", async () => {
    for (const when of ['failed', 'always'] as const) {
      telemetry = new RecordingTelemetry(true, { capture: ['requests'], when });
      const reply = await listener().inject(contextOf(resolverOf().resolve), {
        address: '/queues/orders',
        subject: 'OrderShipped',
        value: { orderId: 'o-7' },
      });
      expect(reply.outcome).toBe('unmatched');

      const [span] = telemetry.named('AmqpListener(shop)');
      expect(span?.refused).toBe(false);
      if (when === 'failed') {
        expect(telemetry.capturesBuilt).toBe(0);
      } else {
        expect(span?.attributes['tessere.messaging.message.body']).toBe('{"orderId":"o-7"}');
      }
    }
  });

  it("keeps nothing, and makes no function, while it doesn't capture requests, or telemetry is off", async () => {
    for (const recording of [
      new RecordingTelemetry(true, { capture: ['params', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      telemetry = recording;
      await listener().inject(contextOf(refusing().resolve), {
        address: '/queues/orders',
        subject: 'OrderPlaced',
        value: { orderId: 7 },
        properties: PROPERTIES,
      });
      expect(recording.captureCalls).toBe(0);
    }
  });

  it("puts the values of the listener's map on its span, from the message and the session, and of a route's on the route's span", async () => {
    const session: IResolver = { resolve: () => Promise.resolve({ correlationId: 'c-1' }) };
    const shop = listener(
      {},
      [
        route('placed', {
          condition: ofSubject('OrderPlaced'),
          traced: {
            order: tracing(
              ({ message }) => (message as { value: { orderId: string } }).value.orderId,
              ['message.value.orderId'],
            ),
            status: tracing(({ workflow }) => (workflow as { status: string }).status, ['workflow.status']),
            keys: tracing((context) => Object.keys(context).sort().join(','), ['config', 'session', 'workflow']),
          },
        }),
      ],
      session,
      {
        subject: tracing(({ message }) => (message as { subject: string }).subject, ['message.subject']),
        correlationId: tracing(
          ({ session: values }) => (values as { correlationId: string }).correlationId,
          ['session.correlationId'],
        ),
        keys: tracing((context) => Object.keys(context).sort().join(','), ['config', 'session']),
      },
    );
    const context = contextOf(resolverOf(() => Promise.resolve({ status: 'fulfilled' })).resolve);
    await shop.inject(context, { address: '/queues/orders', subject: 'OrderPlaced', value: { orderId: 'o-7' } });
    await shop.inject(context, { address: '/queues/orders', subject: 'OrderShipped', value: { orderId: 'o-8' } });

    const [taken, unmatched] = telemetry.named('AmqpListener(shop)');
    expect(taken?.attributes).toMatchObject({
      'tessere.traced.subject': 'OrderPlaced',
      'tessere.traced.correlationId': 'c-1',
      'tessere.traced.keys': 'config,message,session',
    });
    // No list, so no session values but its id.
    expect(taken?.attributes).not.toHaveProperty(['tessere.session.correlationId']);
    expect(telemetry.named('Route(placed)')[0]?.attributes).toMatchObject({
      'tessere.traced.order': 'o-7',
      'tessere.traced.status': 'fulfilled',
      'tessere.traced.keys': 'config,message,session,vars,workflow',
    });
    // A message no route takes has the listener's values, and its route,
    // whose condition is false, none.
    expect(unmatched?.attributes['tessere.traced.subject']).toBe('OrderShipped');
    expect(Object.keys(telemetry.named('Route(placed)')[1]?.attributes ?? {})).not.toContain('tessere.traced.order');
    expect(events.names()).not.toContain('traced.failed');
  });

  it('keeps putting the session values that a list names on the span, as tessere.session.<name> (LSN-011)', async () => {
    const session: IResolver = { resolve: () => Promise.resolve({ correlationId: 'c-1' }) };
    await listener({}, [route('placed')], session, ['correlationId']).inject(contextOf(resolverOf().resolve), {
      address: '/queues/orders',
      value: { orderId: 'o-7' },
    });
    const attributes = telemetry.spans[0]?.attributes ?? {};
    expect(attributes['tessere.session.correlationId']).toBe('c-1');
    expect(Object.keys(attributes).some((name) => name.startsWith('tessere.traced.'))).toBe(false);
  });

  it('records an application property that holds credentials, or all of them, that a value of a map reads as REDACTED', async () => {
    const property = (name: string) =>
      tracing(
        ({ message }) => (message as { properties: Record<string, unknown> }).properties[name],
        [`message.properties.${name}`],
      );
    await listener({}, [route('placed')], undefined, {
      auth: property('Authorization'),
      all: tracing(({ message }) => (message as { properties: unknown }).properties, ['message.properties']),
      client: property('x-client'),
    }).inject(contextOf(resolverOf().resolve), {
      address: '/queues/orders',
      value: { orderId: 'o-7' },
      properties: { Authorization: 'Bearer s3cret', 'x-client': 'shop' },
    });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.traced.auth': 'REDACTED',
      'tessere.traced.all': 'REDACTED',
      'tessere.traced.client': 'shop',
    });
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name', async () => {
    const failing = tracing(() => {
      throw new Error('no such property');
    });
    const shop = listener({}, [route('placed', { traced: { order: failing } })], undefined, { client: failing });
    for (let count = 0; count < 2; count += 1) {
      const reply = await shop.inject(contextOf(resolverOf().resolve), {
        address: '/queues/orders',
        value: { orderId: 'o' },
      });
      expect(reply.outcome).toBe('completed');
    }

    // Its data is built only if the event is written.
    expect(events.data('traced.failed').map((data) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Route(placed)', name: 'order', error: { message: 'no such property' } },
      { block: 'AmqpListener(shop)', name: 'client', error: { message: 'no such property' } },
    ]);
    expect(telemetry.values('tessere.traced.failures')).toHaveLength(4);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  it('evaluates no map while telemetry is off (OBS-006)', async () => {
    telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const counting = tracing(() => {
      evaluated += 1;
      return 1;
    });
    await listener({}, [route('placed', { traced: { order: counting } })], undefined, { client: counting }).inject(
      contextOf(resolverOf().resolve),
      { address: '/queues/orders', value: { orderId: 'o' } },
    );
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});
