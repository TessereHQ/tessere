import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type * as Confluent from '@confluentinc/kafka-javascript';
import { KafkaConnector } from '@tessere/connector-kafka';
import type { KafkaConnectorConfig } from '@tessere/connector-kafka';
import { resolver } from '@tessere/core';
import type { ILogger, ListenerContext, LogInput } from '@tessere/core';
import { KafkaListener, KafkaRoute, WorkflowCall } from '@tessere/listener-kafka';
import type { KafkaListenerConfig, MessageValue } from '@tessere/listener-kafka';
import { HOST, portOf, startService, until, USERS } from './Systems';

// A group gives its partitions out in seconds, and in more of them with the
// `consumer` protocol, whose members ask every five seconds.
jest.setTimeout(120_000);

// The Kafka connector and listener against Kafka itself (NFR-024): signing in,
// what Kafka refuses, the topics that it would make, where a group starts and
// goes on, and how its members share the partitions. The other tests run on
// librdkafka's mock cluster, which signs nobody in, and refuses nobody. Each
// test has topics of its own, and groups named after them.

const { KafkaJS } = createRequire(import.meta.url)('@confluentinc/kafka-javascript') as typeof Confluent;

const { user, password } = USERS.kafka;
const brokers = `${HOST}:${String(portOf('kafka'))}`;
const signedIn = { brokers, sasl: 'scram-sha-512', user, password } as const;

// The trams of a city, each of which reports its stops. A board shows them in
// the order in which they were handled, as it has one partition.
const SCRIPT = `Service
  name = "Trams on Kafka"

  Config
    port = %env(PORT)%
    kafka
      brokers = %env(KAFKA_BROKERS)%
      user = %env(KAFKA_USER)%
      password = %secret(KAFKA_PASSWORD)%

  KafkaConnector(network)
    Config
      brokers = {{ config.kafka.brokers }}
      sasl = "scram-sha-256"
      user = {{ config.kafka.user }}
      password = {{ config.kafka.password }}

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "${HOST}"
    Routes
      Route(stopped)
        method = "POST"
        path = "/stops"
        Handlers
          Handler
            Workflow(@report)
              params = {{ request.body }}
            Responders
              Responder
                statusCode = 202
                body = {{ workflow }}

  KafkaListener(stops)
    Config
      brokers = {{ config.kafka.brokers }}
      sasl = "scram-sha-256"
      user = {{ config.kafka.user }}
      password = {{ config.kafka.password }}
      groupId = "trams.stops"
    Routes
      Route(stopped)
        topic = "trams.stops"
        onFailure = "dead-letter"
        deadLetter = "trams.dead"
        Workflow(@show)
          params
            tram = {{ message.key }}
            stop = {{ message.value.stop }}
            passengers = {{ message.value.passengers }}

  Workflow(report)
    Params
      tram: string
      stop: integer
      passengers: integer
    Result
      partition: integer
      resolver = {{ ({ partition: state.sent.partition }) }}
    Steps
      ConnectorStep(sent)
        connector = @network
        options
          topic = "trams.stops"
          key = {{ params.tram }}
          value
            stop = {{ params.stop }}
            passengers = {{ params.passengers }}

  Workflow(show)
    Params
      tram: string
      stop: integer
      passengers: integer
        minimum = 0
    Result
      offset: integer
      resolver = {{ ({ offset: state.shown.offset }) }}
    Steps
      ConnectorStep(shown)
        connector = @network
        options
          topic = "trams.board"
          key = {{ params.tram }}
          value = {{ params.stop }}
`;

const nothing = () => undefined;
const quiet: ILogger & Confluent.KafkaJS.Logger = {
  trace: nothing,
  debug: nothing,
  info: nothing,
  warn: nothing,
  error: nothing,
  fatal: nothing,
  namespace: () => quiet,
  setLogLevel: nothing,
};

// Another program, which makes the topics, and writes in transactions.
const other = new KafkaJS.Kafka({
  kafkaJS: { brokers: [brokers], sasl: { mechanism: 'plain', username: user, password }, logger: quiet },
});
const admin = other.admin();

beforeAll(() => admin.connect());
afterAll(() => admin.disconnect());

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

// Makes a topic, and waits until Kafka tells of it. Gives its name.
async function topic(name: string, numPartitions = 1, config: Readonly<Record<string, string>> = {}): Promise<string> {
  const configEntries = Object.entries(config).map(([key, value]) => ({ name: key, value }));
  await admin.createTopics({ topics: [{ topic: name, numPartitions, configEntries }] });
  await until(async () => (await admin.listTopics()).includes(name));
  return name;
}

// A connector that is connected, as it is when a service starts.
async function connect(config: Partial<KafkaConnectorConfig> = {}): Promise<KafkaConnector> {
  const connector = new KafkaConnector('trams', { ...signedIn, ...config }, quiet, { emit: nothing });
  closing.push(() => connector.close());
  await connector.connect();
  return connector;
}

// A listener that has started: the messages that it ran its workflow for, in
// that order, and the partitions that its group has given it.
async function listen(
  topics: readonly string[],
  config: Partial<KafkaListenerConfig> & { readonly groupId: string },
  workflow: (message: MessageValue) => void = nothing,
) {
  const handled: MessageValue[] = [];
  const owned = new Set<string>();
  const info = (message: string, details?: LogInput) => {
    const { partitions = [] } = (details ?? {}) as { partitions?: readonly string[] };
    for (const partition of partitions) {
      if (message === 'Partitions were assigned') {
        owned.add(partition);
      } else if (message === 'Partitions were revoked') {
        owned.delete(partition);
      }
    }
  };
  const listener = new KafkaListener('trams', { ...signedIn, ...config }, { ...quiet, info }, { emit: nothing });
  const params = resolver(({ message }) => message);
  listener.setRoutes(
    topics.map((name) => new KafkaRoute(name, name, { workflow: new WorkflowCall('handle', params) })),
  );
  const session = { id: 'trams' };
  const context: ListenerContext = {
    config: {},
    execute: (input, handle) =>
      handle({ session, values: () => ({ config: {}, session, ...input.values }), set: nothing }),
    workflowResolver: (_id, request) => {
      const message = request as MessageValue;
      handled.push(message);
      workflow(message);
      return Promise.resolve();
    },
  };
  closing.push(() => listener.stop());
  await listener.start(context);
  return { handled, owned, stop: () => listener.stop() };
}

// The values of the messages of a partition, in their order.
function valuesOf(messages: readonly MessageValue[], partition: number): unknown[] {
  return messages.filter((message) => message.partition === partition).map(({ value }) => value);
}

it('takes the stops of trams from HTTP to a board, those of each tram in order, and parks one it can not take', async () => {
  await topic('trams.stops', 3);
  await topic('trams.board');
  await topic('trams.dead');
  const service = await startService(SCRIPT, { KAFKA_BROKERS: brokers, KAFKA_USER: user, KAFKA_PASSWORD: password });
  closing.push(() => service.close());

  // Each tram waits for the answer before its next stop. Tram 4 has a broken
  // counter at its third one.
  const trams = ['1', '2', '3', '4', '5', '6'];
  const partitions = await Promise.all(
    trams.map(async (tram) => {
      const used = new Set<unknown>();
      for (let stop = 1; stop <= 5; stop += 1) {
        const passengers = tram === '4' && stop === 3 ? -1 : 10 * stop;
        const { status, body } = await service.call('POST', '/stops', { tram, stop, passengers });
        expect(status).toBe(202);
        used.add((body as { partition: number }).partition);
      }
      return [...used];
    }),
  );
  // One for each tram, and all three in use.
  expect(partitions.map(({ length }) => length)).toEqual(trams.map(() => 1));
  expect(new Set(partitions.flat()).size).toBe(3);

  const { handled } = await listen(['trams.board', 'trams.dead'], { groupId: 'trams.readers', startFrom: 'earliest' });
  await until(() => handled.length >= 30, 30_000);
  const shown = handled.filter((message) => message.topic === 'trams.board');
  for (const tram of trams) {
    const stops = shown.filter(({ key }) => key === tram).map(({ value }) => value);
    expect(stops).toEqual(tram === '4' ? [1, 2, 4, 5] : [1, 2, 3, 4, 5]);
  }
  expect(handled.filter((message) => message.topic === 'trams.dead')).toEqual([
    expect.objectContaining({
      key: '4',
      value: { stop: 3, passengers: -1 },
      headers: expect.objectContaining({
        'tessere.original.topic': 'trams.stops',
        'tessere.original.partition': String(partitions[3]?.[0]),
        'tessere.consumer.group': 'trams.stops',
        'tessere.reason': 'parameters',
      }),
    }),
  ]);
});

describe('signing in', () => {
  const mechanisms = ['plain', 'scram-sha-256', 'scram-sha-512'] as const;

  it.each(mechanisms)('with %s, sends, and reads what the topic held before', async (sasl) => {
    const name = await topic(`signed-in.${sasl}`);
    const connector = await connect({ sasl });
    await expect(connector.do({ topic: name, value: 'early' })).resolves.toMatchObject({ partition: 0, offset: 0 });
    const { handled } = await listen([name], { sasl, groupId: name, startFrom: 'earliest' });
    await until(() => handled.length > 0, 30_000);
    expect(handled).toMatchObject([{ value: 'early', offset: 0 }]);
  });

  it('with a wrong password stops the start', async () => {
    const all = await Promise.allSettled(mechanisms.map((sasl) => connect({ sasl, password: 'wrong', timeout: 3000 })));
    for (const one of all) {
      expect(one).toMatchObject({
        status: 'rejected',
        reason: {
          code: 'KAFKA_AUTHENTICATION',
          message: expect.stringContaining("KafkaConnector 'trams' could not connect to Kafka: SASL authentication"),
        },
      });
    }
  });
});

describe('a topic', () => {
  it('that the user may see, but not write to, fails the step', async () => {
    const connector = await connect();
    await expect(connector.do({ topic: 'forbidden', value: 1 })).rejects.toMatchObject({
      code: 'KAFKA_NOT_AUTHORIZED',
      kafkaError: 'TOPIC_AUTHORIZATION_FAILED',
    });
  });

  it('that is not there fails the step, and the start of a listener, and is not made, though Kafka would', async () => {
    const connector = await connect();
    await expect(connector.do({ topic: 'missing.sent', value: 1 })).rejects.toMatchObject({
      code: 'KAFKA_UNKNOWN_TOPIC',
    });
    await expect(listen(['missing.read'], { groupId: 'missing' })).rejects.toThrow(
      "the topic 'missing.read' of the route 'missing.read' doesn't exist",
    );
    expect((await admin.listTopics()).filter((name) => name.startsWith('missing'))).toEqual([]);
  });

  it('takes what its limit allows, at most 1 MB, and the next message after one that is too large', async () => {
    const small = await topic('limits.small', 1, { 'max.message.bytes': '2000' });
    const large = await topic('limits.large', 1, { 'max.message.bytes': '5000000' });
    const connector = await connect();
    const send = (name: string, length: number) => connector.do({ topic: name, value: 'x'.repeat(length) });
    // Kafka refuses the first, and the client the second.
    for (const [name, refused, taken] of [
      [small, 3000, 1000],
      [large, 1_000_000, 900_000],
    ] as const) {
      await expect(send(name, refused)).rejects.toMatchObject({
        code: 'KAFKA_TOO_LARGE',
        kafkaError: 'MSG_SIZE_TOO_LARGE',
      });
      await expect(send(name, taken)).resolves.toMatchObject({ offset: 0 });
    }
  });
});

describe('a group', () => {
  const protocols = ['classic', 'consumer'] as const;

  // Issue #388: a new group had no place until it had handled a message.
  it.each(protocols)('goes on from where it first joined, and then from where it was, with %s', async (protocol) => {
    const name = await topic(`places.${protocol}`, 2);
    const group = { groupId: name, groupProtocol: protocol };
    const connector = await connect();
    const send = (value: string) =>
      connector.do({ topic: name, messages: [0, 1].map((partition) => ({ partition, value })) });

    await send('before');
    const failing = await listen([name], group, () => {
      throw new Error('The board is dark');
    });
    await until(() => failing.owned.size === 2, 30_000);
    await connector.do({ topic: name, partition: 0, value: 'failed' });
    await until(() => failing.handled.length > 0, 30_000);
    await failing.stop();
    await send('meanwhile');

    const second = await listen([name], group);
    await until(() => second.handled.length >= 3, 30_000);
    expect(valuesOf(second.handled, 0)).toEqual(['failed', 'meanwhile']);
    expect(valuesOf(second.handled, 1)).toEqual(['meanwhile']);
    const stopping = Date.now();
    await second.stop();
    expect(Date.now() - stopping).toBeLessThan(10_000);
    await send('after');

    const third = await listen([name], group);
    await until(() => third.handled.length >= 2, 30_000);
    expect([0, 1].map((partition) => valuesOf(third.handled, partition))).toEqual([['after'], ['after']]);
  });

  it.each(protocols)(
    'shares its partitions as members join and leave, and misses nothing, with %s',
    async (protocol) => {
      const name = await topic(`shared.${protocol}`, 4);
      const group = { groupId: name, groupProtocol: protocol };
      const connector = await connect();
      const handled: MessageValue[] = [];
      const join = () => listen([name], group, (message) => handled.push(message));

      // Sends one message after another to each partition, until it is done:
      // within 40 seconds, so before Kafka takes a member for dead, after 45.
      let sent = 0;
      const sendUntil = (done: () => boolean) =>
        until(async () => {
          await connector.do({
            topic: name,
            messages: [0, 1, 2, 3].map((partition) => ({ partition, value: sent })),
          });
          sent += 1;
          return done();
        }, 40_000);

      const first = await join();
      await until(() => first.owned.size === 4, 30_000);
      const [second] = await Promise.all([join(), sendUntil(() => first.owned.size === 2)]);
      await sendUntil(() => second.owned.size === 2 && second.handled.length > 0);
      await Promise.all([first.stop(), sendUntil(() => second.owned.size === 4)]);

      // A message may be handled twice, but none is left out, or overtaken.
      const all = Array.from({ length: sent }, (_item, index) => index);
      const firstTimes = (partition: number) => [...new Set(valuesOf(handled, partition))];
      await until(() => [0, 1, 2, 3].every((partition) => firstTimes(partition).length === sent), 30_000);
      expect([0, 1, 2, 3].map(firstTimes)).toEqual([all, all, all, all]);
    },
  );

  it('that starts during a transaction gets its messages once it is committed, and none of one that is undone', async () => {
    const name = await topic('transactions');
    const connector = await connect();
    await connector.do({ topic: name, value: 'before' });
    const producer = other.producer({ kafkaJS: { transactionalId: name } });
    await producer.connect();
    closing.push(() => producer.disconnect());

    const committed = await producer.transaction();
    await committed.send({ topic: name, messages: [{ value: '"committed"' }] });
    const early = await listen([name], { groupId: name });
    await until(() => early.owned.size === 1, 30_000);
    await early.stop();
    expect(early.handled).toEqual([]);
    await committed.commit();
    const undone = await producer.transaction();
    await undone.send({ topic: name, messages: [{ value: '"undone"' }] });
    await undone.abort();
    await connector.do({ topic: name, value: 'after' });

    const { handled } = await listen([name], { groupId: name });
    await until(() => handled.length >= 2, 30_000);
    expect(valuesOf(handled, 0)).toEqual(['committed', 'after']);
  });
});
