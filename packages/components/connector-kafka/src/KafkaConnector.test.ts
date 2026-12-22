import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IEventEmitter, ILogger, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import type { KafkaProducerOptions, ProducedRecord, RecordPosition } from '@tessere/kafka';
import { KafkaError } from '@tessere/kafka';

// The connector around a stand-in for @tessere/kafka's producer, which
// records what it is given and answers as the test says. @tessere/kafka's
// own tests run the producer against a Kafka that runs in the test.

type Fake = {
  options: KafkaProducerOptions | undefined;
  connected: number;
  closed: number;
  sent: { topic: string; records: readonly ProducedRecord[] }[];
  reply: (topic: string, records: readonly ProducedRecord[]) => Promise<RecordPosition[]>;
};

let fake: Fake;

jest.unstable_mockModule('./Client', () => ({
  createProducer: (options: KafkaProducerOptions) => {
    fake.options = options;
    return {
      connect: () => {
        fake.connected += 1;
        return Promise.resolve();
      },
      send: (topic: string, records: readonly ProducedRecord[]) => {
        fake.sent.push({ topic, records });
        return fake.reply(topic, records);
      },
      close: () => {
        fake.closed += 1;
        return Promise.resolve();
      },
    };
  },
}));

const { KafkaConnector } = await import('./KafkaConnector');
type Config = ConstructorParameters<typeof KafkaConnector>[1];

const text = (bytes: Uint8Array | null): string | null => (bytes === null ? null : new TextDecoder().decode(bytes));
// A record's headers but the trace the connector adds to every one.
const own = (record: ProducedRecord | undefined) => (record?.headers ?? []).filter(([name]) => name !== 'traceparent');

type Emitted = [string, unknown][];

function emitter(emitted: Emitted): IEventEmitter<'call.completed' | 'call.failed'> {
  return {
    emit: (name, data) => {
      emitted.push([name, data]);
    },
  };
}

function logger(records: [string, string, unknown][] = []): ILogger {
  const log = (level: string) => (message: string, event?: unknown) => {
    records.push([level, message, event]);
  };
  return {
    trace: log('trace'),
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    fatal: log('fatal'),
  };
}

let emitted: Emitted;
let telemetry: RecordingTelemetry;

// Where the script defines the connector: line 7, as an editor counts.
const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 6, column: 2 };

function connector(config: Partial<Config> = {}, records?: [string, string, unknown][]) {
  return new KafkaConnector('events', { brokers: 'kafka:9092', ...config }, logger(records), emitter(emitted), {
    description: "The shop's topics",
    telemetry: telemetry.handle('KafkaConnector', 'events'),
    source,
  });
}

beforeEach(() => {
  emitted = [];
  telemetry = new RecordingTelemetry();
  fake = {
    options: undefined,
    connected: 0,
    closed: 0,
    sent: [],
    reply: (_topic, records) => Promise.resolve(records.map((_, index) => ({ partition: 2, offset: 40 + index }))),
  };
});

describe('KafkaConnector', () => {
  it('makes its producer from its settings, with its id as the client id and the defaults of the client', () => {
    const events = connector();
    expect(events.getId()).toBe('events');
    expect(events.getType()).toBe('KafkaConnector');
    expect(events.getDescription()).toBe("The shop's topics");
    expect(events.getConfig()).toEqual({ brokers: 'kafka:9092' });
    expect(fake.options).toMatchObject({
      connection: {
        brokers: ['kafka:9092'],
        properties: { 'bootstrap.servers': 'kafka:9092', 'security.protocol': 'plaintext' },
      },
      clientId: 'events',
      compression: undefined,
      timeout: undefined,
      what: "KafkaConnector 'events'",
      logFields: { connector: 'events' },
    });
  });

  it('gives the producer its client id, compression and timeout', () => {
    connector({ clientId: 'shop', compression: 'zstd', timeout: 5_000 });
    expect(fake.options).toMatchObject({ clientId: 'shop', compression: 'zstd', timeout: 5_000 });
  });

  it('refuses settings that are not right, and warns of a password sent unencrypted', () => {
    expect(() => connector({ sasl: 'plain' })).toThrow(
      'KafkaConnector \'events\': sasl = "plain" needs user and password',
    );
    const records: [string, string, unknown][] = [];
    connector({ sasl: 'plain', user: 'shop', password: 'secret' }, records);
    expect(records).toEqual([
      [
        'warn',
        'KafkaConnector \'events\': sasl = "plain" without ssl sends the password unencrypted',
        { connector: 'events' },
      ],
    ]);
  });

  it('connects when the service starts, unless verify is false', async () => {
    await connector().connect();
    expect(fake.connected).toBe(1);
    await connector({ verify: false }).connect();
    expect(fake.connected).toBe(1);
  });

  it('sends a message, with its value as JSON and its key as text, and gives where it was written', async () => {
    const response = await connector().do({
      topic: 'shop.orders',
      key: 'o-1',
      value: { orderId: 'o-1', items: [{ sku: 'tea', quantity: 2 }] },
      headers: { type: 'OrderPlaced', version: 2, tag: ['a', 'b'] },
    });
    expect(response).toEqual({
      topic: 'shop.orders',
      partition: 2,
      offset: 40,
      messages: [{ partition: 2, offset: 40 }],
    });
    const [{ topic, records }] = fake.sent as [Fake['sent'][number]];
    expect(topic).toBe('shop.orders');
    expect(records).toHaveLength(1);
    const [record] = records as [ProducedRecord];
    expect(text(record.key)).toBe('o-1');
    expect(text(record.value)).toBe('{"orderId":"o-1","items":[{"sku":"tea","quantity":2}]}');
    expect(own(record)).toEqual([
      ['type', 'OrderPlaced'],
      ['version', '2'],
      ['tag', 'a'],
      ['tag', 'b'],
    ]);
    expect(record.partition).toBeUndefined();
    expect(emitted).toEqual([
      [
        'call.completed',
        { topic: 'shop.orders', partition: 2, offset: 40, count: 1, duration: expect.any(Number) as unknown },
      ],
    ]);
  });

  it('sends each message in a producer span named for the connector as the script reaches it, beneath the span of the code that calls, and sends its own trace on in place of any the step gives', async () => {
    const made = connector();
    await telemetry
      .handle('ConnectorStep', 'publish')
      .span('ConnectorStep(publish)', {}, () =>
        made.do({ topic: 'shop.orders', value: 'x', headers: { traceparent: 'mine', type: 'X' } }),
      );
    const [step, span] = telemetry.spans;
    expect(span).toEqual(
      expect.objectContaining({
        name: 'KafkaConnector(@events)',
        kind: 'producer',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'KafkaConnector',
          'tessere.component.id': 'events',
          'tessere.block.type': 'KafkaConnector',
          'tessere.block.id': 'events',
          'code.file.path': 'shop.tess',
          'code.line.number': 7,
          'messaging.system': 'kafka',
          'messaging.operation.name': 'send',
          'messaging.operation.type': 'send',
          'messaging.destination.name': 'shop.orders',
          'messaging.destination.partition.id': '2',
        },
        failure: undefined,
      }),
    );
    // The producer's span is the innermost of the call: its own trace goes on
    // with each message, so that a consumer's span is its child, or links it.
    const headers = fake.sent[0]?.records[0]?.headers ?? [];
    expect(headers).toEqual([
      ['type', 'X'],
      ['traceparent', `00-${span?.traceId ?? ''}-${span?.spanId ?? ''}-01`],
    ]);
  });

  it('gives each send a span of its own, with one name for every topic, which holds no value of the step', async () => {
    const made = connector();
    await made.do({ topic: 'shop.orders', value: 'x' });
    await made.do({ topic: 'shop.refunds', value: 'y' });
    expect(telemetry.spans.map(({ name, attributes }) => [name, attributes['messaging.destination.name']])).toEqual([
      ['KafkaConnector(@events)', 'shop.orders'],
      ['KafkaConnector(@events)', 'shop.refunds'],
    ]);
    expect(telemetry.spans[0]?.parentSpanId).toBe(telemetry.spans[1]?.parentSpanId);
  });

  it('gives a connector made in code no place in a script', async () => {
    await new KafkaConnector('events', { brokers: 'kafka:9092' }, logger(), emitter(emitted), {
      telemetry: telemetry.handle('KafkaConnector', 'events'),
    }).do({ topic: 'shop.orders', value: 'x' });
    expect(telemetry.spans[0]?.name).toBe('KafkaConnector(@events)');
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).filter((name) => name.startsWith('code.'))).toEqual([]);
  });

  it('records how long each send took, and the messages it sent', async () => {
    await connector().do({ topic: 'shop.orders', messages: [{ value: 1 }, { value: 2 }] });
    expect(telemetry.values('messaging.client.operation.duration')).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({ 'messaging.destination.name': 'shop.orders' }) as unknown,
      }),
    ]);
    expect(telemetry.values('messaging.client.sent.messages').map(({ value }) => value)).toEqual([2]);
    expect(telemetry.named('KafkaConnector(@events)')[0]?.attributes['messaging.batch.message_count']).toBe(2);
  });

  it('records no telemetry while it is off', async () => {
    // Handles that are off still record what they are asked for.
    telemetry = new RecordingTelemetry(false);
    const response = await connector().do({ topic: 'shop.orders', messages: [{ value: 1 }, { value: 2 }] });
    expect(response).toMatchObject({ topic: 'shop.orders', partition: 2, offset: 40 });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('writes a value as text, from Base64, or not at all, and a key as JSON, to the partition a step names', async () => {
    const events = connector();
    await events.do({ topic: 't', format: 'text', value: 'not an order' });
    await events.do({ topic: 't', format: 'base64', value: 'AAH+/w==' });
    await events.do({ topic: 't', keyFormat: 'json', key: { id: 7 }, value: null, partition: 3 });
    const [asText, asBytes, tombstone] = fake.sent.map(({ records }) => records[0]);
    expect(text(asText?.value ?? null)).toBe('not an order');
    expect(asText?.key).toBeNull();
    expect(asBytes?.value).toEqual(new Uint8Array([0, 1, 254, 255]));
    expect({ ...tombstone, headers: own(tombstone) }).toEqual({
      key: new TextEncoder().encode('{"id":7}'),
      value: null,
      headers: [],
      partition: 3,
    });
  });

  it('sends several messages to one topic, each with its own key, value, headers and partition', async () => {
    const response = await connector().do({
      topic: 'shop.lines',
      messages: [
        { key: 'o-1', value: { sku: 'tea' }, headers: { line: 1 } },
        { key: 'o-1', value: { sku: 'mug' }, partition: 1 },
      ],
    });
    expect(response).toEqual({
      topic: 'shop.lines',
      partition: 2,
      offset: 40,
      messages: [
        { partition: 2, offset: 40 },
        { partition: 2, offset: 41 },
      ],
    });
    const records = fake.sent[0]?.records ?? [];
    expect(records.map((record) => [text(record.key), text(record.value), own(record), record.partition])).toEqual([
      ['o-1', '{"sku":"tea"}', [['line', '1']], undefined],
      ['o-1', '{"sku":"mug"}', [], 1],
    ]);
    expect(emitted[0]).toEqual(['call.completed', expect.objectContaining({ count: 2 }) as unknown]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['no topic', { value: 'x' }, 'the request has no topic'],
    ['an empty topic', { topic: '', value: 'x' }, 'the request has no topic'],
    ['neither a value nor messages', { topic: 't' }, 'the request must give exactly one of value and messages'],
    [
      'both a value and messages',
      { topic: 't', value: 'x', messages: [{ value: 'y' }] },
      'the request must give exactly one of value and messages',
    ],
    ['no messages', { topic: 't', messages: [] }, 'messages must be a list of at least one message'],
    [
      'a message without a value',
      { topic: 't', messages: [{ key: 'k' }] },
      'messages.0 must be an object with a value',
    ],
    [
      'a key beside messages',
      { topic: 't', key: 'k', messages: [{ value: 'y' }] },
      'with messages, each message gives its own key, not the request',
    ],
    ['an unknown format', { topic: 't', value: 'x', format: 'xml' }, 'format must be one of json, text, base64'],
    [
      'an unknown key format',
      { topic: 't', value: 'x', keyFormat: 'avro' },
      'keyFormat must be one of json, text, base64',
    ],
    ['a partition below 0', { topic: 't', value: 'x', partition: -1 }, 'partition must be a whole number, 0 or more'],
    [
      'a value text can not write',
      { topic: 't', value: { a: 1 }, format: 'text' },
      'value must be a text for the format text, not an object',
    ],
    [
      'a header that is an object',
      { topic: 't', value: 'x', headers: { meta: { a: 1 } } },
      'headers.meta must be a text, a number or a boolean, not an object',
    ],
    [
      'a key of a message that is not Base64',
      { topic: 't', keyFormat: 'base64', messages: [{ key: '!', value: 'x' }] },
      'messages.0.key is not Base64',
    ],
  ])('refuses a request with %s, before anything is sent', async (_case, request, message) => {
    await expect(connector().do(request as never)).rejects.toEqual(
      new KafkaError(`KafkaConnector 'events' can't send the request: ${message}`, 'KAFKA_INVALID_REQUEST'),
    );
    expect(fake.sent).toEqual([]);
    expect(emitted).toEqual([
      [
        'call.failed',
        {
          topic: typeof request.topic === 'string' ? request.topic : '',
          code: 'KAFKA_INVALID_REQUEST',
          kafkaError: undefined,
          error: `KafkaConnector 'events' can't send the request: ${message}`,
          duration: expect.any(Number) as unknown,
        },
      ],
    ]);
  });

  it("fails as Kafka did, and says so in call.failed and the send's span", async () => {
    const refused = new KafkaError(
      "KafkaConnector 'events' could not send to the topic 'ordrs': it doesn't exist",
      'KAFKA_UNKNOWN_TOPIC',
      'UNKNOWN_TOPIC_OR_PART',
    );
    fake.reply = () => Promise.reject(refused);
    await expect(connector().do({ topic: 'ordrs', value: 'x' })).rejects.toBe(refused);
    expect(emitted).toEqual([
      [
        'call.failed',
        {
          topic: 'ordrs',
          code: 'KAFKA_UNKNOWN_TOPIC',
          kafkaError: 'UNKNOWN_TOPIC_OR_PART',
          error: refused.message,
          duration: expect.any(Number) as unknown,
        },
      ],
    ]);
    expect(telemetry.named('KafkaConnector(@events)')[0]?.failure).toEqual({
      type: 'KAFKA_UNKNOWN_TOPIC',
      message: refused.message,
    });
    expect(telemetry.values('messaging.client.operation.duration')[0]?.attributes['error.type']).toBe(
      'KAFKA_UNKNOWN_TOPIC',
    );
  });

  it('fails with KAFKA_ERROR for anything else that goes wrong', async () => {
    fake.reply = () => Promise.reject(new Error('boom'));
    await expect(connector().do({ topic: 't', value: 'x' })).rejects.toMatchObject({
      code: 'KAFKA_ERROR',
      message: "KafkaConnector 'events' could not send to the topic 't': boom",
    });
  });

  it('closes its producer', async () => {
    await connector().close();
    expect(fake.closed).toBe(1);
  });
});

describe('capture of calls (OBS-012, OBS-014)', () => {
  // The operator names credential headers too, which are never captured.
  const HEADERS = ['type', 'traceparent', 'authorization', 'x-api-key'];

  const ORDER = {
    topic: 'shop.orders',
    key: 'o-1',
    value: { orderId: 'o-1', quantity: 2 },
    headers: { Type: 'OrderPlaced', Authorization: 'Bearer t0k3n', 'x-api-key': 'k3y' },
  };

  it('captures what a send sent: the key, the value and the headers by name, never a credential', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    await connector().do(ORDER);

    const [span] = telemetry.spans;
    expect(span?.attributes).toEqual(
      expect.objectContaining({
        'messaging.kafka.message.key': 'o-1',
        'tessere.messaging.message.body': '{"orderId":"o-1","quantity":2}',
        'tessere.messaging.header.type': ['OrderPlaced'],
        'tessere.messaging.header.traceparent': [expect.stringMatching(/^00-/)],
      }),
    );
    const names = Object.keys(span?.attributes ?? {});
    expect(names.filter((name) => /authorization|api-key/.test(name))).toEqual([]);
    expect(JSON.stringify(span?.attributes)).not.toMatch(/t0k3n|k3y/);
    expect(span?.captured.map(({ kind }) => kind)).toEqual(['calls']);
  });

  it('captures each of several messages, in order, and a value in Base64 as its size', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    await connector().do({
      topic: 'shop.lines',
      format: 'base64',
      messages: [
        { key: 'o-1', value: 'AAEC', headers: { type: 'Line' } },
        { value: 'AA==', headers: { type: 'Line' } },
      ],
    });

    expect(telemetry.spans[0]?.attributes).toEqual(
      expect.objectContaining({
        'messaging.kafka.message.key': '["o-1",null]',
        'tessere.messaging.message.body': '["‹binary 3 bytes›","‹binary 1 byte›"]',
        'tessere.messaging.header.type': ['Line', 'Line'],
      }),
    );
  });

  it("captures under 'failed' only on a send that failed, with the causes of its error", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], headers: HEADERS });
    const made = connector();
    await made.do(ORDER);
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);

    fake.reply = () =>
      Promise.reject(
        new KafkaError('the broker went away', 'KAFKA_ERROR', undefined, { cause: new Error('connect ECONNREFUSED') }),
      );
    await expect(made.do(ORDER)).rejects.toMatchObject({ code: 'KAFKA_ERROR' });

    const [succeeded, failed] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['tessere.messaging.message.body']);
    expect(failed?.attributes).toEqual(
      expect.objectContaining({
        'messaging.kafka.message.key': 'o-1',
        'tessere.messaging.message.body': '{"orderId":"o-1","quantity":2}',
        'tessere.error.causes': ['connect ECONNREFUSED'],
      }),
    );
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await connector().do(ORDER);
    expect(telemetry.captureCalls).toBe(0);
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['tessere.messaging.message.body']);

    telemetry = new RecordingTelemetry(false, { capture: 'all', when: 'always', headers: HEADERS });
    await connector().do(ORDER);
    expect(telemetry.captureCalls).toBe(0);
    expect(telemetry.capturesBuilt).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});
