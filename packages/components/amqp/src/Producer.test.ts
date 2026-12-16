import type { AddressInfo, Socket } from 'node:net';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from '@jest/globals';
import type * as Rhea from 'rhea';
import type { ILogger } from '@tessere/core';
import { writeBody } from './Formats';
import type { OutgoingMessage } from './Producer';
import { AmqpProducer } from './Producer';
import { amqpConnection } from './Settings';

// rhea serves a broker of the test's own (NFR-017), which takes the
// messages sent to it, and answers as the test asks, by address.
const require = createRequire(import.meta.url);
const rhea = require('rhea') as typeof Rhea;

const quiet = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
} as unknown as ILogger;

type Received = { readonly address: string; readonly message: Record<string, unknown> };

type Broker = {
  readonly port: number;
  readonly received: Received[];
  // The links clients attached, and those they detached, by address.
  readonly attached: string[];
  readonly detached: string[];
  // Credit given to the links of an address that gets none at first.
  readonly give: (address: string, credit: number) => void;
  // Settles what an address kept unsettled.
  readonly settle: (address: string) => void;
  // How many messages of an address it keeps unsettled.
  readonly held: (address: string) => number;
  readonly sockets: Set<Socket>;
  // How many connections clients opened.
  readonly connections: () => number;
  readonly close: () => Promise<void>;
};

const brokers: Broker[] = [];
const producers: AmqpProducer[] = [];

afterEach(async () => {
  await Promise.all(producers.splice(0).map((producer) => producer.close()));
  await Promise.all(brokers.splice(0).map((broker) => broker.close()));
});

// A broker that takes every message, but those of a few addresses:
// `missing` doesn't exist, `forbidden` ends the link's session, as RabbitMQ
// does for an address that the user has no right to, `full` rejects, `nowhere` releases, `odd`
// modifies, `silent` never settles, `deaf` never settles nor answers a
// detach, and `stingy` gives no credit until the test gives it.
// The receiver, sender or delivery of an event, which it has.
function receiverOf(context: Rhea.EventContext): Rhea.Receiver {
  if (context.receiver === undefined) {
    throw new Error('The event has no receiver');
  }
  return context.receiver;
}

function deliveryOf(context: Rhea.EventContext): Rhea.Delivery {
  if (context.delivery === undefined) {
    throw new Error('The event has no delivery');
  }
  return context.delivery;
}

async function broker(): Promise<Broker> {
  // Without rhea's own credit and acceptance: the test gives them.
  const container = rhea.create_container({ id: 'stand-in', credit_window: 0, autoaccept: false });
  const received: Received[] = [];
  const attached: string[] = [];
  const detached: string[] = [];
  const receivers = new Map<string, Rhea.Receiver[]>();
  const unsettled = new Map<string, Rhea.Delivery[]>();
  container.on('receiver_open', (context: Rhea.EventContext) => {
    const receiver = receiverOf(context);
    const address = String((receiver.target as { address?: unknown }).address);
    if (address === 'missing') {
      receiver.close({ condition: 'amqp:not-found', description: `no exchange '${address}'` });
      return;
    }
    if (address === 'forbidden') {
      context.session?.close({ condition: 'amqp:unauthorized-access', description: `access to '${address}' refused` });
      return;
    }
    receiver.set_target({ address });
    if (address === 'deaf') {
      // rhea answers a detach by closing the link: this one stays open.
      Object.assign(receiver, { close: () => receiver });
    }
    attached.push(address);
    receivers.set(address, [...(receivers.get(address) ?? []), receiver]);
    if (address !== 'stingy') {
      receiver.add_credit(100);
    }
  });
  container.on('receiver_close', (context: Rhea.EventContext) => {
    detached.push(String((context.receiver?.target as { address?: unknown } | undefined)?.address));
  });
  container.on('message', (context: Rhea.EventContext) => {
    const receiver = receiverOf(context);
    const delivery = deliveryOf(context);
    const address = String((receiver.target as { address?: unknown }).address);
    received.push({ address, message: context.message as unknown as Record<string, unknown> });
    if (address === 'full') {
      delivery.reject({ condition: 'amqp:resource-limit-exceeded', description: 'the queue is full' });
    } else if (address === 'nowhere') {
      delivery.release();
    } else if (address === 'odd') {
      delivery.modified({ delivery_failed: true });
    } else if (address === 'silent' || address === 'flaky' || address === 'deaf') {
      unsettled.set(address, [...(unsettled.get(address) ?? []), delivery]);
    } else {
      delivery.accept();
    }
  });
  container.on('disconnected', () => undefined);
  let connections = 0;
  container.on('connection_open', () => {
    connections += 1;
  });
  const server = container.listen({ port: 0, host: '127.0.0.1' });
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    // Or each new link waits 40 ms, for TCP to join its small packets.
    socket.setNoDelay(true);
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const made: Broker = {
    port: (server.address() as AddressInfo).port,
    received,
    attached,
    detached,
    sockets,
    give: (address, credit) => {
      for (const receiver of receivers.get(address) ?? []) {
        receiver.add_credit(credit);
      }
    },
    settle: (address) => {
      for (const delivery of unsettled.get(address) ?? []) {
        delivery.accept();
      }
      unsettled.delete(address);
    },
    held: (address) => unsettled.get(address)?.length ?? 0,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => {
          resolve();
        });
      }),
  };
  brokers.push(made);
  return made;
}

function producer(port: number, timeout = 5_000): AmqpProducer {
  const made = new AmqpProducer({
    connection: amqpConnection({ brokers: `127.0.0.1:${String(port)}` }, "AmqpConnector 'events'"),
    name: 'events',
    what: "AmqpConnector 'events'",
    logger: quiet,
    logFields: { connector: 'events' },
    timeout,
    reconnect: { initial: 20, max: 100 },
  });
  producers.push(made);
  return made;
}

function message(value: unknown, overrides: Partial<OutgoingMessage> = {}): OutgoingMessage {
  const { bytes, contentType } = writeBody(value, 'json', 'value');
  return { body: bytes, contentType, messageId: 'm-1', properties: [], annotations: [], durable: true, ...overrides };
}

async function until(condition: () => boolean, timeout = 5_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) {
      throw new Error('The condition never held');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const text = (body: unknown): string => {
  const content = (body as { content: Uint8Array }).content;
  return Buffer.from(content).toString();
};

describe('AmqpProducer', () => {
  it('sends a message as a data section, with its properties, and resolves once the broker accepts it', async () => {
    const { port, received } = await broker();
    const events = producer(port);
    await events.connect();
    await events.send('/queues/orders', [
      message(
        { orderId: 'o-1' },
        {
          messageId: 'm-7',
          correlationId: 'c-1',
          subject: 'OrderPlaced',
          replyTo: '/queues/replies',
          properties: [
            ['type', 'order'],
            ['count', 3],
            ['ratio', 0.5],
            ['rush', true],
          ],
          annotations: [['x-opt-delivery-delay', 250]],
          priority: 7,
          ttl: 60_000,
        },
      ),
    ]);
    expect(received).toHaveLength(1);
    const [{ address, message: sent }] = received as [Received];
    expect(address).toBe('/queues/orders');
    expect(text(sent.body)).toBe('{"orderId":"o-1"}');
    expect((sent.body as { typecode: number }).typecode).toBe(0x75);
    expect(sent).toMatchObject({
      message_id: 'm-7',
      correlation_id: 'c-1',
      subject: 'OrderPlaced',
      reply_to: '/queues/replies',
      content_type: 'application/json',
      durable: true,
      priority: 7,
      ttl: 60_000,
      application_properties: { type: 'order', count: 3, ratio: 0.5, rush: true },
      message_annotations: { 'x-opt-delivery-delay': 250 },
    });
    expect(Object.prototype.toString.call(sent.creation_time)).toBe('[object Date]');
  });

  it('sends several messages at once, in order, on one link for the address', async () => {
    const { port, received, attached } = await broker();
    const events = producer(port);
    await events.send('/exchanges/shop/order.placed', [
      message({ n: 1 }, { messageId: 'm-1' }),
      message({ n: 2 }, { messageId: 'm-2' }),
    ]);
    await events.send('/exchanges/shop/order.placed', [message({ n: 3 }, { messageId: 'm-3' })]);
    expect(received.map(({ message: sent }) => sent.message_id)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(attached).toEqual(['/exchanges/shop/order.placed']);
  });

  it.each([
    ['full', 'AMQP_REJECTED', 'the broker rejected the message: the queue is full'],
    ['nowhere', 'AMQP_RELEASED', "the broker didn't take the message: it routed it to no queue, or released it"],
    ['odd', 'AMQP_RELEASED', "the broker didn't take the message"],
  ])('fails when the broker settles a message to %s otherwise', async (address, code, reason) => {
    const { port } = await broker();
    await expect(producer(port).send(address, [message({ n: 1 })])).rejects.toMatchObject({
      code,
      message: `AmqpConnector 'events' could not send to '${address}': ${reason}`,
    });
  });

  it("gives the broker's condition for a message it rejects", async () => {
    const { port } = await broker();
    await expect(producer(port).send('full', [message({ n: 1 })])).rejects.toMatchObject({
      condition: 'amqp:resource-limit-exceeded',
    });
  });

  it('says how many messages the broker accepted when it refused one of them', async () => {
    const { port } = await broker();
    const events = producer(port);
    // The broker rejects every message to full: none was accepted.
    await expect(events.send('full', [message({ n: 1 }), message({ n: 2 })])).rejects.toThrow(
      /\. The broker accepted 0 of the 2 messages$/,
    );
  });

  it('fails for an address the broker refuses, and attaches to it again on the next send', async () => {
    const { port, received } = await broker();
    const events = producer(port);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(events.send('missing', [message({ n: 1 })])).rejects.toMatchObject({
        code: 'AMQP_NOT_FOUND',
        condition: 'amqp:not-found',
        message: "AmqpConnector 'events' could not send to 'missing': no exchange 'missing'",
      });
    }
    expect(received).toEqual([]);
  });

  it('fails at once for an address whose session the broker ends, on the one connection, and sends to others', async () => {
    const { port, received, connections } = await broker();
    const events = producer(port);
    await events.send('/queues/orders', [message({ n: 1 })]);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const start = Date.now();
      await expect(events.send('forbidden', [message({ n: 2 })])).rejects.toMatchObject({
        code: 'AMQP_NOT_AUTHORIZED',
        condition: 'amqp:unauthorized-access',
        message:
          "AmqpConnector 'events' could not send to 'forbidden': the broker ended the link's session: access to 'forbidden' refused",
      });
      // Well before the timeout of 5 seconds.
      expect(Date.now() - start).toBeLessThan(1_000);
    }
    // The link to orders ended with the session: it is attached again.
    await events.send('/queues/orders', [message({ n: 3 })]);
    await events.send('/queues/other', [message({ n: 4 })]);
    expect(received.map(({ address }) => address)).toEqual(['/queues/orders', '/queues/orders', '/queues/other']);
    expect(connections()).toBe(1);
  });

  it('attaches the link to an address whose attach ended the session on a session of its own, whose end fails no other send', async () => {
    const { port, received, settle, connections } = await broker();
    const events = producer(port);
    await expect(events.send('forbidden', [message({ n: 1 })])).rejects.toMatchObject({ code: 'AMQP_NOT_AUTHORIZED' });
    const sending = events.send('silent', [message({ n: 2 })]).then(
      () => 'sent',
      (error: unknown) => error,
    );
    await until(() => received.length === 1);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(events.send('forbidden', [message({ n: 3 })])).rejects.toMatchObject({
        code: 'AMQP_NOT_AUTHORIZED',
        message:
          "AmqpConnector 'events' could not send to 'forbidden': the broker ended the link's session: access to 'forbidden' refused",
      });
    }
    settle('silent');
    expect(await sending).toBe('sent');
    expect(connections()).toBe(1);
  });

  it('fails the sends on links whose session the broker ends, those in flight with an outcome not known', async () => {
    const { port, received, attached, connections } = await broker();
    const events = producer(port);
    const sending = events.send('silent', [message({ n: 1 })]);
    const waiting = events.send('stingy', [message({ n: 2 })]);
    await until(() => received.length === 1 && attached.includes('stingy'));
    await expect(events.send('forbidden', [message({ n: 3 })])).rejects.toMatchObject({ code: 'AMQP_NOT_AUTHORIZED' });
    await expect(sending).rejects.toMatchObject({
      code: 'AMQP_CONNECTION',
      message:
        "AmqpConnector 'events' could not send to 'silent': the link's session ended before the broker settled the message: whether it has it is not known",
    });
    await expect(waiting).rejects.toMatchObject({
      code: 'AMQP_CONNECTION',
      message: "AmqpConnector 'events' could not send to 'stingy': the broker ended the link's session",
    });
    await events.send('/queues/orders', [message({ n: 4 })]);
    expect(connections()).toBe(1);
  });

  it('fails at once a send whose link the broker attached just before it ended the session', async () => {
    const { port } = await broker();
    const events = producer(port);
    await events.connect();
    // Both attaches go in one write; the broker attaches the first link, and
    // ends the session for the second, and both answers come in one read.
    const allowed = events.send('/queues/good', [message({ n: 1 })]);
    const refused = events.send('forbidden', [message({ n: 2 })]);
    const start = Date.now();
    const results = await Promise.allSettled([allowed, refused]);
    expect(Date.now() - start).toBeLessThan(1_000);
    expect(results).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ code: 'AMQP_CONNECTION' }) },
      { status: 'rejected', reason: expect.objectContaining({ code: 'AMQP_NOT_AUTHORIZED' }) },
    ]);
    await events.send('/queues/good', [message({ n: 3 })]);
  });

  it.each([
    ['its session ends', 'AMQP_NOT_AUTHORIZED', "the link's session ended"],
    ['the connection is lost', 'AMQP_CONNECTION', 'the connection was lost'],
  ])(
    'fails the sends in flight on a link detached for the limit, which the broker never answered, when %s',
    async (_, code, why) => {
      const { port, received, sockets } = await broker();
      const events = producer(port);
      const sending = events.send('deaf', [message({ n: 0 })]);
      await until(() => received.length === 1);
      for (let index = 1; index <= 100; index += 1) {
        await events.send(`/queues/q-${String(index)}`, [message({ index })]);
      }
      const start = Date.now();
      if (code === 'AMQP_NOT_AUTHORIZED') {
        await expect(events.send('forbidden', [message({ n: 1 })])).rejects.toMatchObject({ code });
      } else {
        for (const socket of sockets) {
          socket.destroy();
        }
      }
      await expect(sending).rejects.toMatchObject({
        code: 'AMQP_CONNECTION',
        message: `AmqpConnector 'events' could not send to 'deaf': ${why} before the broker settled the message: whether it has it is not known`,
      });
      expect(Date.now() - start).toBeLessThan(1_000);
    },
  );

  it('waits for credit to send, and fails when the broker gives none in time', async () => {
    const { port, received, give } = await broker();
    const events = producer(port, 300);
    await expect(events.send('stingy', [message({ n: 1 })])).rejects.toMatchObject({
      code: 'AMQP_TIMEOUT',
      message: "AmqpConnector 'events' could not send to 'stingy': the broker gave no credit to send in time",
    });
    const patient = producer(port);
    const sending = patient.send('stingy', [message({ n: 2 })]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toEqual([]);
    give('stingy', 1);
    await sending;
    expect(received).toHaveLength(1);
  });

  it("fails when the broker doesn't settle a message in time, whose outcome isn't known", async () => {
    const { port } = await broker();
    await expect(producer(port, 300).send('silent', [message({ n: 1 })])).rejects.toMatchObject({
      code: 'AMQP_TIMEOUT',
      message:
        "AmqpConnector 'events' could not send to 'silent': the broker didn't settle the message in time: whether it has it is not known",
    });
  });

  it('fails the sends in flight when the connection is lost, and sends again once it is restored', async () => {
    const { port, received, sockets } = await broker();
    const events = producer(port);
    const sending = events.send('flaky', [message({ n: 1 })]);
    await until(() => received.length === 1);
    for (const socket of sockets) {
      socket.destroy();
    }
    await expect(sending).rejects.toMatchObject({
      code: 'AMQP_CONNECTION',
      message:
        "AmqpConnector 'events' could not send to 'flaky': the connection was lost before the broker settled the message: whether it has it is not known",
    });
    await events.send('/queues/orders', [message({ n: 2 })]);
    expect(received.map(({ address }) => address)).toEqual(['flaky', '/queues/orders']);
  });

  it('keeps a link for each of 100 addresses at most, and detaches the least used', async () => {
    const { port, attached, detached } = await broker();
    const events = producer(port);
    for (let index = 0; index <= 100; index += 1) {
      await events.send(`/queues/q-${String(index)}`, [message({ index })]);
    }
    expect(attached).toHaveLength(101);
    await until(() => detached.length === 1);
    expect(detached).toEqual(['/queues/q-0']);
  });

  it('closes, and sends nothing after it', async () => {
    const { port } = await broker();
    const events = producer(port);
    await events.send('/queues/orders', [message({ n: 1 })]);
    await events.close();
    await expect(events.send('/queues/orders', [message({ n: 2 })])).rejects.toMatchObject({
      code: 'AMQP_CONNECTION',
      message: "AmqpConnector 'events' is closed, and sends nothing",
    });
    // Closing what never connected does nothing.
    await producer(port).close();
  });

  it('waits, when it closes, for the outcome of what it is sending', async () => {
    const { port, settle, held } = await broker();
    const events = producer(port);
    const sent = events.send('silent', [message({ n: 1 })]);
    await until(() => held('silent') === 1);
    let closed = false;
    const closing = events.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(false);
    settle('silent');
    await expect(sent).resolves.toBeUndefined();
    await closing;
  });
});
