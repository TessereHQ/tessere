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
// SASL_AUTHENTICATION_FAILED, as Kafka does, for PLAIN and SCRAM alike.

const API_VERSIONS = 18;
const SASL_HANDSHAKE = 17;
const SASL_AUTHENTICATE = 36;
const SASL_AUTHENTICATION_FAILED = 58;
// The requests it answers, with their versions.
const APIS = [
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

// The body of the answer to a request, or undefined for one it doesn't know.
function answer(key: number, version: number, mechanisms: readonly string[]): Buffer | undefined {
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
      return Buffer.concat([int16(0), int32(mechanisms.length), ...mechanisms.map(text)]);
    case SASL_AUTHENTICATE:
      return Buffer.concat([
        int16(SASL_AUTHENTICATION_FAILED),
        text('Authentication failed: Invalid username or password'),
        int32(0),
        // The session's lifetime, from version 1.
        ...(version >= 1 ? [Buffer.alloc(8)] : []),
      ]);
    default:
      return undefined;
  }
}

type Broker = { readonly address: string; readonly asked: number[]; close(): Promise<void> };

async function refusingBroker(): Promise<Broker> {
  const asked: number[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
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
        const body = answer(key, request.readInt16BE(2), ['PLAIN', 'SCRAM-SHA-256', 'SCRAM-SHA-512']);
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
  const producing = Producer.prototype as { connect: (this: Confluent.Producer, ...args: unknown[]) => unknown };
  const { connect } = producing;
  producing.connect = function (...args) {
    const closed = once(this, 'disconnected');
    closing.push(() => closed);
    return connect.apply(this, args);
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
  broker = await refusingBroker();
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
const TIMEOUT = 3_000;
// Long enough for a refusal on a busy machine.
const AT_ONCE = 1_500;

describe('a password that Kafka refuses', () => {
  it.each(mechanisms)(
    'with %s, stops the producer from connecting at once',
    async (sasl) => {
      const what = "KafkaConnector 'events'";
      const events = new KafkaProducer({
        connection: kafkaConnection({ brokers: broker.address, sasl, user: 'shop', password: 'wrong' }, what),
        clientId: 'events',
        timeout: TIMEOUT,
        logger,
        what,
        logFields: { connector: 'events' },
      });
      const before = Date.now();
      await expect(events.connect()).rejects.toMatchObject({
        code: 'KAFKA_AUTHENTICATION',
        kafkaError: '_AUTHENTICATION',
        message:
          "KafkaConnector 'events' could not connect to Kafka: SASL authentication error: " +
          'Authentication failed: Invalid username or password',
      });
      expect(Date.now() - before).toBeLessThan(AT_ONCE);
      expect(broker.asked).toContain(SASL_AUTHENTICATE);
      await events.close();
    },
    15_000,
  );

  it.each(mechanisms)(
    'with %s, stops the consumer from starting at once',
    async (sasl) => {
      const what = "KafkaListener 'orders'";
      const member = new KafkaConsumer({
        connection: kafkaConnection({ brokers: broker.address, sasl, user: 'shop', password: 'wrong' }, what),
        clientId: 'orders',
        groupId: 'orders',
        logger,
        what,
        logFields: { listener: 'orders' },
        // So that the attempt it leaves behind ends soon.
        properties: { 'socket.connection.setup.timeout.ms': 1_000 },
      });
      const before = Date.now();
      await expect(
        member.start(['orders'], {
          message: () => undefined,
          assigned: () => undefined,
          revoked: () => Promise.resolve(),
        }),
      ).rejects.toMatchObject({
        code: 'KAFKA_AUTHENTICATION',
        kafkaError: '_AUTHENTICATION',
        message:
          "KafkaListener 'orders' could not connect to Kafka: SASL authentication error: " +
          'Authentication failed: Invalid username or password',
      });
      expect(Date.now() - before).toBeLessThan(AT_ONCE);
      await member.stop();
    },
    15_000,
  );
});
