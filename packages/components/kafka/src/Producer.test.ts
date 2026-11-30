import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { ILogger } from '@tessere/core';
import { loadClient } from './Client';
import { KafkaError } from './Errors';
import { KafkaProducer } from './Producer';
import type { KafkaProducerOptions } from './Producer';
import { kafkaConnection } from './Settings';

// The producer with the real client, against a Kafka that runs in the test:
// librdkafka's mock cluster, whose brokers listen on local ports of this
// process (NFR-017). A topic is made, with four partitions, when a record is
// first sent to it by a client that may make topics, as `seed` is; the
// producer may not.

type Mock = {
  brokers: string;
  seed(topic: string): Promise<void>;
  read(topic: string, count: number): Promise<ReadRecord[]>;
  close(): Promise<void>;
};

type ReadRecord = {
  partition: number;
  offset: number;
  key: string | null;
  value: string | null;
  headers: Record<string, unknown>;
};

const quiet = {
  info: () => undefined,
  debug: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  namespace: () => quiet,
  setLogLevel: () => undefined,
};

async function mockCluster(): Promise<Mock> {
  const { KafkaJS } = loadClient();
  let brokers = '';
  const finder = {
    ...quiet,
    // The client tells where its mock brokers are when it starts them.
    warn: (message: string) => {
      brokers = /replaced with (\S+)/.exec(message)?.[1] ?? brokers;
    },
    namespace: () => finder,
  };
  const seeder = new KafkaJS.Kafka({ kafkaJS: { brokers: ['localhost:1'], logger: finder } }).producer({
    'test.mock.num.brokers': 1,
  } as never);
  await seeder.connect();
  const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers: [brokers], logger: quiet } });
  let groups = 0;
  return {
    brokers,
    seed: async (topic) => {
      await seeder.send({ topic, messages: [{ key: 'seed', value: 'seed' }] });
    },
    // Reads the first records of a topic, other than the seed's.
    read: async (topic, count) => {
      groups += 1;
      const consumer = kafka.consumer({ kafkaJS: { groupId: `read-${String(groups)}`, fromBeginning: true } });
      await consumer.connect();
      await consumer.subscribe({ topics: [topic] });
      const records: ReadRecord[] = [];
      await new Promise<void>((resolve) => {
        void consumer.run({
          eachMessage: async ({ partition, message }) => {
            if (message.key?.toString() !== 'seed') {
              records.push({
                partition,
                offset: Number(message.offset),
                key: message.key?.toString() ?? null,
                value: message.value?.toString() ?? null,
                headers: Object.fromEntries(
                  Object.entries(message.headers ?? {}).map(([name, value]) => [
                    name,
                    Array.isArray(value) ? value.map(String) : String(value),
                  ]),
                ),
              });
            }
            if (records.length >= count) {
              resolve();
            }
            return Promise.resolve();
          },
        });
      });
      await consumer.disconnect();
      return records;
    },
    close: async () => {
      await seeder.disconnect();
    },
  };
}

// Kafka's murmur2, as its Java client hashes a key to choose a partition.
function murmur2(data: Uint8Array): number {
  const m = 0x5bd1e995;
  let h = 0x9747b28c ^ data.length;
  const whole = data.length - (data.length % 4);
  for (let i = 0; i < whole; i += 4) {
    let k = (data[i] ?? 0) | ((data[i + 1] ?? 0) << 8) | ((data[i + 2] ?? 0) << 16) | ((data[i + 3] ?? 0) << 24);
    k = Math.imul(k, m);
    k ^= k >>> 24;
    k = Math.imul(k, m);
    h = Math.imul(h, m) ^ k;
  }
  const rest = data.length % 4;
  if (rest === 3) {
    h ^= (data[whole + 2] ?? 0) << 16;
  }
  if (rest >= 2) {
    h ^= (data[whole + 1] ?? 0) << 8;
  }
  if (rest >= 1) {
    h ^= data[whole] ?? 0;
    h = Math.imul(h, m);
  }
  h ^= h >>> 13;
  h = Math.imul(h, m);
  h ^= h >>> 15;
  return h;
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function logger(): ILogger & { records: [string, string, unknown][] } {
  const records: [string, string, unknown][] = [];
  const log = (level: string) => (message: string, event?: unknown) => {
    records.push([level, message, event]);
  };
  return {
    records,
    trace: log('trace'),
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    fatal: log('fatal'),
  };
}

let mock: Mock;
const producers: KafkaProducer[] = [];

function producer(options: Partial<KafkaProducerOptions> = {}): KafkaProducer {
  const made = new KafkaProducer({
    connection: kafkaConnection({ brokers: mock.brokers }, "KafkaConnector 'events'"),
    clientId: 'events',
    timeout: 5_000,
    logger: logger(),
    what: "KafkaConnector 'events'",
    logFields: { connector: 'events' },
    ...options,
  });
  producers.push(made);
  return made;
}

beforeAll(async () => {
  mock = await mockCluster();
  await Promise.all(['orders', 'keys', 'shipments', 'parts', 'records'].map((topic) => mock.seed(topic)));
}, 60_000);

afterAll(async () => {
  await Promise.all(producers.map((made) => made.close()));
  await mock.close();
}, 60_000);

describe('KafkaProducer', () => {
  it('sends a record, with its key, value and headers, and gives where Kafka wrote it', async () => {
    const events = producer();
    const [position] = await events.send('orders', [
      {
        key: encode('o-1'),
        value: encode('{"orderId":"o-1"}'),
        headers: [
          ['type', 'OrderPlaced'],
          ['tag', 'a'],
          ['tag', 'b'],
        ],
      },
    ]);
    expect(position).toEqual({ partition: expect.any(Number) as unknown, offset: expect.any(Number) as unknown });
    const [record] = await mock.read('orders', 1);
    expect(record).toEqual({
      partition: position?.partition,
      offset: position?.offset,
      key: 'o-1',
      value: '{"orderId":"o-1"}',
      headers: { type: 'OrderPlaced', tag: ['a', 'b'] },
    });
  }, 60_000);

  it("puts a key's records in the partition Kafka's Java client would put them in, in order", async () => {
    const events = producer();
    const keys = ['o-1', 'o-2', 'o-3', 'customer-42', 'x', 'a much longer key than the others', 'o-1'];
    const positions = await events.send(
      'keys',
      keys.map((key) => ({ key: encode(key), value: encode('{}'), headers: [] })),
    );
    keys.forEach((key, index) => {
      expect(positions[index]?.partition).toBe((murmur2(encode(key)) & 0x7fffffff) % 4);
    });
    // The two records of o-1, in one partition, in the order they were sent.
    expect((positions[6]?.offset ?? 0) > (positions[0]?.offset ?? 0)).toBe(true);
  }, 30_000);

  it('sends several records at once, each with its own position, and those of a partition in order', async () => {
    const events = producer();
    const positions = await events.send(
      'shipments',
      [0, 1, 2, 3, 4].map((n) => ({ key: encode('one-key'), value: encode(String(n)), headers: [] })),
    );
    const partition = positions[0]?.partition;
    expect(positions.map((position) => position.partition)).toEqual([
      partition,
      partition,
      partition,
      partition,
      partition,
    ]);
    const offsets = positions.map((position) => position.offset);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(new Set(offsets).size).toBe(5);
  }, 30_000);

  it('sends a record to the partition it names, and one without a key or a value', async () => {
    const events = producer();
    const [named, bare] = await events.send('parts', [
      { key: encode('o-1'), value: encode('x'), headers: [], partition: 3 },
      { key: null, value: null, headers: [] },
    ]);
    expect(named?.partition).toBe(3);
    expect(bare?.offset).toEqual(expect.any(Number));
  }, 30_000);

  it("fails at once for a topic that doesn't exist, rather than when the timeout ends", async () => {
    const events = producer({ timeout: 20_000 });
    const start = Date.now();
    await expect(events.send('ordrs', [{ key: null, value: encode('x'), headers: [] }])).rejects.toEqual(
      new KafkaError(
        "KafkaConnector 'events' could not send to the topic 'ordrs': it doesn't exist",
        'KAFKA_UNKNOWN_TOPIC',
      ),
    );
    expect(Date.now() - start).toBeLessThan(10_000);
  }, 30_000);

  it('knows which topics exist', async () => {
    const events = producer();
    await expect(events.hasTopic('records')).resolves.toBe(true);
    await expect(events.hasTopic('records')).resolves.toBe(true);
    await expect(events.hasTopic('missing')).resolves.toBe(false);
  }, 30_000);

  it('refuses a record larger than Kafka takes, and says how many of the others were written', async () => {
    const events = producer();
    const huge = new Uint8Array(2 * 1024 * 1024);
    const failure = events.send('records', [
      { key: null, value: encode('small'), headers: [] },
      { key: null, value: huge, headers: [] },
    ]);
    await expect(failure).rejects.toMatchObject({ code: 'KAFKA_TOO_LARGE', kafkaError: 'MSG_SIZE_TOO_LARGE' });
    await expect(failure).rejects.toThrow(/\. 1 of the 2 records were written$/);
  }, 30_000);

  it("fails to connect to brokers that can't be reached", async () => {
    const events = new KafkaProducer({
      connection: kafkaConnection({ brokers: '127.0.0.1:1' }, "KafkaConnector 'events'"),
      clientId: 'events',
      timeout: 1_500,
      logger: logger(),
      what: "KafkaConnector 'events'",
      logFields: { connector: 'events' },
    });
    producers.push(events);
    await expect(events.connect()).rejects.toMatchObject({
      code: expect.stringMatching(/^KAFKA_(CONNECTION|TIMEOUT)$/) as unknown,
      message: expect.stringMatching(/^KafkaConnector 'events' could not connect to Kafka: /) as unknown,
    });
  }, 30_000);

  it('sends nothing after it is closed, and closes when it never connected', async () => {
    const events = producer();
    await events.connect();
    await events.close();
    await expect(events.send('records', [{ key: null, value: null, headers: [] }])).rejects.toMatchObject({
      code: 'KAFKA_CONNECTION',
    });
    await producer().close();
  }, 30_000);
});
