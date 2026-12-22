import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IEventEmitter,
  ILogger,
  IResolver,
  IWorkflow,
  ListenerContext,
  LogInput,
  RecordedSpan,
  Session,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import type {
  AssignedPartition,
  CommitOffset,
  ConsumedMessage,
  ConsumerHandlers,
  KafkaConsumerOptions,
  KafkaProducerOptions,
  ProducedRecord,
  TopicPartition,
} from '@tessere/kafka';

// The listener around stand-ins for @tessere/kafka's consumer and producer:
// the test gives the messages and the rebalances, as the group would, and
// sees what the listener commits, pauses and sends. @tessere/kafka's own tests
// run both against a Kafka that runs in the test.

type FakeConsumer = {
  options: KafkaConsumerOptions | undefined;
  topics: readonly string[];
  handlers: ConsumerHandlers | undefined;
  // The partitions the group gives when the listener joins.
  assignment: AssignedPartition[];
  startError: Error | undefined;
  commits: CommitOffset[][];
  // How many commits fail before one succeeds, and those that did.
  failures: number;
  refused: CommitOffset[][];
  // What a commit waits for before Kafka has it.
  answer: Promise<unknown>;
  // The partitions it has, and the rebalance in progress, which it waits for before it leaves.
  owned: TopicPartition[];
  rebalance: Promise<void>;
  // Aborted once it leaves its group, after which it takes no commit. `leaving` is told first.
  left: AbortController;
  leaving: () => void | Promise<void>;
  paused: TopicPartition[];
  resumed: TopicPartition[];
  stopped: number;
};

type FakeProducer = {
  options: KafkaProducerOptions | undefined;
  topics: Set<string>;
  sent: { topic: string; records: readonly ProducedRecord[] }[];
  // The span current at each send that succeeds, and whether it had ended then.
  spans: { spanId: string | undefined; ended: boolean }[];
  // How many sends fail before one succeeds.
  failures: number;
  closed: number;
};

let consumer: FakeConsumer;
let producer: FakeProducer;

jest.unstable_mockModule('./Client', () => ({
  createConsumer: (options: KafkaConsumerOptions) => {
    consumer.options = options;
    consumer.left = new AbortController();
    return {
      start: async (topics: readonly string[], handlers: ConsumerHandlers) => {
        consumer.topics = topics;
        consumer.handlers = handlers;
        if (consumer.startError !== undefined) {
          throw consumer.startError;
        }
        consumer.owned = [...consumer.assignment];
        await handlers.assigned(consumer.assignment);
      },
      commit: async (offsets: readonly CommitOffset[]) => {
        const { signal } = consumer.left;
        if (signal.aborted) {
          consumer.refused.push([...offsets]);
          throw new Error('it is not in its group');
        }
        if (consumer.failures > 0) {
          consumer.failures -= 1;
          consumer.refused.push([...offsets]);
          throw new Error('COORDINATOR_NOT_AVAILABLE');
        }
        consumer.commits.push([...offsets]);
        // A commit that still waits for Kafka when it leaves fails.
        await Promise.race([
          consumer.answer,
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new Error('it left its group before Kafka answered'));
            });
          }),
        ]);
      },
      pause: (partitions: readonly TopicPartition[]) => {
        consumer.paused.push(...partitions);
      },
      resume: (partitions: readonly TopicPartition[]) => {
        consumer.resumed.push(...partitions);
      },
      // As the client leaves its group: it takes no commit from then on, waits
      // for a rebalance in progress, and tells the listener that it loses the
      // partitions it has left.
      stop: async () => {
        consumer.stopped += 1;
        consumer.left.abort();
        await consumer.leaving();
        await consumer.rebalance;
        if (consumer.owned.length > 0) {
          await revoke(consumer.owned);
        }
      },
    };
  },
  createProducer: (options: KafkaProducerOptions) => {
    producer.options = options;
    return {
      hasTopic: (topic: string) => Promise.resolve(producer.topics.has(topic)),
      send: (topic: string, records: readonly ProducedRecord[]) => {
        if (producer.failures > 0) {
          producer.failures -= 1;
          return Promise.reject(new Error('NOT_ENOUGH_REPLICAS'));
        }
        producer.sent.push({ topic, records });
        const spanId = telemetry.current()?.spanId;
        const ended = telemetry.spans.find((span) => span.spanId === spanId)?.endTime !== undefined;
        producer.spans.push({ spanId, ended });
        return Promise.resolve(records.map(() => ({ partition: 0, offset: 0 })));
      },
      close: () => {
        producer.closed += 1;
        return Promise.resolve();
      },
    };
  },
}));

// The group takes partitions away, and waits for the listener.
function revoke(partitions: readonly TopicPartition[], lost = false): Promise<void> {
  const keys = new Set(partitions.map(({ topic, partition }) => `${topic}/${String(partition)}`));
  consumer.owned = consumer.owned.filter(({ topic, partition }) => !keys.has(`${topic}/${String(partition)}`));
  consumer.rebalance = handlers().revoked(partitions, lost);
  return consumer.rebalance;
}

const { KafkaListener } = await import('./KafkaListener');
const { KafkaRoute } = await import('./KafkaRoute');
const { AgentCall, WorkflowCall } = await import('./WorkflowCall');
type Config = ConstructorParameters<typeof KafkaListener>[1];
type RouteOptions = NonNullable<ConstructorParameters<typeof KafkaRoute>[2]>;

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
// the mapping gives. `fail` makes setting a value throw, as a fault would.
// A context whose executions keep results, but for the first `failures`,
// which can't: a fault the script did not cause.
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

function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void } {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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
  partition: number,
  offset: number,
  value: unknown,
  headers: Record<string, string> = {},
  topic = 'shop.orders',
): ConsumedMessage {
  return {
    topic,
    partition,
    offset,
    key: bytes(`o-${String(offset)}`),
    value: typeof value === 'string' ? bytes(value) : bytes(JSON.stringify(value)),
    headers,
    timestamp: Date.UTC(2026, 10, 30, 9, 30),
  };
}

// The condition of a route of the type its message's header gives.
const ofType = (type: string): IResolver => ({
  resolve: (context) => Promise.resolve((context.message as { headers: Record<string, string> }).headers.type === type),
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

function route(id: string, options: Partial<RouteOptions> = {}, topic = 'shop.orders') {
  return new KafkaRoute(id, topic, { workflow: new WorkflowCall(`${id}-workflow`, order), retryDelay: 1, ...options });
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
  routes = [route('placed', { condition: ofType('OrderPlaced') })],
  session?: IResolver,
  traced?: readonly string[] | Readonly<Record<string, IResolver>>,
) {
  const made = new KafkaListener('shop', { brokers: 'kafka:9092', groupId: 'fulfilment', ...config }, logs, events, {
    description: "The shop's orders",
    session,
    traced,
    telemetry: telemetry.handle('KafkaListener', 'shop'),
    source: at(9),
  });
  made.setRoutes(routes);
  return made;
}

beforeEach(() => {
  logs = new Logs();
  events = new Events();
  telemetry = new RecordingTelemetry();
  consumer = {
    options: undefined,
    topics: [],
    handlers: undefined,
    assignment: [
      { topic: 'shop.orders', partition: 0 },
      { topic: 'shop.orders', partition: 1 },
    ],
    startError: undefined,
    commits: [],
    failures: 0,
    refused: [],
    answer: Promise.resolve(),
    owned: [],
    rebalance: Promise.resolve(),
    left: new AbortController(),
    leaving: () => undefined,
    paused: [],
    resumed: [],
    stopped: 0,
  };
  producer = {
    options: undefined,
    topics: new Set(['shop.orders', 'shop.returns', 'shop.orders.dead']),
    sent: [],
    spans: [],
    failures: 0,
    closed: 0,
  };
});

const commits = () => consumer.commits.flat();
function handlers(): ConsumerHandlers {
  if (consumer.handlers === undefined) {
    throw new Error('The listener has not started its consumer');
  }
  return consumer.handlers;
}

describe('KafkaListener', () => {
  it('names itself and keeps its settings', () => {
    const shop = listener();
    expect(shop.getId()).toBe('shop');
    expect(shop.getType()).toBe('KafkaListener');
    expect(shop.getDescription()).toBe("The shop's orders");
    expect(shop.getConfig()).toEqual({ brokers: 'kafka:9092', groupId: 'fulfilment' });
  });

  it.each<[string, Partial<Config>, string]>([
    ['no groupId', { groupId: '' }, "KafkaListener 'shop' needs a groupId: the consumer group it is a member of"],
    [
      'a sessionTimeout with the protocol consumer',
      { groupProtocol: 'consumer', sessionTimeout: 10_000 },
      "KafkaListener 'shop': sessionTimeout is the brokers' with groupProtocol = \"consumer\"",
    ],
    ['a concurrency of 0', { concurrency: 0 }, "KafkaListener 'shop': concurrency must be a whole number, 1 or more"],
    [
      'a drainTimeout below 0',
      { drainTimeout: -1 },
      "KafkaListener 'shop': drainTimeout must be a whole number, 0 or more",
    ],
    [
      'settings that do not hold together',
      { user: 'shop' },
      "KafkaListener 'shop': user and password are used only with sasl",
    ],
  ])('refuses %s', (_case, config, error) => {
    expect(() => listener(config)).toThrow(error);
  });

  it('warns of a password sent unencrypted', () => {
    listener({ sasl: 'plain', user: 'shop', password: 'secret' });
    expect(logs.entries).toEqual([
      {
        level: 'warn',
        message: 'KafkaListener \'shop\': sasl = "plain" without ssl sends the password unencrypted',
        details: { listener: 'shop' },
      },
    ]);
  });

  it('refuses routes of one topic that read it in different formats', () => {
    expect(() => listener({}, [route('a'), route('b', { format: 'text' })])).toThrow(
      "KafkaListener 'shop': the routes 'a' and 'b' read the topic 'shop.orders' in different formats",
    );
  });

  it("joins its group as a member that reads its routes' topics, after it checked that they exist", async () => {
    const shop = listener({ clientId: 'shop-1', startFrom: 'earliest', sessionTimeout: 30_000 }, [
      route('placed', { condition: ofType('OrderPlaced'), onFailure: 'dead-letter', deadLetter: 'shop.orders.dead' }),
      route('returns', {}, 'shop.returns'),
    ]);
    await shop.start(contextOf(resolverOf().resolve));
    expect(consumer.topics).toEqual(['shop.orders', 'shop.returns']);
    expect(consumer.options).toMatchObject({
      clientId: 'shop-1',
      groupId: 'fulfilment',
      startFrom: 'earliest',
      sessionTimeout: 30_000,
      what: "KafkaListener 'shop'",
      logFields: { listener: 'shop' },
    });
    expect(logs.messages()).toEqual(['Partitions were assigned', 'The Kafka listener started']);
    expect(logs.entries[1]?.details).toEqual({
      listener: 'shop',
      group: 'fulfilment',
      topics: ['shop.orders', 'shop.returns'],
      partitions: ['shop.orders/0', 'shop.orders/1'],
    });
    await shop.stop();
  });

  it.each<[string, () => ReturnType<typeof route>[], string]>([
    [
      'a topic',
      () => [route('placed', {}, 'shop.ordrs')],
      "Cannot start KafkaListener 'shop': the topic 'shop.ordrs' of the route 'placed' doesn't exist",
    ],
    [
      'a dead-letter topic',
      () => [route('placed', { onFailure: 'dead-letter', deadLetter: 'shop.dead' })],
      "Cannot start KafkaListener 'shop': the dead-letter topic 'shop.dead' of the route 'placed' doesn't exist",
    ],
  ])("doesn't start when %s doesn't exist", async (_case, routes, error) => {
    const shop = listener({}, routes());
    await expect(shop.start(contextOf(resolverOf().resolve))).rejects.toThrow(error);
    expect(consumer.options).toBeUndefined();
    expect(producer.closed).toBe(1);
  });

  it("doesn't check its topics with verify = false, and fails as its consumer does", async () => {
    consumer.startError = new Error("KafkaListener 'shop' could not connect to Kafka: broker transport failure");
    const shop = listener({ verify: false }, [route('placed', {}, 'shop.ordrs')]);
    await expect(shop.start(contextOf(resolverOf().resolve))).rejects.toThrow('could not connect to Kafka');
    expect(producer.options).toBeUndefined();
    expect(consumer.stopped).toBe(1);
    // It can be started again.
    consumer.startError = undefined;
    await shop.start(contextOf(resolverOf().resolve));
    await shop.stop();
  });

  it('refuses to start twice, or with two routes of one id', async () => {
    const shop = listener();
    await shop.start(contextOf(resolverOf().resolve));
    await expect(shop.start(contextOf(resolverOf().resolve))).rejects.toThrow(
      "KafkaListener 'shop' is already started",
    );
    await shop.stop();
    await expect(
      listener({}, [route('a'), route('a', {}, 'shop.returns')]).start(contextOf(resolverOf().resolve)),
    ).rejects.toThrow("KafkaListener 'shop' has two routes with the id 'a'");
  });

  it('consumes nothing when it is turned off', async () => {
    const shop = new KafkaListener('shop', { brokers: 'kafka:9092', groupId: 'g' }, logs, events, { enabled: false });
    shop.setRoutes([route('placed')]);
    await shop.start(contextOf(resolverOf().resolve));
    expect(consumer.options).toBeUndefined();
    expect(logs.messages()).toEqual(['The Kafka listener is disabled, so it consumes nothing']);
    await shop.stop();
  });

  it('handles a message in an execution of its own, with the workflow its route calls, and commits it', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ status: 'fulfilled' }));
    const context = contextOf(resolve);
    const session: IResolver = {
      resolve: (values) => Promise.resolve({ orderId: (values.message as { key: string }).key }),
    };
    const shop = listener({}, [route('placed', { condition: ofType('OrderPlaced') })], session);
    await shop.start(context);
    handlers().message(
      message(
        1,
        41,
        { orderId: 'o-41' },
        { type: 'OrderPlaced', traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
      ),
    );
    await until(() => events.names().includes('message.completed'));
    expect(calls).toEqual([['placed-workflow', { orderId: 'o-41' }]]);
    expect(context.runs[0]?.values).toMatchObject({
      message: {
        topic: 'shop.orders',
        partition: 1,
        offset: 41,
        key: 'o-41',
        value: { orderId: 'o-41' },
        headers: { type: 'OrderPlaced' },
        timestamp: '2026-11-30T09:30:00.000Z',
      },
      session: { id: 's1', orderId: 'o-41' },
    });
    expect(context.runs[0]?.set).toEqual({ workflow: { status: 'fulfilled' } });
    expect(events.emitted).toEqual([
      {
        name: 'message.received',
        data: { route: 'placed', topic: 'shop.orders', partition: 1, offset: 41, workflow: 'placed-workflow' },
      },
      {
        name: 'message.completed',
        data: {
          route: 'placed',
          topic: 'shop.orders',
          partition: 1,
          offset: 41,
          workflow: 'placed-workflow',
          attempts: 1,
          duration: expect.any(Number) as unknown,
        },
      },
    ]);
    await shop.stop();
    // The offset after the message: the next to read.
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 1, offset: 42 }]);
  });

  it("goes on with the producer's trace, in a consumer span of its own, and records how long it took", async () => {
    const shop = listener();
    await shop.start(contextOf(resolverOf().resolve));
    handlers().message(
      message(
        0,
        7,
        { orderId: 'o-7' },
        { type: 'OrderPlaced', traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
      ),
    );
    await until(() => events.names().includes('message.completed'));
    // Named for the listener, as the script writes it (OBS-011).
    const [span] = telemetry.named('KafkaListener(shop)');
    expect(span).toMatchObject({
      kind: 'consumer',
      traceId: '0af7651916cd43dd8448eb211c80319c',
      parentSpanId: 'b7ad6b7169203331',
      remoteParent: true,
      attributes: {
        'tessere.block.type': 'KafkaListener',
        'tessere.block.id': 'shop',
        'code.file.path': 'index.tess',
        'code.line.number': 10,
        'messaging.system': 'kafka',
        'messaging.operation.name': 'process',
        'messaging.destination.name': 'shop.orders',
        'messaging.destination.partition.id': '0',
        'messaging.kafka.offset': 7,
        'messaging.consumer.group.name': 'fulfilment',
        'tessere.route.id': 'placed',
        'tessere.session.id': 's1',
        'tessere.outcome': 'completed',
      },
      failure: undefined,
    });
    expect(span?.endTime).toEqual(expect.any(Number));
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
          correlationId: (values.message as { headers: Record<string, string> }).headers['correlation-id'],
          customer: 'Ada',
        }),
    };
    const shop = listener({}, undefined, session, ['correlationId']);
    await shop.start(contextOf(resolverOf().resolve));
    handlers().message(message(0, 7, { orderId: 'o-7' }, { type: 'OrderPlaced', 'correlation-id': 'c-1' }));
    await until(() => events.names().includes('message.completed'));

    const [span] = telemetry.named('KafkaListener(shop)');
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
      handlers().message(message(0, 7, { orderId: 'o-7' }));
      await until(() => events.names().includes('message.completed'));

      const [span] = telemetry.named('KafkaListener(shop)');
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
    handlers().message(
      message(
        0,
        7,
        { orderId: 'o-7' },
        { type: 'OrderPlaced', traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
      ),
    );
    // Nor does one no route takes, or one it can't read, which stops its partition.
    handlers().message(message(0, 8, { orderId: 'o-8' }, { type: 'OrderShipped' }));
    handlers().message(message(0, 9, 'not an order', { type: 'OrderPlaced' }));
    await until(() => events.names().includes('message.completed') && events.names().includes('message.rejected'));
    expect(events.names()).toContain('message.skipped');
    expect(calls).toEqual([['placed-workflow', { orderId: 'o-7' }]]);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 9 }]);
  });

  it('skips a message no route takes, in its span, with a false route for each route of its topic, and commits it', async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [
      route('placed', { condition: ofType('OrderPlaced') }),
      route('cancelled', { condition: ofType('OrderCancelled') }),
      route('returned', {}, 'shop.returns'),
    ]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 3, { orderId: 'o-3' }, { type: 'OrderShipped' }));
    await until(() => events.names().includes('message.skipped'));
    expect(events.emitted).toEqual([
      { name: 'message.skipped', data: { topic: 'shop.orders', partition: 0, offset: 3 } },
    ]);
    expect(calls).toEqual([]);

    const [span] = telemetry.named('KafkaListener(shop)');
    expect(span).toMatchObject({ kind: 'consumer', failure: undefined, endTime: expect.any(Number) as unknown });
    expect(span?.attributes).toMatchObject({
      'tessere.outcome': 'skipped',
      'messaging.destination.name': 'shop.orders',
    });
    expect(span?.attributes).not.toHaveProperty(['tessere.route.id']);
    // The routes of its topic, and only those, each with its false condition,
    // ended at once.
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
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 4 }]);
  });

  it("tries the routes of a message's topic in its span, in order, until one takes it", async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [
      route('audit', { condition: ofType('Audit'), source: at(12) }),
      route('placed', { condition: ofType('OrderPlaced'), source: at(16) }),
      route('rest', {}),
    ]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 1, { orderId: 'o-1' }, { type: 'OrderPlaced' }));
    await until(() => events.names().includes('message.completed'));
    expect(calls).toEqual([['placed-workflow', { orderId: 'o-1' }]]);

    const [span] = telemetry.named('KafkaListener(shop)');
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
    handlers().message(message(0, 2, { orderId: 'o-2' }, { type: 'Other' }));
    await until(() => events.data('message.completed').length === 2);
    const [rest] = telemetry.named('Route(rest)');
    expect(rest?.parentSpanId).toBe(telemetry.named('KafkaListener(shop)')[1]?.spanId);
    expect(rest?.attributes).not.toHaveProperty(['tessere.condition']);
    expect(telemetry.named('Route(audit)').map(({ attributes }) => attributes['tessere.condition'])).toEqual([
      false,
      false,
    ]);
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
    handlers().message(message(0, 5, { orderId: 'o-5' }));
    await until(() => events.names().includes('message.completed'));

    const [span] = telemetry.named('KafkaListener(shop)');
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
    expect(telemetry.named('KafkaListener(shop)')).toHaveLength(1);
    await shop.stop();
  });

  it('emits its own events in the span of the message, not that of its route', async () => {
    let failures = 1;
    const session: IResolver = { resolve: () => Promise.reject(new Error('no key')) };
    const { resolve } = resolverOf(() =>
      failures-- > 0 ? Promise.reject(new Error('down')) : Promise.resolve('done'),
    );
    const shop = listener({}, [route('placed', { retryDelay: 1 })], session);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 5, { orderId: 'o-5' }));
    await until(() => events.names().includes('message.completed'));
    expect(events.names()).toEqual(['session.unmapped', 'message.received', 'message.retried', 'message.completed']);
    const [span] = telemetry.named('KafkaListener(shop)');
    expect(span?.spanId).toEqual(expect.any(String));
    expect(events.spanIds).toEqual(events.names().map(() => span?.spanId));
    await shop.stop();
  });

  it('takes a message by the first route of its topic whose condition holds, and calls an agent', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ answer: 'ok' }));
    const context = contextOf(resolve);
    const shop = listener({}, [
      route('placed', { condition: ofType('OrderPlaced') }),
      new KafkaRoute('rest', 'shop.orders', { agent: new AgentCall('clerk', undefined) }),
    ]);
    await shop.start(context);
    handlers().message(message(0, 1, { orderId: 'o-1' }, { type: 'Other' }));
    await until(() => events.names().includes('message.completed'));
    expect(calls).toEqual([['clerk', undefined]]);
    expect(context.runs[0]?.set).toEqual({ agent: { answer: 'ok' } });
    expect(events.data('message.received')[0]).toMatchObject({ route: 'rest', agent: 'clerk' });
    await shop.stop();
  });

  it('reports a session mapping that failed first, and handles the message all the same', async () => {
    const session: IResolver = { resolve: () => Promise.reject(new Error('no key')) };
    const shop = listener({}, undefined, session);
    await shop.start(contextOf(resolverOf().resolve));
    handlers().message(message(0, 1, { orderId: 'o-1' }, { type: 'OrderPlaced' }));
    await until(() => events.names().includes('message.completed'));
    expect(events.emitted[0]).toEqual({
      name: 'session.unmapped',
      data: { topic: 'shop.orders', partition: 0, offset: 1, error: 'no key' },
    });
    await shop.stop();
  });

  it('retries a run that fails, with retry, until it completes, while its partition waits', async () => {
    let failures = 2;
    const { calls, resolve } = resolverOf(() =>
      failures-- > 0 ? Promise.reject(new Error('down')) : Promise.resolve('done'),
    );
    const shop = listener({}, [route('placed', { condition: ofType('OrderPlaced'), retryDelay: 1, maxRetryDelay: 2 })]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 5, { orderId: 'o-5' }, { type: 'OrderPlaced' }));
    handlers().message(message(0, 6, { orderId: 'o-6' }, { type: 'OrderPlaced' }));
    await until(() => events.data('message.completed').length === 2);
    expect(calls.map(([, params]) => params)).toEqual([
      { orderId: 'o-5' },
      { orderId: 'o-5' },
      { orderId: 'o-5' },
      { orderId: 'o-6' },
    ]);
    expect(events.data('message.retried')).toEqual([
      expect.objectContaining({ offset: 5, attempt: 1, delay: 1 }) as unknown,
      expect.objectContaining({ offset: 5, attempt: 2, delay: 2 }) as unknown,
    ]);
    expect(events.data('message.completed')[0]).toMatchObject({ offset: 5, attempts: 3 });
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 7 }]);
  });

  it('skips a message whose run keeps failing, with skip, after its retries', async () => {
    const { calls, resolve } = resolverOf(() =>
      Promise.reject(Object.assign(new Error('PG down'), { code: 'PG_CONNECTION' })),
    );
    const shop = listener({}, [route('placed', { onFailure: 'skip', retryCount: 1 })]);
    await shop.start(contextOf(resolve));
    handlers().message(message(1, 9, { orderId: 'o-9' }));
    await until(() => events.names().includes('message.failed'));
    expect(calls).toHaveLength(2);
    expect(events.data('message.failed')).toEqual([
      {
        route: 'placed',
        topic: 'shop.orders',
        partition: 1,
        offset: 9,
        workflow: 'placed-workflow',
        reason: 'workflow',
        attempts: 2,
        action: 'skip',
        deadLetter: undefined,
        duration: expect.any(Number) as unknown,
      },
    ]);
    // The route's span fails with its message's.
    expect(telemetry.named('KafkaListener(shop)')[0]?.failure).toMatchObject({ type: 'PG_CONNECTION' });
    expect(telemetry.named('Route(placed)')[0]?.failure).toMatchObject({ type: 'PG_CONNECTION' });
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 1, offset: 10 }]);
  });

  it('sends a message whose run keeps failing to its dead-letter topic, as it came, with why, and then commits it', async () => {
    const { resolve } = resolverOf(() =>
      Promise.reject(Object.assign(new Error('PG down'), { code: 'PG_CONNECTION' })),
    );
    const shop = listener({}, [
      route('placed', { onFailure: 'dead-letter', retryCount: 0, deadLetter: 'shop.orders.dead' }),
    ]);
    await shop.start(contextOf(resolve));
    handlers().message(message(1, 9, { orderId: 'o-9' }, { type: 'OrderPlaced', tag: 'a' }));
    await until(() => producer.sent.length === 1);
    const [{ topic, records }] = producer.sent as [FakeProducer['sent'][number]];
    expect(topic).toBe('shop.orders.dead');
    expect(records).toEqual([
      {
        key: bytes('o-9'),
        value: bytes('{"orderId":"o-9"}'),
        headers: [
          ['type', 'OrderPlaced'],
          ['tag', 'a'],
          ['tessere.original.topic', 'shop.orders'],
          ['tessere.original.partition', '1'],
          ['tessere.original.offset', '9'],
          ['tessere.original.timestamp', '2026-11-30T09:30:00.000Z'],
          ['tessere.consumer.group', 'fulfilment'],
          ['tessere.route', 'placed'],
          ['tessere.reason', 'workflow'],
          ['tessere.error', 'PG_CONNECTION: PG down'],
          ['tessere.attempts', '1'],
        ],
      },
    ]);
    expect(events.data('message.failed')[0]).toMatchObject({
      action: 'dead-letter',
      deadLetter: 'shop.orders.dead',
      attempts: 1,
    });
    // The send is the route's work, in its span, which has failed and ends after it.
    const [placed] = telemetry.named('Route(placed)');
    expect(producer.spans).toEqual([{ spanId: placed?.spanId, ended: false }]);
    expect(placed?.failure).toMatchObject({ type: 'PG_CONNECTION' });
    // The send has no span of its own.
    expect(telemetry.spans.map(({ name }) => name)).toEqual(['KafkaListener(shop)', 'Route(placed)']);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 1, offset: 10 }]);
  });

  it('tries the dead-letter topic again until it has the message', async () => {
    producer.failures = 2;
    const shop = listener({}, [
      route('placed', { onFailure: 'dead-letter', retryCount: 0, deadLetter: 'shop.orders.dead' }),
    ]);
    await shop.start(contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve));
    handlers().message(message(0, 1, { orderId: 'o-1' }));
    await until(() => producer.sent.length === 1);
    expect(logs.messages().filter((text) => text.includes('dead-letter'))).toEqual([
      'The Kafka listener could not send a message to its dead-letter topic, and tries again',
      'The Kafka listener could not send a message to its dead-letter topic, and tries again',
    ]);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 2 }]);
  });

  it("rejects a message it can't read by the first route of its topic, which sends it to its dead-letter topic at once", async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [
      route('placed', { condition: ofType('OrderPlaced'), onFailure: 'dead-letter', deadLetter: 'shop.orders.dead' }),
      route('cancelled', { condition: ofType('OrderCancelled') }),
    ]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 3, 'not an order', { type: 'OrderCancelled' }));
    await until(() => producer.sent.length === 1);
    expect(calls).toEqual([]);
    expect(events.data('message.rejected')).toEqual([
      {
        route: 'placed',
        topic: 'shop.orders',
        partition: 0,
        offset: 3,
        reason: 'format',
        problems: ["its value can't be read as json: it is not JSON"],
        action: 'dead-letter',
        deadLetter: 'shop.orders.dead',
      },
    ]);
    expect(producer.sent[0]?.records[0]?.headers).toEqual(
      expect.arrayContaining([
        ['tessere.reason', 'format'],
        ['tessere.error', "its value can't be read as json: it is not JSON"],
        ['tessere.attempts', '0'],
      ]),
    );
    // The first route's span, whose condition isn't evaluated, fails with the
    // message's; the routes after it have none.
    const [span] = telemetry.named('KafkaListener(shop)');
    expect(span).toMatchObject({ failure: { type: 'format' }, attributes: { 'tessere.route.id': 'placed' } });
    const [placed] = childrenOf(span);
    expect(placed).toMatchObject({ name: 'Route(placed)', failure: { type: 'format' } });
    expect(placed?.attributes).not.toHaveProperty(['tessere.condition']);
    expect(telemetry.named('Route(cancelled)')).toEqual([]);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 4 }]);
  });

  it.each<[string, Partial<RouteOptions>, () => Promise<unknown>, string, unknown[]]>([
    [
      'a condition that fails',
      {
        condition: { resolve: () => Promise.reject(new TypeError("Cannot read properties of null (reading 'type')")) },
      },
      () => Promise.resolve('done'),
      'condition',
      ["Cannot read properties of null (reading 'type')"],
    ],
    [
      'parameters that can not be mapped',
      { workflow: new WorkflowCall('w', { resolve: () => Promise.reject(new RangeError('no orderId')) }) },
      () => Promise.resolve('done'),
      'mapping',
      ['no orderId'],
    ],
    [
      'parameters the workflow rejects',
      {},
      () => Promise.reject(new WorkflowParamsError('w', [{ path: '/orderId', message: 'must be a string' }])),
      'parameters',
      [{ path: '/orderId', message: 'must be a string' }],
    ],
  ])('rejects a message for %s, and skips it with skip', async (_case, options, answer, reason, problems) => {
    const shop = listener({}, [route('placed', { onFailure: 'skip', ...options })]);
    await shop.start(contextOf(resolverOf(answer).resolve));
    handlers().message(message(1, 2, { orderId: 'o-2' }));
    await until(() => events.names().includes('message.rejected'));
    expect(events.data('message.rejected')[0]).toMatchObject({ route: 'placed', reason, problems, action: 'skip' });
    expect(telemetry.named('KafkaListener(shop)')[0]?.failure).toMatchObject({ type: reason });
    // The metric says why, as the span does.
    await until(() => telemetry.values('messaging.process.duration').length === 1);
    expect(telemetry.values('messaging.process.duration')[0]?.attributes).toMatchObject({ 'error.type': reason });
    // The route's span fails with the message's, but for a condition or a
    // mapping that throws, whose error occurred in the route, and is on its
    // span. A condition that throws gives no result, and a route without one
    // none either.
    const [placed] = telemetry.named('Route(placed)');
    expect(placed?.failure).toEqual(
      reason === 'condition'
        ? { type: 'TypeError', message: "Cannot read properties of null (reading 'type')" }
        : reason === 'mapping'
          ? { type: 'RangeError', message: 'no orderId' }
          : { type: reason },
    );
    expect(placed?.attributes).not.toHaveProperty(['tessere.condition']);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 1, offset: 3 }]);
  });

  it('stops a partition at a message it rejects, with retry, while its other partitions go on', async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [route('placed')]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 1, 'not an order'));
    handlers().message(message(0, 2, { orderId: 'o-2' }));
    handlers().message(message(1, 1, { orderId: 'p-1' }));
    await until(() => events.names().includes('message.rejected') && events.names().includes('message.completed'));
    await new Promise((done) => setTimeout(done, 20));
    expect(events.data('message.rejected')[0]).toMatchObject({
      partition: 0,
      offset: 1,
      reason: 'format',
      action: 'stop',
    });
    expect(calls).toEqual([['placed-workflow', { orderId: 'p-1' }]]);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 1, offset: 2 }]);
    expect(logs.entries.find(({ message: text }) => text === 'The Kafka listener stopped')?.details).toEqual({
      listener: 'shop',
      dropped: 1,
    });
  });

  it('runs at most concurrency messages at once, one for each partition', async () => {
    const gates: ((value: unknown) => void)[] = [];
    const { calls, resolve } = resolverOf(() => {
      const gate = deferred();
      gates.push(gate.resolve);
      return gate.promise;
    });
    consumer.assignment = [0, 1, 2].map((partition) => ({ topic: 'shop.orders', partition }));
    const shop = listener({ concurrency: 2 }, [route('placed')]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 1, { orderId: 'a' }));
    handlers().message(message(0, 2, { orderId: 'b' }));
    handlers().message(message(1, 1, { orderId: 'c' }));
    handlers().message(message(2, 1, { orderId: 'd' }));
    await until(() => calls.length === 2);
    await new Promise((done) => setTimeout(done, 10));
    expect(calls.map(([, params]) => params)).toEqual([{ orderId: 'a' }, { orderId: 'c' }]);
    gates[0]?.('done');
    await until(() => calls.length === 3);
    expect(calls[2]?.[1]).toEqual({ orderId: 'b' });
    for (const gate of gates) {
      gate('done');
    }
    await until(() => calls.length === 4);
    gates[3]?.('done');
    await shop.stop();
  });

  it('pauses a partition whose messages wait, and resumes it once they are handled', async () => {
    const gate = deferred();
    const { resolve } = resolverOf(() => gate.promise);
    const shop = listener({}, [route('placed')]);
    await shop.start(contextOf(resolve));
    for (let offset = 0; offset <= 51; offset += 1) {
      handlers().message(message(0, offset, { orderId: `o-${String(offset)}` }));
    }
    expect(consumer.paused).toEqual([{ topic: 'shop.orders', partition: 0 }]);
    gate.resolve('done');
    await until(() => consumer.resumed.length === 1);
    expect(consumer.resumed).toEqual([{ topic: 'shop.orders', partition: 0 }]);
    await until(() => events.data('message.completed').length === 52);
    await shop.stop();
  });

  it('lets the runs of partitions the group takes away finish, commits them, and drops what waited', async () => {
    const gate = deferred();
    const { calls, resolve } = resolverOf(() => gate.promise);
    const shop = listener({}, [route('placed')]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 1, { orderId: 'a' }));
    handlers().message(message(0, 2, { orderId: 'b' }));
    await until(() => calls.length === 1);
    const revoked = handlers().revoked([{ topic: 'shop.orders', partition: 0 }], false);
    gate.resolve('done');
    await revoked;
    expect(calls).toHaveLength(1);
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 2 }]);
    expect(logs.entries.find(({ message: text }) => text === 'Partitions were revoked')?.details).toEqual({
      listener: 'shop',
      partitions: ['shop.orders/0'],
      lost: false,
    });
    // A message of a partition it no longer owns is not handled.
    handlers().message(message(0, 3, { orderId: 'c' }));
    await new Promise((done) => setTimeout(done, 10));
    expect(calls).toHaveLength(1);
    await shop.stop();
  });

  it("commits nothing for partitions it lost, and gives up a retry's wait when it loses its partition", async () => {
    const { calls, resolve } = resolverOf(() => Promise.reject(new Error('down')));
    const shop = listener({}, [route('placed', { retryDelay: 60_000 })]);
    await shop.start(contextOf(resolve));
    handlers().message(message(0, 1, { orderId: 'a' }));
    await until(() => events.names().includes('message.retried'));
    await handlers().revoked([{ topic: 'shop.orders', partition: 0 }], true);
    expect(calls).toHaveLength(1);
    expect(commits()).toEqual([]);
    expect(telemetry.named('KafkaListener(shop)')[0]?.failure).toBeDefined();
    expect(telemetry.named('Route(placed)')[0]?.failure).toBeDefined();
    await shop.stop();
  });

  it('commits what is ready once a second', async () => {
    const shop = listener({}, [route('placed')]);
    await shop.start(contextOf(resolverOf().resolve));
    handlers().message(message(1, 5, { orderId: 'o-5' }));
    await until(() => consumer.commits.length === 1, 3_000);
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 1, offset: 6 }]);
    await shop.stop();
  }, 10_000);

  // A group without an offset for a partition starts at its end each time, so
  // that it would miss what came before the listener had handled a message.
  describe('in a partition that is new to its group', () => {
    const at = (offset: number) => ({ topic: 'shop.orders', partition: 0, offset });
    const refusals = () =>
      logs.entries.filter(({ message: text }) => text === 'The Kafka listener could not commit its offsets');

    beforeEach(() => {
      consumer.assignment = [
        { topic: 'shop.orders', partition: 0, start: 5 },
        { topic: 'shop.orders', partition: 1 },
      ];
    });

    it('commits where it starts before it has a message, so that the next start goes on from there', async () => {
      const shop = listener({}, [route('placed')]);
      await shop.start(contextOf(resolverOf().resolve));
      expect(consumer.commits).toEqual([[at(5)]]);
      await shop.stop();
      expect(consumer.commits).toEqual([[at(5)]]);
    });

    it('leaves a message that waits for a retry to the next start', async () => {
      const shop = listener({}, [route('placed', { retryDelay: 60_000 })]);
      await shop.start(contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve));
      handlers().message(message(0, 5, { orderId: 'o-5' }));
      await until(() => events.names().includes('message.retried'));
      await shop.stop();
      // The offset of the message itself.
      expect(commits()).toEqual([at(5)]);
    });

    it('tries again to commit where it starts until Kafka has it, and says that it failed', async () => {
      consumer.failures = 1;
      const shop = listener({}, [route('placed')]);
      await shop.start(contextOf(resolverOf().resolve));
      expect(consumer.refused).toEqual([[at(5)]]);
      expect(refusals().map(({ level, details }) => ({ level, details }))).toEqual([
        {
          level: 'warn',
          details: { listener: 'shop', partitions: ['shop.orders/0'], error: 'COORDINATOR_NOT_AVAILABLE' },
        },
      ]);
      await until(() => consumer.commits.length === 1, 3_000);
      await shop.stop();
      expect(consumer.commits).toEqual([[at(5)]]);
      expect(refusals()).toHaveLength(1);
    }, 10_000);

    it('commits a message it handled in the place of a start that Kafka refused', async () => {
      consumer.failures = 1;
      const shop = listener({}, [route('placed')]);
      await shop.start(contextOf(resolverOf().resolve));
      handlers().message(message(0, 5, { orderId: 'o-5' }));
      await until(() => events.names().includes('message.completed'));
      await shop.stop();
      expect(consumer.commits).toEqual([[at(6)]]);
    });

    it('tries a last time when the group takes the partition away, and never after that', async () => {
      consumer.failures = 2;
      const shop = listener({}, [route('placed')]);
      await shop.start(contextOf(resolverOf().resolve));
      await handlers().revoked([{ topic: 'shop.orders', partition: 0 }], false);
      expect(consumer.refused).toEqual([[at(5)], [at(5)]]);
      expect(refusals()).toHaveLength(2);
      // Longer than between two commits: the offset may be another member's by now.
      await new Promise((done) => setTimeout(done, 1_200));
      await shop.stop();
      expect(consumer.commits).toEqual([]);
    }, 10_000);

    it('says so when it stops before Kafka has where it starts, and starts anew the next time', async () => {
      consumer.failures = 2;
      const shop = listener({}, [route('placed')]);
      await shop.start(contextOf(resolverOf().resolve));
      await shop.stop();
      expect(refusals()).toHaveLength(2);
      consumer.assignment = [{ topic: 'shop.orders', partition: 0 }];
      await shop.start(contextOf(resolverOf().resolve));
      await shop.stop();
      expect(consumer.commits).toEqual([]);
    });
  });

  it('makes one commit after another, so that an older offset never lands on a newer one', async () => {
    const shop = listener({}, [route('placed')]);
    await shop.start(contextOf(resolverOf().resolve));
    const gate = deferred();
    consumer.answer = gate.promise;
    handlers().message(message(0, 5, { orderId: 'o-5' }));
    await until(() => consumer.commits.length === 1, 3_000);
    handlers().message(message(0, 6, { orderId: 'o-6' }));
    await until(() => events.data('message.completed').length === 2);
    const revoked = handlers().revoked([{ topic: 'shop.orders', partition: 0 }], false);
    await new Promise((done) => setTimeout(done, 10));
    expect(commits().map(({ offset }) => offset)).toEqual([6]);
    gate.resolve(undefined);
    await revoked;
    expect(commits().map(({ offset }) => offset)).toEqual([6, 7]);
    await shop.stop();
  }, 10_000);

  it('names the partitions whose runs are still going after the drain timeout, and stops', async () => {
    const { calls, resolve } = resolverOf(() => new Promise(() => undefined));
    const shop = listener({ drainTimeout: 20 }, [route('placed')]);
    await shop.start(contextOf(resolve));
    handlers().message(message(1, 5, { orderId: 'o-5' }));
    await until(() => calls.length === 1);
    await shop.stop();
    expect(
      logs.entries.find(({ message: text }) => text === 'Runs were still going after the drain timeout')?.details,
    ).toEqual({
      listener: 'shop',
      drainTimeout: 20,
      partitions: ['shop.orders/1'],
    });
    expect(consumer.stopped).toBe(1);
    expect(producer.closed).toBe(1);
  });

  describe('with runs in progress', () => {
    const at = (partition: number, offset: number) => ({ topic: 'shop.orders', partition, offset });
    const first = { topic: 'shop.orders', partition: 0 };
    const logged = (text: string) => logs.entries.filter((entry) => entry.message === text);
    const STILL = 'Runs were still going after the drain timeout';
    const REFUSED = 'The Kafka listener could not commit its offsets';

    // A listener with a run of each partition given, each of which ends as
    // the test says. Its time is the test's from then on.
    async function running(partitions: readonly number[], drainTimeout = 2_000) {
      const gates = new Map(partitions.map((partition) => [`o-${String(partition)}`, deferred()]));
      const { calls, resolve } = resolverOf((_id, params) => {
        const gate = gates.get((params as { orderId: string }).orderId);
        return gate === undefined ? Promise.resolve('done') : gate.promise;
      });
      const shop = listener({ drainTimeout }, [route('placed')]);
      await shop.start(contextOf(resolve));
      for (const partition of partitions) {
        handlers().message(message(partition, 5, { orderId: `o-${String(partition)}` }));
      }
      await until(() => calls.length === partitions.length);
      jest.useFakeTimers();
      return {
        shop,
        stop: () => {
          const state = { stopped: false, done: Promise.resolve() };
          state.done = shop.stop().then(() => {
            state.stopped = true;
          });
          return state;
        },
        end: (partition: number) => {
          gates.get(`o-${String(partition)}`)?.resolve('done');
        },
      };
    }
    const pass = (time: number) => jest.advanceTimersByTimeAsync(time);

    afterEach(() => {
      jest.useRealTimers();
    });

    it('waits for them once when it stops, and neither commits one that ends later nor says that it did', async () => {
      const { stop, end } = await running([0]);
      const stopping = stop();
      await pass(1_999);
      expect(consumer.stopped).toBe(0);
      await pass(1);
      expect(stopping.stopped).toBe(true);
      expect(logged(STILL)).toHaveLength(1);
      end(0);
      await pass(5_000);
      expect(events.names()).toContain('message.completed');
      expect(consumer.commits).toEqual([]);
      expect(consumer.refused).toEqual([]);
    });

    it('commits one that ends in time, and leaves its group at once', async () => {
      const { stop, end } = await running([0, 1]);
      const stopping = stop();
      await pass(1_000);
      end(0);
      await pass(500);
      end(1);
      await pass(0);
      expect(stopping.stopped).toBe(true);
      expect(commits()).toEqual(expect.arrayContaining([at(0, 6), at(1, 6)]));
      expect(consumer.refused).toEqual([]);
      expect(logged(STILL)).toEqual([]);
    });

    it('commits one that ends after the wait, while it commits the others', async () => {
      const { stop, end } = await running([0, 1]);
      const kafka = deferred();
      consumer.answer = kafka.promise;
      const stopping = stop();
      end(0);
      await pass(2_000);
      expect(consumer.commits).toEqual([[at(0, 6)]]);
      end(1);
      await pass(100);
      expect(consumer.stopped).toBe(0);
      kafka.resolve(undefined);
      await pass(0);
      expect(consumer.commits).toEqual([[at(0, 6)], [at(1, 6)]]);
      expect(stopping.stopped).toBe(true);
      expect(logged(REFUSED)).toEqual([]);
    });

    it('leaves one that ends while it leaves its group to the next start', async () => {
      const { stop, end } = await running([0]);
      consumer.leaving = async () => {
        end(0);
        await pass(10);
      };
      const stopping = stop();
      await pass(2_000);
      await stopping.done;
      expect(events.names()).toContain('message.completed');
      expect(consumer.commits).toEqual([]);
      expect(consumer.refused).toEqual([]);
    });

    it('gives those of partitions the group takes away while it stops what is left of the one wait', async () => {
      const { stop, end } = await running([0, 1]);
      const stopping = stop();
      await pass(1_500);
      const revoked = revoke([first, { topic: 'shop.orders', partition: 1 }]);
      await pass(400);
      end(0);
      await pass(99);
      expect(stopping.stopped).toBe(false);
      await pass(1);
      expect(stopping.stopped).toBe(true);
      await revoked;
      expect(commits()).toEqual([at(0, 6)]);
      expect(consumer.refused).toEqual([]);
      expect(logged(STILL)).toHaveLength(1);
    });

    it('commits those of partitions the group had begun to take away when it stops, until they go', async () => {
      const { stop, end } = await running([0, 1]);
      const revoked = revoke([first, { topic: 'shop.orders', partition: 1 }]);
      await pass(1_000);
      const stopping = stop();
      end(0);
      // The partitions go 2 seconds after the group began to take them.
      await pass(1_000);
      await revoked;
      expect(commits()).toEqual([at(0, 6)]);
      expect(stopping.stopped).toBe(false);
      // Its next owner handles the message again.
      end(1);
      await pass(0);
      expect(stopping.stopped).toBe(true);
      expect(commits()).toEqual([at(0, 6)]);
      expect(consumer.refused).toEqual([]);
    });

    it('gives those of partitions the group takes away the drain timeout, and goes on with the others', async () => {
      const { shop, end } = await running([0, 1]);
      let gone = false;
      const revoked = revoke([first]).then(() => {
        gone = true;
      });
      await pass(1_999);
      expect(gone).toBe(false);
      await pass(1);
      await revoked;
      expect(logged(STILL)).toHaveLength(1);
      end(0);
      end(1);
      await pass(0);
      await shop.stop();
      expect(commits()).toEqual([at(1, 6)]);
    });

    it("leaves its group 5 seconds after the wait when Kafka doesn't answer, and says what it could not commit", async () => {
      const { stop, end } = await running([0]);
      consumer.answer = new Promise(() => undefined);
      const stopping = stop();
      end(0);
      await pass(4_999);
      expect(consumer.stopped).toBe(0);
      await pass(1);
      expect(stopping.stopped).toBe(true);
      expect(consumer.commits).toEqual([[at(0, 6)]]);
      expect(logged(REFUSED).map(({ details }) => details)).toEqual([
        { listener: 'shop', partitions: ['shop.orders/0'], error: 'it left its group before Kafka answered' },
      ]);
    });

    it('sends its last offsets within those 5 seconds even when Kafka has not answered the commit before', async () => {
      const { stop, end } = await running([0, 1]);
      consumer.answer = new Promise(() => undefined);
      end(0);
      await pass(0);
      // The group takes the partition away, so that it is committed at once.
      const revoked = revoke([first]);
      await pass(0);
      expect(consumer.commits).toEqual([[at(0, 6)]]);
      const stopping = stop();
      end(1);
      await pass(5_000);
      expect(stopping.stopped).toBe(true);
      await revoked;
      expect(commits()).toContainEqual(at(1, 6));
    });
  });

  it('handles a message again after a fault the script did not cause, while its partition waits', async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [route('placed')]);
    await shop.start(contextOf(resolve, 2));
    handlers().message(message(0, 1, { orderId: 'o-1' }));
    handlers().message(message(0, 2, { orderId: 'o-2' }));
    await until(() => events.names().filter((name) => name === 'message.completed').length === 2);
    const fault = { route: 'placed', topic: 'shop.orders', partition: 0, offset: 1, reason: 'internal' };
    expect(events.data('message.retried')).toEqual([
      { ...fault, attempt: 1, delay: 1 },
      { ...fault, attempt: 2, delay: 2 },
    ]);
    expect(calls.map(([, params]) => params)).toEqual([
      { orderId: 'o-1' },
      { orderId: 'o-1' },
      { orderId: 'o-1' },
      { orderId: 'o-2' },
    ]);
    expect(logs.entries.find(({ level }) => level === 'error')).toMatchObject({
      message: 'A Kafka message failed unexpectedly',
      details: { listener: 'shop', topic: 'shop.orders', partition: 0, offset: 1, error: 'The store is gone' },
    });
    // Each time it is handled again is in a new span, whose route's span
    // fails with it.
    const spans = telemetry.named('KafkaListener(shop)');
    expect(spans.map(({ attributes }) => attributes['tessere.outcome'])).toEqual([
      'failed',
      'failed',
      'completed',
      'completed',
    ]);
    expect(
      spans.map((span) => telemetry.childrenOf(span).map(({ name, failure }) => [name, failure?.message])),
    ).toEqual([
      [['Route(placed)', 'The store is gone']],
      [['Route(placed)', 'The store is gone']],
      [['Route(placed)', undefined]],
      [['Route(placed)', undefined]],
    ]);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 3 }]);
  });

  it('handles a message again when no execution could be started for it', async () => {
    const { calls, resolve } = resolverOf();
    const shop = listener({}, [route('placed')]);
    const context = contextOf(resolve);
    let refusals = 1;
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
    handlers().message(message(0, 1, { orderId: 'o-1' }));
    await until(() => events.names().includes('message.completed'));
    expect(events.data('message.retried')).toEqual([
      { route: 'placed', topic: 'shop.orders', partition: 0, offset: 1, reason: 'internal', attempt: 1, delay: 1 },
    ]);
    expect(calls).toHaveLength(1);
    await shop.stop();
    expect(commits()).toEqual([{ topic: 'shop.orders', partition: 0, offset: 2 }]);
  });

  it('stops waiting to handle a message again when it stops, and commits nothing for it', async () => {
    const shop = listener({}, [route('placed', { retryDelay: 60_000 })]);
    await shop.start(contextOf(resolverOf().resolve, 1));
    handlers().message(message(0, 1, { orderId: 'o-1' }));
    await until(() => events.names().includes('message.retried'));
    await shop.stop();
    expect(events.data('message.retried')[0]).toMatchObject({ reason: 'internal', delay: 60_000 });
    expect(events.names()).not.toContain('message.completed');
    expect(commits()).toEqual([]);
  });

  describe('inject', () => {
    it('handles a message as one it reads, once, and gives the result', async () => {
      const { calls, resolve } = resolverOf(() => Promise.resolve({ status: 'fulfilled' }));
      const shop = listener();
      const reply = await shop.inject(contextOf(resolve), {
        topic: 'shop.orders',
        key: 'o-7',
        value: { orderId: 'o-7' },
        headers: { type: 'OrderPlaced' },
      });
      expect(reply).toEqual({
        route: 'placed',
        outcome: 'completed',
        action: 'commit',
        result: { status: 'fulfilled' },
      });
      expect(calls).toEqual([['placed-workflow', { orderId: 'o-7' }]]);
      expect(consumer.options).toBeUndefined();
    });

    it('says a message no route takes is skipped', async () => {
      await expect(
        listener().inject(contextOf(resolverOf().resolve), { topic: 'shop.orders', value: {} }),
      ).resolves.toEqual({
        outcome: 'skipped',
        action: 'commit',
      });
    });

    it('says when a failed run runs again, and what happens after the last retry', async () => {
      const { resolve } = resolverOf(() => Promise.reject(new Error('down')));
      const shop = listener({}, [
        route('placed', { onFailure: 'dead-letter', retryCount: 2, deadLetter: 'shop.orders.dead', retryDelay: 1_000 }),
      ]);
      await expect(
        shop.inject(contextOf(resolve), { topic: 'shop.orders', value: { orderId: 'o-1' } }),
      ).resolves.toEqual({
        route: 'placed',
        outcome: 'failed',
        action: 'retry',
        delay: 1_000,
      });
      await expect(
        shop.inject(contextOf(resolve), { topic: 'shop.orders', value: { orderId: 'o-1' }, attempt: 3 }),
      ).resolves.toEqual({
        route: 'placed',
        outcome: 'failed',
        action: 'dead-letter',
        deadLetter: 'shop.orders.dead',
      });
      expect(producer.sent).toEqual([]);
    });

    it("says a message it can't read stops its partition, with retry", async () => {
      await expect(
        listener({}, [route('placed')]).inject(contextOf(resolverOf().resolve), {
          topic: 'shop.orders',
          value: 'not json',
        }),
      ).resolves.toEqual({
        route: 'placed',
        outcome: 'rejected',
        action: 'stop',
      });
    });

    it('says a message it rejects is skipped, with skip', async () => {
      await expect(
        listener({}, [route('placed', { onFailure: 'skip' })]).inject(contextOf(resolverOf().resolve), {
          topic: 'shop.orders',
          value: 'not json',
        }),
      ).resolves.toEqual({ route: 'placed', outcome: 'rejected', action: 'skip' });
    });

    it('says a message that met a fault the script did not cause runs again', async () => {
      await expect(
        listener({}, [route('placed', { retryDelay: 500 })]).inject(contextOf(resolverOf().resolve, 1), {
          topic: 'shop.orders',
          value: { orderId: 'o-1' },
        }),
      ).resolves.toEqual({ route: 'placed', outcome: 'failed', action: 'retry', delay: 500 });
    });

    it('refuses a message of a topic no route reads', async () => {
      await expect(listener().inject(contextOf(resolverOf().resolve), { topic: 'shop.ordrs' })).rejects.toThrow(
        "KafkaListener 'shop' has no route for the topic 'shop.ordrs'. Its topics: shop.orders",
      );
    });
  });
});

describe('debug points (DBG-011)', () => {
  function debugged(recording: RecordingDebugger, options: Partial<RouteOptions> = {}, params: IResolver = order) {
    const made = new KafkaListener('shop', { brokers: 'kafka:9092', groupId: 'fulfilment' }, logs, events, {
      debug: recording.handle('KafkaListener', 'shop'),
    });
    made.setRoutes([
      new KafkaRoute('placed', 'shop.orders', {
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
    await debugged(recording).inject(contextOf(resolverOf().resolve), {
      topic: 'shop.orders',
      key: 'o-7',
      value: { orderId: 'o-7' },
      partition: 3,
      offset: 12,
    });

    expect(recording.frames).toMatchObject([
      { name: 'Route(placed)', source: at(4), parent: undefined, threadName: 'shop.orders[3]@12' },
    ]);
    const [event, call] = recording.points;
    expect(event).toMatchObject({
      name: 'event',
      source: at(4),
      values: { message: { topic: 'shop.orders', partition: 3, offset: 12, key: 'o-7', value: { orderId: 'o-7' } } },
    });
    expect(call).toMatchObject({ name: 'call', source: at(5), values: { params: { orderId: 'o-7' } } });
    expect(call?.values).toHaveProperty('message');
    expect(call?.note).toBeUndefined();

    // A later attempt says which it is.
    const retried = new RecordingDebugger();
    await debugged(retried).inject(contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve), {
      topic: 'shop.orders',
      value: { orderId: 'o-1' },
      attempt: 3,
    });
    expect(retried.named('call')[0]?.note).toBe('attempt 3');
  });

  it("reports a failure at the route for a message it can't read or a condition that fails, and at the call for its parameters", async () => {
    const recording = new RecordingDebugger();
    const context = contextOf(resolverOf().resolve);
    await debugged(recording).inject(context, { topic: 'shop.orders', value: 'not json' });
    const broken = new Error('No such name');
    await debugged(recording, { condition: { resolve: () => Promise.reject(broken) } }).inject(context, {
      topic: 'shop.orders',
      value: {},
    });
    const unmapped = new Error('Not mapped');
    await debugged(recording, {}, { resolve: () => Promise.reject(unmapped) }).inject(context, {
      topic: 'shop.orders',
      value: {},
    });
    const rejected = new WorkflowParamsError('placed-workflow', []);
    await debugged(recording).inject(contextOf(resolverOf(() => Promise.reject(rejected)).resolve), {
      topic: 'shop.orders',
      value: { orderId: 'o-1' },
    });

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
    expect(rejection).toMatchObject({ source: at(5), error: rejected, values: { params: { orderId: 'o-1' } } });
  });

  it('reports nothing while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    await debugged(recording).inject(contextOf(resolverOf().resolve), {
      topic: 'shop.orders',
      value: { orderId: 'o' },
    });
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
  // What a message carries that its span may capture: a header the operator
  // names, and one that holds credentials.
  const HEADERS = { type: 'OrderPlaced', 'x-request-id': 'r-1', authorization: 'Bearer s3cret' };
  const refusing = () =>
    resolverOf(() => Promise.reject(new WorkflowParamsError('w', [{ path: '/orderId', message: 'must be a string' }])));

  it("captures the key, the value and the headers of a message that its route rejects, under 'failed', and refuses its spans", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'], headers: ['X-Request-Id', 'authorization'] });
    const reply = await listener().inject(contextOf(refusing().resolve), {
      topic: 'shop.orders',
      key: 'o-7',
      value: { orderId: 7 },
      headers: HEADERS,
    });
    expect(reply.outcome).toBe('rejected');

    const [span] = telemetry.named('KafkaListener(shop)');
    expect(span?.refused).toBe(true);
    expect(telemetry.named('Route(placed)')[0]?.refused).toBe(true);
    expect(span?.attributes).toMatchObject({
      'messaging.kafka.message.key': 'o-7',
      'tessere.messaging.message.body': '{"orderId":7}',
      'tessere.messaging.header.x-request-id': ['r-1'],
    });
    // Credentials never, even when the operator names them (OBS-012).
    expect(JSON.stringify(span?.attributes)).not.toMatch(/s3cret|authorization/);
    // The route's span captures nothing of its own.
    expect(telemetry.named('Route(placed)')[0]?.captured).toEqual([]);
  });

  it("captures a key or a value that can't be read, or that is read in Base64, by the size of its bytes", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    await listener().inject(contextOf(resolverOf().resolve), {
      topic: 'shop.orders',
      key: 'o-7',
      value: 'not json',
      headers: { type: 'OrderPlaced' },
    });
    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'messaging.kafka.message.key': 'o-7',
      'tessere.messaging.message.body': '‹binary 8 bytes›',
    });

    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    await listener({}, [route('placed', { format: 'base64', onFailure: 'skip', retryCount: 0 })]).inject(
      contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve),
      { topic: 'shop.orders', bytes: 'AAEC' },
    );
    const [span] = telemetry.spans;
    expect(span?.failure).toBeDefined();
    expect(span?.refused).toBe(false);
    expect(span?.attributes['tessere.messaging.message.body']).toBe('‹binary 3 bytes›');
    expect(span?.attributes).not.toHaveProperty(['messaging.kafka.message.key']);
  });

  it("captures nothing of a message that is handled under 'failed', and builds nothing for it", async () => {
    telemetry = new RecordingTelemetry(true, { capture: 'all' });
    await listener().inject(contextOf(resolverOf().resolve), {
      topic: 'shop.orders',
      key: 'o-7',
      value: { orderId: 'o-7' },
      headers: HEADERS,
    });

    expect(telemetry.spans[0]?.refused).toBe(false);
    // The message's request, and what its route's condition read.
    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
  });

  it("captures a message that is handled, under 'always'", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'], when: 'always', headers: ['type'] });
    await listener().inject(contextOf(resolverOf().resolve), {
      topic: 'shop.orders',
      value: { orderId: 'o-7' },
      headers: HEADERS,
    });
    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.messaging.message.body': '{"orderId":"o-7"}',
      'tessere.messaging.header.type': ['OrderPlaced'],
    });
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['messaging.kafka.message.key']);
  });

  it("captures a message that no route takes only under 'always', and never refuses it", async () => {
    for (const when of ['failed', 'always'] as const) {
      telemetry = new RecordingTelemetry(true, { capture: ['requests'], when });
      const reply = await listener().inject(contextOf(resolverOf().resolve), {
        topic: 'shop.orders',
        value: { orderId: 'o-7' },
        headers: { type: 'OrderShipped' },
      });
      expect(reply.outcome).toBe('skipped');

      const [span] = telemetry.named('KafkaListener(shop)');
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
        topic: 'shop.orders',
        value: { orderId: 7 },
        headers: HEADERS,
      });
      expect(recording.captureCalls).toBe(0);
    }
  });

  describe('conditions', () => {
    // A condition of the message's type that reads what `reads` says.
    const reading = (reads: string[], readsComplete = true): IResolver => ({
      ...ofType('OrderPlaced'),
      reads,
      readsComplete,
    });
    const tried = async (condition: IResolver, value: unknown = { orderId: 7 }) => {
      await listener({}, [route('placed', { condition })]).inject(contextOf(resolverOf().resolve), {
        topic: 'shop.orders',
        value,
        headers: HEADERS,
      });
      return telemetry.named('Route(placed)')[0]?.attributes['tessere.condition.reads'];
    };

    it("captures what a route's condition read on its span, a header of OBS-012 and vars as REDACTED, under 'always'", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const reads = await tried(
        reading(['message.headers.type', 'message.headers.authorization', 'message.value.orderId', 'vars.token']),
      );
      expect(JSON.parse(String(reads))).toEqual({
        'message.headers.type': 'OrderPlaced',
        'message.headers.authorization': 'REDACTED',
        'message.value.orderId': 7,
        'vars.token': 'REDACTED',
      });
      expect(String(reads)).not.toContain('s3cret');
    });

    it('records REDACTED, whole, for a condition whose reads are incomplete', async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      expect(await tried(reading(['message.value.orderId'], false))).toBe('REDACTED');
    });

    it("captures what the condition of a route that rejects its message read, under 'failed', and nothing of one that takes it", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      expect(await tried(reading(['message.value.orderId']))).toBeUndefined();
      expect(telemetry.captureCalls).toBe(1);
      expect(telemetry.capturesBuilt).toBe(0);

      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await listener({}, [route('placed', { condition: reading(['message.value.orderId']) })]).inject(
        contextOf(refusing().resolve),
        { topic: 'shop.orders', value: { orderId: 7 }, headers: HEADERS },
      );
      expect(telemetry.named('Route(placed)')[0]?.attributes['tessere.condition.reads']).toBe(
        '{"message.value.orderId":7}',
      );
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

  it("puts the values of the listener's map on its span, from the message and the session, and of a route's on the route's span", async () => {
    const session: IResolver = { resolve: () => Promise.resolve({ correlationId: 'c-1' }) };
    const shop = listener(
      {},
      [
        route('placed', {
          condition: ofType('OrderPlaced'),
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
        type: tracing(
          ({ message }) => (message as { headers: Record<string, string> }).headers.type,
          ['message.headers.type'],
        ),
        correlationId: tracing(
          ({ session: values }) => (values as { correlationId: string }).correlationId,
          ['session.correlationId'],
        ),
        keys: tracing((context) => Object.keys(context).sort().join(','), ['config', 'session']),
      },
    );
    const context = contextOf(resolverOf(() => Promise.resolve({ status: 'fulfilled' })).resolve);
    await shop.inject(context, { topic: 'shop.orders', value: { orderId: 'o-7' }, headers: { type: 'OrderPlaced' } });
    await shop.inject(context, { topic: 'shop.orders', value: { orderId: 'o-8' }, headers: { type: 'OrderShipped' } });

    const [taken, skipped] = telemetry.named('KafkaListener(shop)');
    expect(taken?.attributes).toMatchObject({
      'tessere.traced.type': 'OrderPlaced',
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
    expect(skipped?.attributes['tessere.traced.type']).toBe('OrderShipped');
    expect(Object.keys(telemetry.named('Route(placed)')[1]?.attributes ?? {})).not.toContain('tessere.traced.order');
    expect(events.names()).not.toContain('traced.failed');
  });

  it('records a header that holds credentials, or all of them, that a value of a map reads as REDACTED', async () => {
    const header = (name: string) =>
      tracing(
        ({ message }) => (message as { headers: Record<string, string> }).headers[name],
        [`message.headers.${name}`],
      );
    await listener({}, [route('placed')], undefined, {
      auth: header('Authorization'),
      all: tracing(({ message }) => (message as { headers: unknown }).headers, ['message.headers']),
      client: header('x-client'),
    }).inject(contextOf(resolverOf().resolve), {
      topic: 'shop.orders',
      value: { orderId: 'o-7' },
      headers: { Authorization: 'Bearer s3cret', 'x-client': 'shop' },
    });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.traced.auth': 'REDACTED',
      'tessere.traced.all': 'REDACTED',
      'tessere.traced.client': 'shop',
    });
  });

  it("records as ‹sensitive› what a route's map reads of the result that the Result of what it calls marks sensitive (OBS-013)", async () => {
    const result = {
      type: 'object' as const,
      properties: [
        { name: 'status', schema: { type: 'string' as const } },
        { name: 'card', schema: { type: 'string' as const, sensitive: true } },
      ],
    };
    const target = (id: string): IWorkflow => ({
      getId: () => id,
      getDescription: () => undefined,
      getSignature: () => ({ id, result }),
      run: () => Promise.resolve({}),
    });
    const read = (path: string) =>
      tracing(
        ({ workflow, agent }) => ((workflow ?? agent) as Record<string, string>)[path.split('.')[1] ?? ''],
        [path],
      );
    const shop = listener({}, [
      route('placed', {
        workflow: new WorkflowCall('pay', order, undefined, target('pay')),
        traced: { card: read('workflow.card'), status: read('workflow.status') },
      }),
      route(
        'asked',
        {
          workflow: undefined,
          agent: new AgentCall('clerk', undefined, undefined, target('clerk')),
          traced: { card: read('agent.card') },
        },
        'shop.questions',
      ),
    ]);
    const context = contextOf(resolverOf(() => Promise.resolve({ status: 'paid', card: '4111' })).resolve);
    for (const topic of ['shop.orders', 'shop.questions']) {
      await shop.inject(context, { topic, value: { orderId: 'o-7' } });
    }

    const [placed] = telemetry.named('Route(placed)');
    expect(placed?.attributes).toMatchObject({ 'tessere.traced.card': '‹sensitive›', 'tessere.traced.status': 'paid' });
    expect(telemetry.named('Route(asked)')[0]?.attributes['tessere.traced.card']).toBe('‹sensitive›');
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name', async () => {
    const failing = tracing(() => {
      throw new Error('no such header');
    });
    const shop = listener({}, [route('placed', { traced: { order: failing } })], undefined, { client: failing });
    for (let count = 0; count < 2; count += 1) {
      const reply = await shop.inject(contextOf(resolverOf().resolve), {
        topic: 'shop.orders',
        value: { orderId: 'o' },
      });
      expect(reply.outcome).toBe('completed');
    }

    // Its data is built only if the event is written.
    expect(events.data('traced.failed').map((data) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Route(placed)', name: 'order', error: { message: 'no such header' } },
      { block: 'KafkaListener(shop)', name: 'client', error: { message: 'no such header' } },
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
      { topic: 'shop.orders', value: { orderId: 'o' } },
    );
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});
