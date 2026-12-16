import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The Kafka listener and connector end to end (NFR-019), on a Kafka that runs
// in the test: librdkafka's mock cluster, whose brokers listen on local ports
// of this process. A script of the test's own posts an order over HTTP, which
// its connector sends to a topic. Its listener reads the order back and runs
// a workflow, which sends a receipt to another topic, and rejects an order it
// can't take, which goes to the dead-letter topic. The test reads both
// topics, as another service would.

const require = createRequire(import.meta.url);
const { KafkaJS } = require('@confluentinc/kafka-javascript') as typeof import('@confluentinc/kafka-javascript');

const quiet = {
  info: () => undefined,
  debug: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  namespace: () => quiet,
  setLogLevel: () => undefined,
};

const SCRIPT = `Service
  name = "Orders on Kafka"

  Config
    port = %env(PORT)%
    brokers = %env(KAFKA_BROKERS)%

  KafkaConnector(events)
    Config
      brokers = {{ config.brokers }}

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(place)
        method = "POST"
        path = "/orders"

        Handlers
          Handler
            Workflow(@place)
              params
                orderId = {{ request.body?.orderId }}
                total = {{ request.body?.total }}

            Responders
              Responder
                statusCode = 202
                body = {{ workflow }}

  KafkaListener(fulfilment)
    Config
      brokers = {{ config.brokers }}
      groupId = "qa-fulfilment"
      startFrom = "earliest"
      sessionTimeout = 6000

    Routes
      Route(placed)
        topic = "qa.orders"
        condition = {{ message.headers.type === "OrderPlaced" }}
        onFailure = "dead-letter"
        retryCount = 0
        deadLetter = "qa.dead"

        Workflow(@receipt)
          params
            orderId = {{ message.value.orderId }}
            total = {{ message.value.total }}

  Workflow(place)
    Params
      orderId: string
      total: number

    Result
      partition: integer
      offset: integer

      resolver = {{ ({ partition: state.sent.partition, offset: state.sent.offset }) }}

    Steps
      ConnectorStep(sent)
        connector = @events
        options
          topic = "qa.orders"
          key = {{ params.orderId }}
          value
            orderId = {{ params.orderId }}
            total = {{ params.total }}
          headers
            type = "OrderPlaced"

  Workflow(receipt)
    Params
      orderId: string
      total: number
        minimum = 0

    Result
      offset: integer

      resolver = {{ ({ offset: state.receipt.offset }) }}

    Steps
      ConnectorStep(receipt)
        connector = @events
        options
          topic = "qa.receipts"
          key = {{ params.orderId }}
          value
            orderId = {{ params.orderId }}
            total = {{ params.total }}
`;

type Read = { topic: string; key: string | null; value: string | null; headers: Record<string, string> };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

let dir: string;
let brokers = '';
let seeder: { disconnect(): Promise<void> } | undefined;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tessere-kafka-'));
  const finder = {
    ...quiet,
    // The client tells where its mock brokers are when it starts them.
    warn: (message: string) => {
      brokers = /replaced with (\S+)/.exec(message)?.[1] ?? brokers;
    },
    namespace: () => finder,
  };
  const producer = new KafkaJS.Kafka({ kafkaJS: { brokers: ['localhost:1'], logger: finder } }).producer({
    'test.mock.num.brokers': 1,
  } as never);
  await producer.connect();
  seeder = producer;
  // A record of each topic makes it, as the service's components never do.
  // The listener takes no record of this type.
  for (const topic of ['qa.orders', 'qa.receipts', 'qa.dead']) {
    await producer.send({ topic, messages: [{ key: 'seed', value: '{}', headers: { type: 'Seed' } }] });
  }
}, 60_000);

afterAll(async () => {
  await seeder?.disconnect();
  await rm(dir, { recursive: true, force: true });
}, 60_000);

describe('a Kafka listener and connector', () => {
  it('turn an order posted over HTTP into a receipt on another topic, and park an order they can not take', async () => {
    await mkdir(dir, { recursive: true });
    const file = join(dir, 'index.tess');
    await writeFile(file, SCRIPT);
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', PORT: String(port), KAFKA_BROKERS: brokers },
      });
      try {
        expect((await runtime.start(file)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });
    const reader = new KafkaJS.Kafka({ kafkaJS: { brokers: [brokers], logger: quiet } }).consumer({
      kafkaJS: { groupId: 'qa-reader', fromBeginning: true, sessionTimeout: 6_000 },
    });
    const read: Read[] = [];
    try {
      const post = async (body: unknown) => {
        const response = await fetch(`http://127.0.0.1:${String(port)}/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json()) as Record<string, unknown> };
      };
      expect(await post({ orderId: 'o-1', total: 34 })).toEqual({
        status: 202,
        body: { partition: expect.any(Number) as unknown, offset: expect.any(Number) as unknown },
      });
      expect((await post({ orderId: 'o-2', total: -1 })).status).toBe(202);

      await reader.connect();
      await reader.subscribe({ topics: ['qa.receipts', 'qa.dead'] });
      await reader.run({
        eachMessage: ({ topic, message }) => {
          if (message.key?.toString() !== 'seed') {
            read.push({
              topic,
              key: message.key?.toString() ?? null,
              value: message.value?.toString() ?? null,
              headers: Object.fromEntries(
                Object.entries(message.headers ?? {}).map(([name, value]) => [name, String(value)]),
              ),
            });
          }
          return Promise.resolve();
        },
      });
      const deadline = Date.now() + 30_000;
      while (read.length < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await reader.disconnect();
      await runtime.close();
    }

    const receipt = read.find(({ topic }) => topic === 'qa.receipts');
    expect(receipt).toMatchObject({ key: 'o-1', value: '{"orderId":"o-1","total":34}' });
    const parked = read.find(({ topic }) => topic === 'qa.dead');
    expect(parked).toMatchObject({
      key: 'o-2',
      value: '{"orderId":"o-2","total":-1}',
      headers: {
        type: 'OrderPlaced',
        'tessere.original.topic': 'qa.orders',
        'tessere.consumer.group': 'qa-fulfilment',
        'tessere.route': 'placed',
        'tessere.reason': 'parameters',
        'tessere.attempts': '0',
      },
    });
  }, 90_000);
});

// A route's failure handling that it refuses when it is built, which
// validate reports too, from the rules of its manifest (DSL-138).
const ROUTE = `Service
  name = "Orders on Kafka"

  KafkaListener(fulfilment)
    Config
      brokers = "localhost:9092"
      groupId = "qa-fulfilment"

    Routes
      Route(placed)
        topic = "qa.orders"
        onFailure = "dead-letter"
        retryCount = 2
        deadLetter = "qa.dead"

        Workflow(@receipt)

  Workflow(receipt)
    Result
      done: boolean

      resolver = {{ ({ done: true }) }}
`;

describe('a Kafka route', () => {
  it.each([
    [
      'retryCount with retry, its default',
      ROUTE.replace('        onFailure = "dead-letter"\n', '').replace('        deadLetter = "qa.dead"\n', ''),
      [
        'DSL_EXCLUSIVE',
        `Route takes 'retryCount' only when 'onFailure' is "skip" or "dead-letter", not "retry", its default`,
      ],
    ],
    [
      'retryCount with an explicit retry',
      ROUTE.replace('onFailure = "dead-letter"', 'onFailure = "retry"').replace('        deadLetter = "qa.dead"\n', ''),
      ['DSL_EXCLUSIVE', `Route takes 'retryCount' only when 'onFailure' is "skip" or "dead-letter", not "retry"`],
    ],
    [
      'deadLetter with retry',
      ROUTE.replace('onFailure = "dead-letter"', 'onFailure = "retry"').replace('        retryCount = 2\n', ''),
      ['DSL_EXCLUSIVE', `Route takes 'deadLetter' only when 'onFailure' is "dead-letter", not "retry"`],
    ],
    [
      'deadLetter without dead-letter',
      ROUTE.replace('onFailure = "dead-letter"', 'onFailure = "skip"'),
      ['DSL_EXCLUSIVE', `Route takes 'deadLetter' only when 'onFailure' is "dead-letter", not "skip"`],
    ],
    [
      'dead-letter without deadLetter',
      ROUTE.replace('        deadLetter = "qa.dead"\n', ''),
      ['DSL_MISSING_REQUIRED', `Route needs 'deadLetter' when 'onFailure' is "dead-letter"`],
    ],
  ])('fails validation with %s, which it refuses when it is built', async (_, script, expected) => {
    const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal' } });
    try {
      await mkdir(dir, { recursive: true });
      const file = join(dir, 'route.tess');
      await writeFile(file, ROUTE);
      expect((await runtime.validate(file)).diagnostics).toEqual([]);
      await writeFile(file, script);
      const { diagnostics } = await runtime.validate(file);
      expect(diagnostics.map(({ code, message }) => [code, message])).toEqual([expected]);
    } finally {
      await runtime.close();
    }
  });
});
