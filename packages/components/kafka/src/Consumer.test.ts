import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type * as Confluent from '@confluentinc/kafka-javascript';
import type { ILogger, LogInput } from '@tessere/core';
import { loadClient } from './Client';
import { KafkaConsumer } from './Consumer';
import type {
  AssignedPartition,
  ConsumedMessage,
  ConsumerHandlers,
  KafkaConsumerOptions,
  TopicPartition,
} from './Consumer';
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

// A system log that keeps its warnings and errors, without the client's own.
function keeping(): { logger: ILogger; entries: { level: string; message: string; details: unknown }[] } {
  const entries: { level: string; message: string; details: unknown }[] = [];
  const keep = (level: string) => (message: string, details?: LogInput) => {
    if (!message.startsWith('The Kafka client')) {
      entries.push({ level, message, details });
    }
  };
  return { logger: { ...logger, warn: keep('warn'), error: keep('error') }, entries };
}

// What goes wrong between a group's client and Kafka, by the group's id: the
// mock cluster can't be told to fail. It changes the client the consumer makes.
const faults = new Map<string, (client: Confluent.KafkaJS.Consumer) => void>();
type Make = {
  consumer: (this: unknown, config: Confluent.KafkaJS.ConsumerConstructorConfig) => Confluent.KafkaJS.Consumer;
};

// The requests for a group's offsets, by the group's id: how many of the first
// fail, or never end, and the clients that asked.
type Deafness = {
  readonly times: number;
  readonly how: 'fails' | 'never ends';
  asked: number;
  readonly clients: Set<Confluent.KafkaConsumer>;
};
const deafness = new Map<string, Deafness>();
// Ends each of the requests that never end, once the tests have.
const endless: (() => void)[] = [];
type Committed = {
  committed: (
    this: Confluent.KafkaConsumer & { globalConfig: Confluent.ConsumerGlobalConfig },
    partitions: Confluent.TopicPartition[],
    timeout: number,
    done: (error: unknown, offsets?: unknown) => void,
  ) => unknown;
};

function injectFaults(): void {
  const { KafkaConsumer: Client, KafkaJS } = loadClient();
  const prototype: Make = KafkaJS.Kafka.prototype;
  const { consumer: make } = prototype;
  prototype.consumer = function (config) {
    const rebalance = config.rebalance_cb as (...args: unknown[]) => Promise<unknown>;
    const client = make.call(this, {
      ...config,
      // A consumer whose callback never ends can't stop. So that this fails a
      // test rather than hold up the run, the client goes on without it.
      rebalance_cb: (...args: unknown[]) =>
        Promise.race([rebalance(...args), new Promise((resolve) => setTimeout(resolve, 20_000).unref())]),
    });
    faults.get(config.kafkaJS?.groupId ?? '')?.(client);
    return client;
  };
  const asking = Client.prototype as unknown as Committed;
  const { committed } = asking;
  asking.committed = function (partitions, timeout, done) {
    const state = deafness.get(this.globalConfig['group.id'] ?? '');
    state?.clients.add(this);
    if (state === undefined || (state.asked += 1) > state.times) {
      return committed.call(this, partitions, timeout, done);
    }
    const fail = () => {
      done(new Error('Local: Timed out'));
    };
    if (state.how === 'fails') {
      fail();
    } else {
      endless.push(fail);
    }
    return this;
  };
}

// Makes the first times that a group's offsets are asked for fail, or never end.
function deaf(groupId: string, times: number, how: Deafness['how'] = 'fails'): Deafness {
  const state = { times, how, asked: 0, clients: new Set<Confluent.KafkaConsumer>() };
  deafness.set(groupId, state);
  return state;
}

// What a consumer told the test.
type Seen = {
  messages: ConsumedMessage[];
  assigned: AssignedPartition[][];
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

// Each message as its partition and its value, such as `0 after`.
function values({ messages }: Seen): string[] {
  return messages.map(({ partition, value }) => `${String(partition)} ${Buffer.from(value ?? []).toString()}`);
}

// Where it starts in each partition, by number, of those it was first given.
function startsOf({ assigned }: Seen): (number | undefined)[] {
  return [...(assigned[0] ?? [])].sort((a, b) => a.partition - b.partition).map(({ start }) => start);
}

// What it has to commit to keep its group's place.
function placesOf({ assigned }: Seen) {
  return (assigned[0] ?? []).flatMap(({ topic, partition, start }) =>
    start === undefined ? [] : [{ topic, partition, offset: start }],
  );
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
  injectFaults();
  mock = await mockCluster();
}, 60_000);

afterAll(async () => {
  for (const end of endless) {
    end();
  }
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
      // With `earliest`, its group starts at the same message each time.
      expect(placesOf(told)).toEqual([]);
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
      await mock.send('latest', [{ key: 'k', value: 'after', partition: 0 }]);
      await until(() => told.messages.length === 1);
      expect(values(told)).toEqual(['0 after']);
    },
    60_000,
  );

  it.concurrent.each(['classic', 'consumer'] as const)(
    'says where it starts in the partitions that are new to its group, which goes on from there after a restart, with the protocol %s',
    async (groupProtocol) => {
      const topic = `places-${groupProtocol}`;
      const options = {
        groupId: topic,
        startFrom: undefined,
        groupProtocol,
        sessionTimeout: groupProtocol === 'classic' ? 6_000 : undefined,
      };
      await mock.send(topic, [{ key: 'k', value: 'before', partition: 0 }]);
      const first = seen();
      const member = consumer(options);
      await member.start([topic], handlers(first));
      // The end of each partition, which is 0 in those without a message.
      expect(startsOf(first)).toEqual([1, 0, 0, 0]);
      await member.commit(placesOf(first));
      await member.stop();

      // Sent while no member runs, before the group has handled anything.
      await mock.send(topic, [
        { key: 'k', value: 'between', partition: 0 },
        { key: 'k', value: 'between', partition: 1 },
      ]);
      const second = seen();
      await consumer(options).start([topic], handlers(second));
      await until(() => second.messages.length >= 2);
      expect(values(second).sort()).toEqual(['0 between', '1 between']);
      expect(startsOf(second)).toEqual([undefined, undefined, undefined, undefined]);
    },
    90_000,
  );

  it.concurrent(
    'asks again where it starts until Kafka says it for each partition, and stays in its group meanwhile',
    async () => {
      // It takes longer than the session timeout, 6 seconds.
      const { clients } = deaf('asks', 7);
      // Once Kafka answers, it leaves out the end of one partition at first.
      const { AdminClient } = loadClient();
      const create = AdminClient.create.bind(AdminClient);
      let left = 1;
      const admins = { made: 0, closed: 0 };
      AdminClient.create = (config, events) => {
        const admin = create(config, events);
        if (config['client.id'] === 'asks') {
          admins.made += 1;
          const disconnect = admin.disconnect.bind(admin);
          admin.disconnect = () => {
            admins.closed += 1;
            disconnect();
          };
          const listOffsets = admin.listOffsets.bind(admin) as (...args: unknown[]) => void;
          admin.listOffsets = (partitions: unknown, options: unknown, done: unknown) => {
            const answer = done as (error: unknown, ends: unknown) => void;
            if (left === 0) {
              listOffsets(partitions, options, answer);
              return;
            }
            left -= 1;
            listOffsets(partitions, options, (error: unknown, ends: { partition: number }[]) => {
              answer(
                error,
                ends.map((end) =>
                  end.partition === 1 ? { ...end, offset: -1, error: { message: 'No leader', code: 5 } } : end,
                ),
              );
              // After the end of the others is known.
              void mock.send('asks', [{ key: 'k', value: 'meanwhile', partition: 0 }]);
            });
          };
        }
        return admin;
      };
      await mock.send('asks', [{ key: 'k', value: 'before', partition: 0 }]);
      const told = seen();
      const { logger: log, entries } = keeping();
      await consumer({ groupId: 'asks', clientId: 'asks', startFrom: 'latest', logger: log }).start(
        ['asks'],
        handlers(told),
      );
      expect(startsOf(told)).toEqual([1, 0, 0, 0]);
      expect(entries).toEqual([
        {
          level: 'warn',
          message: 'The Kafka listener could not find out where it starts, and tries again',
          details: {
            listener: 'orders',
            group: 'asks',
            partitions: expect.arrayContaining(['asks/0', 'asks/1', 'asks/2', 'asks/3']) as unknown,
            error: "KafkaListener 'orders' could not ask Kafka for offsets: Local: Timed out",
          },
        },
      ]);
      await until(() => told.messages.length >= 1);
      expect(values(told)).toEqual(['0 meanwhile']);
      expect(told.revoked).toEqual([]);
      // It asked each time with the same clients, and has closed them.
      expect(admins).toEqual({ made: 1, closed: 1 });
      expect(clients.size).toBe(1);
      await until(() => [...clients].every((client) => !client.isConnected()));
    },
    60_000,
  );

  it.concurrent(
    'reads on, and says so, when Kafka does not say in time where it starts',
    async () => {
      deaf('unanswered', Infinity);
      await mock.send('unanswered', [{ key: 'k', value: 'before', partition: 0 }]);
      const told = seen();
      const { logger: log, entries } = keeping();
      await consumer({ groupId: 'unanswered', startFrom: 'latest', lookupTimeout: 1_500, logger: log }).start(
        ['unanswered'],
        handlers(told),
      );
      expect(startsOf(told)).toEqual([undefined, undefined, undefined, undefined]);
      expect(entries.map(({ level, message }) => [level, message])).toEqual([
        ['warn', 'The Kafka listener could not find out where it starts, and tries again'],
        ['error', 'The Kafka listener could not find out where it starts, so its group may miss messages'],
      ]);
      // Where the client starts by itself, it learns when it first fetches.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await mock.send('unanswered', [{ key: 'k', value: 'after', partition: 0 }]);
      await until(() => told.messages.length >= 1);
      expect(values(told)).toEqual(['0 after']);
    },
    60_000,
  );

  it.concurrent(
    'stops at once while it waits to ask again, and says that it does not know where it starts',
    async () => {
      const state = deaf('stopped', Infinity);
      await mock.send('stopped', [{ key: 'k', value: 'before', partition: 0 }]);
      const { logger: log, entries } = keeping();
      const told = seen();
      const member = consumer({ groupId: 'stopped', startFrom: 'latest', logger: log });
      const started = member.start(['stopped'], handlers(told));
      await until(() => state.asked === 2);
      await member.stop();
      await started;
      expect(state.asked).toBeLessThan(5);
      expect(placesOf(told)).toEqual([]);
      expect(entries.map(({ level }) => level)).toEqual(['warn', 'error']);
    },
    60_000,
  );

  it.concurrent(
    'finds out where it starts, and that its group has its offsets, while its client reads',
    async () => {
      faults.set('reading', (client) => {
        const run = client.run.bind(client);
        client.run = (config) => {
          // Its client reads for at most a moment at a time, on another
          // thread, which holds a lock meanwhile. Now it always reads.
          const inner = client as unknown as { _getInternalClient(): Confluent.KafkaConsumer };
          inner._getInternalClient().setDefaultConsumeTimeout(1_500);
          return run(config);
        };
      });
      await mock.send('reading', [{ key: 'k', value: 'before', partition: 0 }]);
      const told = seen();
      const member = consumer({ groupId: 'reading', startFrom: 'latest' });
      await member.start(['reading'], handlers(told));
      expect(startsOf(told)).toEqual([1, 0, 0, 0]);
      await member.commit(placesOf(told));
    },
    60_000,
  );

  it.concurrent(
    'reads on when a request for offsets never ends, and stops at once during one',
    async () => {
      deaf('never', Infinity, 'never ends');
      await mock.send('never', [{ key: 'k', value: 'before', partition: 0 }]);
      const first = seen();
      const { logger: log, entries } = keeping();
      const options = { groupId: 'never', startFrom: 'latest', logger: log } as const;
      const member = consumer({ ...options, lookupTimeout: 100 });
      await member.start(['never'], handlers(first));
      expect(startsOf(first)).toEqual([undefined, undefined, undefined, undefined]);
      expect(entries.map(({ level }) => level)).toEqual(['error']);
      await member.stop();

      const state = deaf('never', Infinity, 'never ends');
      const second = consumer(options);
      const started = second.start(['never'], handlers(seen()));
      await until(() => state.asked === 1);
      const before = Date.now();
      await second.stop();
      await started;
      expect(Date.now() - before).toBeLessThan(5_000);
    },
    90_000,
  );

  it.concurrent(
    'fails a commit after which its group still has no offset for a partition, which the client does not tell',
    async () => {
      let refuse = true;
      faults.set('refused', (client) => {
        const commitOffsets = client.commitOffsets.bind(client);
        // As the client does when Kafka refuses a commit: it says nothing.
        client.commitOffsets = (offsets) => (refuse ? Promise.resolve() : commitOffsets(offsets));
      });
      await mock.send('refused', [{ key: 'k', value: 'before', partition: 0 }]);
      const told = seen();
      const member = consumer({ groupId: 'refused', startFrom: 'latest' });
      await member.start(['refused'], handlers(told));
      const place = { topic: 'refused', partition: 0, offset: 1 };
      await expect(member.commit([place])).rejects.toMatchObject({
        code: 'KAFKA_TIMEOUT',
        message: "KafkaListener 'orders' could not commit its offsets: its group still has none for refused/0",
      });
      refuse = false;
      await member.commit([place]);
      // Once its group has an offset, one that is refused only has messages read twice.
      refuse = true;
      await member.commit([{ ...place, offset: 2 }]);
    },
    60_000,
  );

  it.concurrent('refuses to commit, and stops, when it was never started', async () => {
    const member = consumer({ groupId: 'idle' });
    await member.commit([]);
    await expect(member.commit([{ topic: 'reads', partition: 0, offset: 1 }])).rejects.toMatchObject({
      code: 'KAFKA_CONNECTION',
      message: "KafkaListener 'orders' could not commit its offsets: it is not in its group",
    });
    await member.stop();
  });

  it.concurrent(
    'has its group keep what it committed just before it stops, and refuses a commit from then on',
    async () => {
      await mock.send('leaves', [
        { key: 'k', value: 'one', partition: 0 },
        { key: 'k', value: 'two', partition: 0 },
        { key: 'k', value: 'three', partition: 0 },
      ]);
      const told = seen();
      const member = consumer({ groupId: 'leaves' });
      let late: Promise<unknown> = Promise.resolve();
      await member.start(['leaves'], {
        ...handlers(told),
        revoked: async () => {
          late = member.commit([{ topic: 'leaves', partition: 0, offset: 2 }]).catch((error: unknown) => error);
          await late;
        },
      });
      await until(() => told.messages.length === 3);
      await member.commit([{ topic: 'leaves', partition: 0, offset: 1 }]);
      await member.stop();
      expect(await late).toMatchObject({ code: 'KAFKA_CONNECTION' });

      const next = seen();
      await consumer({ groupId: 'leaves' }).start(['leaves'], handlers(next));
      await until(() => next.messages.length >= 2);
      expect(values(next)).toEqual(['0 two', '0 three']);
    },
    90_000,
  );

  it.concurrent(
    'fails a commit that is still waiting for Kafka when it stops, which that does not hold up',
    async () => {
      faults.set('waits', (client) => {
        // As the client does when Kafka refuses a commit: it says nothing.
        client.commitOffsets = () => Promise.resolve();
      });
      await mock.send('waits', [{ key: 'k', value: 'before', partition: 0 }]);
      const member = consumer({ groupId: 'waits', startFrom: 'latest' });
      await member.start(['waits'], handlers(seen()));
      const commit = member.commit([{ topic: 'waits', partition: 0, offset: 1 }]).then(
        () => undefined,
        (error: unknown) => error,
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      const before = Date.now();
      await member.stop();
      expect(await commit).toMatchObject({
        code: 'KAFKA_TIMEOUT',
        message: "KafkaListener 'orders' left its group before Kafka said that it has its offsets",
      });
      // It would go on asking for 5 seconds.
      expect(Date.now() - before).toBeLessThan(3_000);
    },
    60_000,
  );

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
