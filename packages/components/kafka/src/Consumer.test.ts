import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { ILogger } from '@tessere/core';
import { loadClient } from './Client';
import { KafkaConsumer } from './Consumer';
import type { ConsumedMessage, ConsumerHandlers, KafkaConsumerOptions, TopicPartition } from './Consumer';
import { kafkaConnection } from './Settings';

// The consumer with the real client, against a Kafka that runs in the test:
// librdkafka's mock cluster, whose brokers listen on local ports of this
// process (NFR-017). Its topics have four partitions, made as a record is
// first sent to them. A group gives a member its partitions after about
// three seconds, so each test that joins one takes some seconds. Each uses a
// group and a topic of its own, so that the tests can run at once.

type Mock = {
  brokers: string;
  send(
    topic: string,
    messages: {
      key?: string;
      value: string | null;
      partition?: number;
      headers?: Record<string, string | string[]>;
    }[],
  ): Promise<void>;
  close(): Promise<void>;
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
  const producer = new KafkaJS.Kafka({ kafkaJS: { brokers: ['localhost:1'], logger: finder } }).producer({
    'test.mock.num.brokers': 1,
  } as never);
  await producer.connect();
  return {
    brokers,
    send: async (topic, messages) => {
      await producer.send({ topic, messages });
    },
    close: async () => {
      await producer.disconnect();
    },
  };
}

const logger: ILogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

// What a consumer told the test.
type Seen = {
  messages: ConsumedMessage[];
  assigned: TopicPartition[][];
  revoked: { partitions: TopicPartition[]; lost: boolean }[];
};

function handlers(seen: Seen, onMessage?: (message: ConsumedMessage) => void): ConsumerHandlers {
  return {
    message: (message) => {
      seen.messages.push(message);
      onMessage?.(message);
    },
    assigned: (partitions) => {
      seen.assigned.push([...partitions]);
    },
    revoked: async (partitions, lost) => {
      seen.revoked.push({ partitions: [...partitions], lost });
      await new Promise((resolve) => setTimeout(resolve, 100));
    },
  };
}

function seen(): Seen {
  return { messages: [], assigned: [], revoked: [] };
}

async function until(condition: () => boolean, timeout = 20_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) {
      throw new Error('The condition never held');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

let mock: Mock;
const consumers: KafkaConsumer[] = [];

function consumer(options: Partial<KafkaConsumerOptions> = {}): KafkaConsumer {
  const made = new KafkaConsumer({
    connection: kafkaConnection({ brokers: mock.brokers }, "KafkaListener 'orders'"),
    clientId: 'orders',
    groupId: 'orders',
    startFrom: 'earliest',
    // The least the brokers allow, so that a member that left is replaced soon.
    sessionTimeout: 6_000,
    joinTimeout: 20_000,
    logger,
    what: "KafkaListener 'orders'",
    logFields: { listener: 'orders' },
    ...options,
  });
  consumers.push(made);
  return made;
}

beforeAll(async () => {
  mock = await mockCluster();
}, 60_000);

afterAll(async () => {
  await Promise.all(consumers.map((made) => made.stop()));
  await mock.close();
}, 60_000);

describe('KafkaConsumer', () => {
  it.concurrent(
    "joins its group, and gives each message with its key, value, headers and timestamp, in its partition's order",
    async () => {
      const before = Date.now();
      await mock.send('reads', [
        { key: 'o-1', value: '{"n":1}', partition: 1, headers: { type: 'OrderPlaced', tag: ['a', 'b'] } },
        { key: 'o-1', value: '{"n":2}', partition: 1 },
        { value: null, partition: 2 },
      ]);
      const told = seen();
      await consumer({ groupId: 'reads' }).start(['reads'], handlers(told));
      expect(told.assigned[0]?.map(({ partition }) => partition).sort()).toEqual([0, 1, 2, 3]);
      await until(() => told.messages.length === 3);
      const ofOne = told.messages.filter(({ partition }) => partition === 1);
      expect(ofOne.map(({ offset }) => offset)).toEqual([0, 1]);
      const [first] = ofOne;
      expect(first).toEqual({
        topic: 'reads',
        partition: 1,
        offset: 0,
        key: new Uint8Array(Buffer.from('o-1')),
        value: new Uint8Array(Buffer.from('{"n":1}')),
        headers: { type: 'OrderPlaced', tag: ['a', 'b'] },
        timestamp: expect.any(Number) as unknown,
      });
      expect(first?.timestamp).toBeGreaterThanOrEqual(before - 1_000);
      const tombstone = told.messages.find(({ partition }) => partition === 2);
      expect(tombstone).toMatchObject({ key: null, value: null, headers: {} });
    },
    60_000,
  );

  it.concurrent(
    'starts after what its group committed, when a member leaves and another takes its partitions',
    async () => {
      await mock.send('commits', [
        { key: 'k', value: 'one', partition: 0 },
        { key: 'k', value: 'two', partition: 0 },
      ]);
      const first = seen();
      const member = consumer({ groupId: 'commits' });
      await member.start(['commits'], handlers(first));
      await until(() => first.messages.length === 2);
      // The offset of the next message to read: after the first.
      await member.commit([{ topic: 'commits', partition: 0, offset: 1 }]);
      await member.stop();
      expect(first.revoked).toEqual([
        { partitions: expect.arrayContaining([{ topic: 'commits', partition: 0 }]) as unknown, lost: false },
      ]);

      const second = seen();
      await consumer({ groupId: 'commits' }).start(['commits'], handlers(second));
      await until(() => second.messages.length === 1);
      expect(second.messages.map(({ value }) => Buffer.from(value ?? new Uint8Array()).toString())).toEqual(['two']);
    },
    90_000,
  );

  it.concurrent(
    'reads a partition it paused again from the message after the last one it gave, so that none is lost or given twice',
    async () => {
      await mock.send(
        'pauses',
        [0, 1, 2, 3, 4, 5].map((n) => ({ key: 'k', value: String(n), partition: 3 })),
      );
      const told = seen();
      const member = consumer({ groupId: 'pauses' });
      let paused = false;
      await member.start(
        ['pauses'],
        handlers(told, (message) => {
          if (!paused && message.offset === 1) {
            paused = true;
            member.pause([{ topic: 'pauses', partition: 3 }]);
            setTimeout(() => {
              member.resume([{ topic: 'pauses', partition: 3 }]);
            }, 1_000);
          }
        }),
      );
      await until(() => told.messages.length >= 6);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(told.messages.map(({ offset }) => offset)).toEqual([0, 1, 2, 3, 4, 5]);
    },
    60_000,
  );

  it.concurrent(
    'starts with the messages that come next, for a group without offsets, by default',
    async () => {
      await mock.send('latest', [{ key: 'k', value: 'before', partition: 0 }]);
      const told = seen();
      await consumer({ groupId: 'latest', startFrom: undefined }).start(['latest'], handlers(told));
      // Where "latest" is, the consumer learns when it first fetches, a moment
      // after it got its partitions: a message sent before then is before it.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await mock.send('latest', [{ key: 'k', value: 'after', partition: 0 }]);
      await until(() => told.messages.length === 1);
      expect(Buffer.from(told.messages[0]?.value ?? new Uint8Array()).toString()).toBe('after');
    },
    60_000,
  );

  it.concurrent('commits nothing, and stops, when it was never started', async () => {
    const member = consumer({ groupId: 'idle' });
    await member.commit([{ topic: 'reads', partition: 0, offset: 1 }]);
    await member.stop();
  });

  it.concurrent(
    'fails to start when no broker can be reached',
    async () => {
      const member = new KafkaConsumer({
        connection: kafkaConnection({ brokers: '127.0.0.1:1' }, "KafkaListener 'orders'"),
        clientId: 'orders',
        groupId: 'nowhere',
        logger,
        what: "KafkaListener 'orders'",
        logFields: { listener: 'orders' },
        connectRetries: 0,
        properties: { 'socket.connection.setup.timeout.ms': 1_000 },
      });
      consumers.push(member);
      await expect(member.start(['reads'], handlers(seen()))).rejects.toMatchObject({
        code: expect.stringMatching(/^KAFKA_(CONNECTION|TIMEOUT)$/) as unknown,
        message: expect.stringMatching(/^KafkaListener 'orders' could not connect to Kafka: /) as unknown,
      });
    },
    60_000,
  );
});
