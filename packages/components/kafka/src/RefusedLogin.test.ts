import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import type * as Confluent from '@confluentinc/kafka-javascript';
import type { ILogger } from '@tessere/core';
import { loadClient } from './Client';
import { KafkaConsumer } from './Consumer';
import { KafkaProducer } from './Producer';
import { kafkaConnection } from './Settings';
import type { KafkaSasl } from './Settings';

// The producer and the consumer with the real client, against a broker of the
// test's own that refuses every user and password (NFR-017): librdkafka's mock
// cluster can't. It answers what the client asks before it signs in,
// ApiVersions and SaslHandshake, and refuses SaslAuthenticate with
// SASL_AUTHENTICATION_FAILED, as Kafka does, for PLAIN and SCRAM alike. Or it
// drops the connection at SaslAuthenticate, as a broker that restarts does,
// and then signs the client in, and answers Metadata, as a broker of its own.

const METADATA = 3;
const API_VERSIONS = 18;
const SASL_HANDSHAKE = 17;
const SASL_AUTHENTICATE = 36;
const SASL_AUTHENTICATION_FAILED = 58;
// The requests it answers, with their versions.
const APIS = [
  [METADATA, 0, 1],
  [API_VERSIONS, 0, 3],
  [SASL_HANDSHAKE, 0, 1],
  [SASL_AUTHENTICATE, 0, 1],
] as const;

function int16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeInt16BE(value);
  return bytes;
}

function int32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
}

function text(value: string): Buffer {
  return Buffer.concat([int16(Buffer.byteLength(value)), Buffer.from(value)]);
}

// A length of a flexible version's array, plus one, or a count of its tagged fields.
function varint(value: number): Buffer {
  return Buffer.from([value]);
}

// What the broker does with a SaslAuthenticate.
type SignIn = 'refuse' | 'drop' | 'accept';

// The body of the answer to a request, or undefined for one it doesn't know,
// or to drop the connection at.
function answer(key: number, version: number, signIn: SignIn, port: number): Buffer | undefined {
  switch (key) {
    case API_VERSIONS:
      // Version 3 is flexible; the client falls back to 0 first, when it asks
      // for a version that the broker doesn't have.
      return version >= 3
        ? Buffer.concat([
            int16(0),
            varint(APIS.length + 1),
            ...APIS.map(([api, min, max]) => Buffer.concat([int16(api), int16(min), int16(max), varint(0)])),
            int32(0),
            varint(0),
          ])
        : Buffer.concat([
            int16(0),
            int32(APIS.length),
            ...APIS.map(([api, min, max]) => Buffer.concat([int16(api), int16(min), int16(max)])),
            ...(version >= 1 ? [int32(0)] : []),
          ]);
    case SASL_HANDSHAKE:
      return Buffer.concat([int16(0), int32(MECHANISMS.length), ...MECHANISMS.map(text)]);
    case SASL_AUTHENTICATE:
      if (signIn === 'drop') {
        return undefined;
      }
      return Buffer.concat([
        ...(signIn === 'refuse'
          ? [int16(SASL_AUTHENTICATION_FAILED), text('Authentication failed: Invalid username or password')]
          : // No error, and no message: a null string.
            [int16(0), int16(-1)]),
        int32(0),
        // The session's lifetime, from version 1.
        ...(version >= 1 ? [Buffer.alloc(8)] : []),
      ]);
    case METADATA:
      // Itself as the only broker, with its rack from version 1, and its
      // controller, and no topics.
      return Buffer.concat([
        int32(1),
        int32(1),
        text('127.0.0.1'),
        int32(port),
        ...(version >= 1 ? [int16(-1), int32(1)] : []),
        int32(0),
      ]);
    default:
      return undefined;
  }
}

const MECHANISMS = ['PLAIN', 'SCRAM-SHA-256', 'SCRAM-SHA-512'];

type Broker = {
  readonly address: string;
  readonly asked: number[];
  // How many connections clients opened to it.
  readonly connections: number;
  close(): Promise<void>;
};

// A broker that does with the nth SaslAuthenticate it gets what `signIn` says.
async function standInBroker(signIn: (attempt: number) => SignIn): Promise<Broker> {
  const asked: number[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;
  let attempts = 0;
  const server: Server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let received = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      while (received.length >= 4 && received.length >= 4 + received.readInt32BE(0)) {
        const request = received.subarray(4, 4 + received.readInt32BE(0));
        received = received.subarray(4 + request.length);
        const key = request.readInt16BE(0);
        asked.push(key);
        if (key === SASL_AUTHENTICATE) {
          attempts += 1;
        }
        const port = (server.address() as AddressInfo).port;
        const body = answer(key, request.readInt16BE(2), signIn(attempts), port);
        if (body === undefined) {
          socket.destroy();
          return;
        }
        const payload = Buffer.concat([int32(request.readInt32BE(4)), body]);
        socket.write(Buffer.concat([int32(payload.length), payload]));
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    address: `127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    asked,
    get connections() {
      return connections;
    },
    close: async () => {
      server.close();
      for (const socket of sockets) {
        socket.destroy();
      }
      await once(server, 'close');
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

// How to wait for each client that a test's producers and consumers made to
// close. A client that gives up connecting is left to close by itself, which
// it does once its attempt ends; it would otherwise outlive the test, and hold
// a thread of Node.js's pool, which the next test's client needs.
const closing: (() => Promise<unknown>)[] = [];

function keepClients(): void {
  const { Producer, KafkaJS } = loadClient();
  const producing = Producer.prototype as {
    connect: (this: Confluent.Producer, options: unknown, callback: (error: unknown) => void) => unknown;
  };
  const { connect } = producing;
  producing.connect = function (options, callback) {
    // A client that failed to connect has closed once it says so; one that
    // connected, once it disconnects.
    let failed: () => void = () => undefined;
    const closed = Promise.race([
      once(this, 'disconnected'),
      new Promise<void>((resolve) => {
        failed = resolve;
      }),
    ]);
    closing.push(() => closed);
    return connect.call(this, options, (error: unknown) => {
      if (error !== null && error !== undefined) {
        failed();
      }
      callback(error);
    });
  };
  const making = KafkaJS.Kafka.prototype as {
    consumer: (this: unknown, config: Confluent.KafkaJS.ConsumerConstructorConfig) => Confluent.KafkaJS.Consumer;
  };
  const { consumer } = making;
  making.consumer = function (config) {
    const made = consumer.call(this, config);
    // Waits for the attempt it is in, if it is connecting.
    closing.push(() => made.disconnect());
    return made;
  };
}

let broker: Broker;

beforeAll(async () => {
  keepClients();
  broker = await standInBroker(() => 'refuse');
});

afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
}, 30_000);

afterAll(async () => {
  await broker.close();
});

const mechanisms: readonly KafkaSasl[] = ['plain', 'scram-sha-256'];
// Far longer than a refusal takes, and short, since the client that the
// producer leaves behind closes only once it ends.
const TIMEOUT = 2_000;
// Long enough for a refusal on a busy machine.
const AT_ONCE = 1_000;

function producer(address: string, sasl: KafkaSasl = 'plain'): KafkaProducer {
  const what = "KafkaConnector 'events'";
  return new KafkaProducer({
    connection: kafkaConnection({ brokers: address, sasl, user: 'shop', password: 'wrong' }, what),
    clientId: 'events',
    timeout: TIMEOUT,
    logger,
    what,
    logFields: { connector: 'events' },
  });
}

function consumer(address: string, sasl: KafkaSasl = 'plain'): KafkaConsumer {
  const what = "KafkaListener 'orders'";
  return new KafkaConsumer({
    connection: kafkaConnection({ brokers: address, sasl, user: 'shop', password: 'wrong' }, what),
    clientId: 'orders',
    groupId: 'orders',
    logger,
    what,
    logFields: { listener: 'orders' },
    // So that the attempt it leaves behind ends soon.
    properties: { 'socket.connection.setup.timeout.ms': 1_000 },
  });
}

const handlers = {
  message: () => undefined,
  assigned: () => undefined,
  revoked: () => Promise.resolve(),
};

const producerRefused = {
  code: 'KAFKA_AUTHENTICATION',
  kafkaError: '_AUTHENTICATION',
  message:
    "KafkaConnector 'events' could not connect to Kafka: SASL authentication error: " +
    'Authentication failed: Invalid username or password',
};

const consumerRefused = {
  code: 'KAFKA_AUTHENTICATION',
  kafkaError: '_AUTHENTICATION',
  message:
    "KafkaListener 'orders' could not connect to Kafka: SASL authentication error: " +
    'Authentication failed: Invalid username or password',
};

// Waits for the clients made so far to close, and for what they settle.
async function clientsClosed(): Promise<void> {
  await Promise.all(closing.map((close) => close()));
  await new Promise((resolve) => setImmediate(resolve));
}

describe('a password that Kafka refuses', () => {
  it.each(mechanisms)(
    'with %s, stops the producer from connecting at once',
    async (sasl) => {
      const events = producer(broker.address, sasl);
      const before = Date.now();
      await expect(events.connect()).rejects.toMatchObject(producerRefused);
      expect(Date.now() - before).toBeLessThan(AT_ONCE);
      expect(broker.asked).toContain(SASL_AUTHENTICATE);
      await events.close();
    },
    15_000,
  );

  it.each(mechanisms)(
    'with %s, stops the consumer from starting at once',
    async (sasl) => {
      const member = consumer(broker.address, sasl);
      const before = Date.now();
      await expect(member.start(['orders'], handlers)).rejects.toMatchObject(consumerRefused);
      expect(Date.now() - before).toBeLessThan(AT_ONCE);
      await member.stop();
    },
    15_000,
  );

  // Each client left behind holds a thread of Node.js's pool until its
  // attempt to connect ends, so that a few would stall the pool.
  it('leaves at most one client of the producer behind, refusing at once until it closes', async () => {
    const events = producer(broker.address);
    await expect(events.connect()).rejects.toMatchObject(producerRefused);
    expect(closing).toHaveLength(1);
    const before = Date.now();
    const record = { key: null, value: new Uint8Array([1]), headers: [] };
    for (let i = 0; i < 3; i += 1) {
      await expect(events.send('orders', [record])).rejects.toMatchObject(producerRefused);
    }
    await expect(events.hasTopic('orders')).rejects.toMatchObject(producerRefused);
    await expect(events.connect()).rejects.toMatchObject(producerRefused);
    expect(Date.now() - before).toBeLessThan(AT_ONCE);
    expect(closing).toHaveLength(1);
    // Once it has closed, the next call tries again, with a client of its own.
    await clientsClosed();
    await expect(events.connect()).rejects.toMatchObject(producerRefused);
    expect(closing).toHaveLength(2);
    await events.close();
  }, 15_000);

  it('leaves at most one client of the consumer behind, refusing at once until it closes', async () => {
    const member = consumer(broker.address);
    await expect(member.start(['orders'], handlers)).rejects.toMatchObject(consumerRefused);
    expect(closing).toHaveLength(1);
    const before = Date.now();
    await expect(member.start(['orders'], handlers)).rejects.toMatchObject(consumerRefused);
    expect(Date.now() - before).toBeLessThan(AT_ONCE);
    expect(closing).toHaveLength(1);
    await clientsClosed();
    await expect(member.start(['orders'], handlers)).rejects.toMatchObject(consumerRefused);
    expect(closing).toHaveLength(2);
    await member.stop();
  }, 15_000);
});

describe('a broker that signs the client in after all', () => {
  it('after the connection dropped while it signed in, is no refusal: the producer connects', async () => {
    const dropping = await standInBroker((attempt) => (attempt === 1 ? 'drop' : 'accept'));
    const events = producer(dropping.address);
    await events.connect();
    expect(dropping.asked.filter((key) => key === SASL_AUTHENTICATE).length).toBeGreaterThan(1);
    await events.close();
    await dropping.close();
  }, 15_000);

  it('after it refused, has the client that the producer left behind closed, and the next call connects', async () => {
    const changing = await standInBroker((attempt) => (attempt === 1 ? 'refuse' : 'accept'));
    const events = producer(changing.address);
    await expect(events.connect()).rejects.toMatchObject(producerRefused);
    // The client goes on, and connects, but the producer has given it up.
    await clientsClosed();
    await events.connect();
    expect(closing).toHaveLength(2);
    await events.close();
    await changing.close();
  }, 15_000);
});
