import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IEventEmitter, ILogger, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import type { AmqpProducerOptions, OutgoingMessage } from '@tessere/amqp';
import { AmqpError } from '@tessere/amqp';

// The connector around a stand-in for @tessere/amqp's producer, which
// records what it is given and answers as the test says. @tessere/amqp's
// own tests run the producer against a broker that runs in the test.

type Fake = {
  options: AmqpProducerOptions | undefined;
  connected: number;
  closed: number;
  sent: { address: string; messages: readonly OutgoingMessage[] }[];
  reply: (address: string, messages: readonly OutgoingMessage[]) => Promise<void>;
};

let fake: Fake;

jest.unstable_mockModule('./Client', () => ({
  createProducer: (options: AmqpProducerOptions) => {
    fake.options = options;
    return {
      connect: () => {
        fake.connected += 1;
        return Promise.resolve();
      },
      send: (address: string, messages: readonly OutgoingMessage[]) => {
        fake.sent.push({ address, messages });
        return fake.reply(address, messages);
      },
      close: () => {
        fake.closed += 1;
        return Promise.resolve();
      },
    };
  },
}));

const { AmqpConnector } = await import('./AmqpConnector');
type Config = ConstructorParameters<typeof AmqpConnector>[1];

const text = (bytes: Uint8Array | undefined): string | undefined =>
  bytes === undefined ? undefined : new TextDecoder().decode(bytes);
// A message's properties but the trace the connector adds to every one.
const own = (message: OutgoingMessage | undefined) =>
  (message?.properties ?? []).filter(([name]) => name !== 'traceparent');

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
  return new AmqpConnector('events', { brokers: 'rabbit:5672', ...config }, logger(records), emitter(emitted), {
    description: "The shop's events",
    telemetry: telemetry.handle('AmqpConnector', 'events'),
    source,
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeEach(() => {
  emitted = [];
  telemetry = new RecordingTelemetry();
  fake = { options: undefined, connected: 0, closed: 0, sent: [], reply: () => Promise.resolve() };
});

describe('AmqpConnector', () => {
  it('makes its producer from its settings, named by its id', () => {
    const events = connector({ user: 'shop', password: 'secret', ssl: 'require', vhost: 'shop', timeout: 5_000 });
    expect([events.getId(), events.getType(), events.getDescription()]).toEqual([
      'events',
      'AmqpConnector',
      "The shop's events",
    ]);
    expect(events.getConfig()).toMatchObject({ brokers: 'rabbit:5672', vhost: 'shop' });
    expect(fake.options).toMatchObject({
      connection: {
        brokers: [{ host: 'rabbit', port: 5672 }],
        ssl: 'require',
        sasl: 'plain',
        user: 'shop',
        vhost: 'shop',
      },
      name: 'events',
      what: "AmqpConnector 'events'",
      logFields: { connector: 'events' },
      timeout: 5_000,
    });
    expect(
      new AmqpConnector('quiet', { brokers: 'rabbit' }, logger(), emitter(emitted)).getDescription(),
    ).toBeUndefined();
  });

  it('refuses settings that are not right, and warns of a password sent unencrypted', () => {
    expect(() => connector({ ssl: 'sometimes' as never })).toThrow(
      "AmqpConnector 'events': ssl must be one of disable, require, verify",
    );
    expect(() => connector({ timeout: 0 })).toThrow(
      "AmqpConnector 'events': timeout must be a whole number, 1 or more",
    );
    const records: [string, string, unknown][] = [];
    connector({ user: 'shop', password: 'secret' }, records);
    expect(records).toEqual([
      [
        'warn',
        `AmqpConnector 'events': sasl = "plain" without ssl sends the password unencrypted`,
        { connector: 'events' },
      ],
    ]);
  });

  it('connects when the service starts, unless verify is false', async () => {
    await connector().connect();
    await connector({ verify: false }).connect();
    expect(fake.connected).toBe(1);
  });

  it('sends a message as JSON, with a new message id, and stores where and what it sent', async () => {
    const events = connector();
    const response = await events.do({
      address: '/exchanges/shop/order.placed',
      subject: 'OrderPlaced',
      correlationId: 'c-1',
      replyTo: '/queues/replies',
      properties: { type: 'OrderPlaced', count: 2, skip: null },
      annotations: { 'x-opt-delivery-delay': 500 },
      priority: 7,
      ttl: 60_000,
      value: { orderId: 'o-1' },
    });
    const [sent] = fake.sent;
    const message = sent?.messages[0];
    expect(sent?.address).toBe('/exchanges/shop/order.placed');
    expect(text(message?.body)).toBe('{"orderId":"o-1"}');
    expect(message).toMatchObject({
      contentType: 'application/json',
      messageId: expect.stringMatching(UUID) as unknown,
      correlationId: 'c-1',
      subject: 'OrderPlaced',
      replyTo: '/queues/replies',
      annotations: [['x-opt-delivery-delay', 500]],
      durable: true,
      priority: 7,
      ttl: 60_000,
    });
    expect(own(message)).toEqual([
      ['type', 'OrderPlaced'],
      ['count', 2],
    ]);
    expect(response).toEqual({
      address: '/exchanges/shop/order.placed',
      messageId: message?.messageId,
      messages: [{ messageId: message?.messageId }],
    });
    expect(emitted).toEqual([
      [
        'call.completed',
        {
          address: '/exchanges/shop/order.placed',
          messageId: message?.messageId,
          count: 1,
          duration: expect.any(Number) as unknown,
        },
      ],
    ]);
  });

  it('writes a text, the bytes of Base64, a content type of its own, and a message that is not durable', async () => {
    const events = connector();
    await events.do({ address: 'q', format: 'text', value: 'not an order', messageId: 'm-1' });
    await events.do({ address: 'q', format: 'base64', value: 'AAH+/w==', contentType: 'image/png', durable: false });
    const [asText, asBytes] = fake.sent.map(({ messages }) => messages[0]);
    expect([text(asText?.body), asText?.contentType, asText?.messageId]).toEqual([
      'not an order',
      'text/plain; charset=utf-8',
      'm-1',
    ]);
    expect([[...(asBytes?.body ?? [])], asBytes?.contentType, asBytes?.durable]).toEqual([
      [0, 1, 254, 255],
      'image/png',
      false,
    ]);
  });

  it('sends several messages to one address, each with its own id and properties', async () => {
    const response = await connector().do({
      address: '/queues/orders',
      annotations: { 'x-opt-delivery-delay': 100 },
      messages: [
        { value: { n: 1 }, messageId: 'm-1', subject: 'A', properties: { n: 1 } },
        { value: { n: 2 }, correlationId: 'c-2' },
      ],
    });
    const messages = fake.sent[0]?.messages ?? [];
    expect(messages.map((message) => [message.messageId.length > 0, message.subject, message.correlationId])).toEqual([
      [true, 'A', undefined],
      [true, undefined, 'c-2'],
    ]);
    expect(messages.map((message) => message.annotations)).toEqual([
      [['x-opt-delivery-delay', 100]],
      [['x-opt-delivery-delay', 100]],
    ]);
    expect(response.messageId).toBe('m-1');
    expect(response.messages).toEqual(messages.map(({ messageId }) => ({ messageId })));
    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'messaging.batch.message_count': 2 });
  });

  it('sends the trace of its own span in each message, in place of any the step gives, beneath the span of the code that calls', async () => {
    const made = connector();
    await telemetry
      .handle('ConnectorStep', 'publish')
      .span('ConnectorStep(publish)', {}, () =>
        made.do({ address: 'q', value: 1, properties: { traceparent: 'mine', kept: 'yes' } }),
      );
    const [step, span] = telemetry.spans;
    expect(span).toEqual(
      expect.objectContaining({ name: 'AmqpConnector(@events)', kind: 'producer', parentSpanId: step?.spanId }),
    );
    // The producer's span is the innermost of the call: its own trace goes on
    // with each message, so that a consumer's span is its child, or links it.
    expect(fake.sent[0]?.messages[0]?.properties).toEqual([
      ['kept', 'yes'],
      ['traceparent', `00-${span?.traceId ?? ''}-${span?.spanId ?? ''}-01`],
    ]);
  });

  it('gives each send a span of its own, with one name for every address, which holds no value of the step', async () => {
    const made = connector();
    await made.do({ address: '/queues/orders', value: 1 });
    await made.do({ address: '/queues/refunds', value: 2 });
    expect(telemetry.spans.map(({ name, attributes }) => [name, attributes['messaging.destination.name']])).toEqual([
      ['AmqpConnector(@events)', '/queues/orders'],
      ['AmqpConnector(@events)', '/queues/refunds'],
    ]);
    expect(telemetry.spans[0]?.parentSpanId).toBe(telemetry.spans[1]?.parentSpanId);
  });

  it('gives a connector made in code no place in a script', async () => {
    await new AmqpConnector('events', { brokers: 'rabbit:5672' }, logger(), emitter(emitted), {
      telemetry: telemetry.handle('AmqpConnector', 'events'),
    }).do({ address: 'q', value: 1 });
    expect(telemetry.spans[0]?.name).toBe('AmqpConnector(@events)');
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).filter((name) => name.startsWith('code.'))).toEqual([]);
  });

  it('records a producer span named for the connector as the script reaches it, and how long each send took, and the messages it sent', async () => {
    await connector().do({ address: '/queues/orders', value: 1, messageId: 'm-9', correlationId: 'c-9' });
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'AmqpConnector(@events)',
        kind: 'producer',
        attributes: expect.objectContaining({
          'tessere.component.type': 'AmqpConnector',
          'tessere.component.id': 'events',
          'tessere.block.type': 'AmqpConnector',
          'tessere.block.id': 'events',
          'code.file.path': 'shop.tess',
          'code.line.number': 7,
          'messaging.system': 'amqp',
          'messaging.operation.name': 'send',
          'messaging.operation.type': 'send',
          'messaging.destination.name': '/queues/orders',
          'messaging.message.id': 'm-9',
          'messaging.message.conversation_id': 'c-9',
        }) as unknown,
        failure: undefined,
      }) as unknown,
    ]);
    // A send to the stand-in takes less than the tenth of a millisecond its
    // duration is rounded to, so the duration can be 0.
    expect(telemetry.measurements.map(({ instrument, value }) => [instrument, value])).toEqual([
      ['messaging.client.operation.duration', expect.any(Number) as unknown],
      ['messaging.client.sent.messages', 1],
    ]);
  });

  it('records no telemetry while it is off', async () => {
    // Handles that are off still record what they are asked for.
    telemetry = new RecordingTelemetry(false);
    await connector().do({ address: '/queues/orders', value: 1 });
    expect(fake.sent.map(({ address }) => address)).toEqual(['/queues/orders']);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it.each([
    ['no address', { value: 1 }, 'the request has no address'],
    ['an unknown format', { address: 'q', value: 1, format: 'xml' }, 'format must be one of json, text, base64'],
    ['neither a value nor messages', { address: 'q' }, 'the request must give exactly one of value and messages'],
    [
      'both a value and messages',
      { address: 'q', value: 1, messages: [{ value: 2 }] },
      'the request must give exactly one of value and messages',
    ],
    ['no messages', { address: 'q', messages: [] }, 'messages must be a list of at least one message'],
    [
      'a message without a value',
      { address: 'q', messages: [{ subject: 'A' }] },
      'messages.0 must be an object with a value',
    ],
    [
      'a subject beside messages',
      { address: 'q', subject: 'A', messages: [{ value: 1 }] },
      'with messages, each message gives its own subject, not the request',
    ],
    [
      'an empty content type',
      { address: 'q', value: 1, contentType: '' },
      'contentType must be a text that is not empty',
    ],
    ['a reply-to that is not a text', { address: 'q', value: 1, replyTo: 7 }, 'replyTo must be a text'],
    ['a durable that is not a boolean', { address: 'q', value: 1, durable: 'yes' }, 'durable must be true or false'],
    [
      'a priority out of range',
      { address: 'q', value: 1, priority: 256 },
      'priority must be a whole number from 0 to 255',
    ],
    [
      'a ttl of 0',
      { address: 'q', value: 1, ttl: 0 },
      `ttl must be a whole number from 1 to ${String(Number.MAX_SAFE_INTEGER)}`,
    ],
    [
      'an annotation not named x-',
      { address: 'q', value: 1, annotations: { delay: 5 } },
      'annotations.delay must be named x-…',
    ],
    [
      'a property that is an object',
      { address: 'q', value: 1, properties: { meta: {} } },
      'properties.meta must be a text, a number or a boolean, not an object',
    ],
    [
      'a value text can not write',
      { address: 'q', value: { a: 1 }, format: 'text' },
      'value must be a text for the format text, not an object',
    ],
    [
      'a message id that is empty',
      { address: 'q', messages: [{ value: 1, messageId: '' }] },
      'messages.0.messageId must be a text that is not empty',
    ],
  ])('refuses a request with %s, before anything is sent', async (_case, request, message) => {
    await expect(connector().do(request as never)).rejects.toEqual(
      new AmqpError(`AmqpConnector 'events' can't send the request: ${message}`, 'AMQP_INVALID_REQUEST'),
    );
    expect(fake.sent).toEqual([]);
    expect(emitted[0]?.[1]).toMatchObject({ code: 'AMQP_INVALID_REQUEST', condition: undefined });
  });

  it("fails as the broker did, and says so in call.failed and the send's span", async () => {
    fake.reply = () =>
      Promise.reject(
        new AmqpError(
          "AmqpConnector 'events' could not send to 'gone': no exchange 'gone'",
          'AMQP_NOT_FOUND',
          'amqp:not-found',
        ),
      );
    await expect(connector().do({ address: 'gone', value: 1 })).rejects.toMatchObject({
      code: 'AMQP_NOT_FOUND',
      condition: 'amqp:not-found',
    });
    expect(emitted).toEqual([
      [
        'call.failed',
        {
          address: 'gone',
          code: 'AMQP_NOT_FOUND',
          condition: 'amqp:not-found',
          error: "AmqpConnector 'events' could not send to 'gone': no exchange 'gone'",
          duration: expect.any(Number) as unknown,
        },
      ],
    ]);
    expect(telemetry.spans[0]).toMatchObject({ name: 'AmqpConnector(@events)', failure: { type: 'AMQP_NOT_FOUND' } });
    expect(telemetry.measurements[0]?.attributes).toMatchObject({ 'error.type': 'AMQP_NOT_FOUND' });
  });

  it('fails with AMQP_ERROR for anything else that goes wrong', async () => {
    fake.reply = () => Promise.reject(new Error('the socket melted'));
    await expect(connector().do({ address: 'q', value: 1 })).rejects.toMatchObject({
      code: 'AMQP_ERROR',
      message: "AmqpConnector 'events' could not send to 'q': the socket melted",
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
    address: 'orders',
    value: { orderId: 'o-1', quantity: 2 },
    properties: { Type: 'OrderPlaced', Authorization: 'Bearer t0k3n', 'x-api-key': 'k3y' },
  };

  it('captures what a send sent: the body and the application properties by name, never a credential', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    await connector().do(ORDER);

    const [span] = telemetry.spans;
    expect(span?.attributes).toEqual(
      expect.objectContaining({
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

  it('captures each of several messages, in order, and a body in Base64 as its type and size', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    await connector().do({
      address: 'images',
      format: 'base64',
      contentType: 'image/png',
      messages: [
        { value: 'AAEC', properties: { type: 'Thumb' } },
        { value: 'AA==', properties: { type: 'Full' } },
      ],
    });

    expect(telemetry.spans[0]?.attributes).toEqual(
      expect.objectContaining({
        'tessere.messaging.message.body': '["‹binary image/png, 3 bytes›","‹binary image/png, 1 byte›"]',
        'tessere.messaging.header.type': ['Thumb', 'Full'],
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
        new AmqpError('the broker went away', 'AMQP_ERROR', undefined, { cause: new Error('connect ECONNREFUSED') }),
      );
    await expect(made.do(ORDER)).rejects.toMatchObject({ code: 'AMQP_ERROR' });

    const [succeeded, failed] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['tessere.messaging.message.body']);
    expect(failed?.attributes).toEqual(
      expect.objectContaining({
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
