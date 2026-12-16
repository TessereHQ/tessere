import type { AddressInfo, Socket } from 'node:net';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from '@jest/globals';
import type * as Rhea from 'rhea';
import type { ILogger } from '@tessere/core';
import type { AmqpDelivery, Settlement } from './Consumer';
import { AmqpConsumer, consumedMessage } from './Consumer';
import { readBody } from './Formats';
import { amqpConnection } from './Settings';

// rhea serves a broker of the test's own (NFR-017), which keeps queues,
// hands their messages to receivers as their credit allows, and records how
// each delivery was settled.
const require = createRequire(import.meta.url);
const rhea = require('rhea') as typeof Rhea;

type Logged = { level: string; message: string; details: unknown };

function logger(entries: Logged[]): ILogger {
  const log =
    (level: string) =>
    (message: string, details?: unknown): void => {
      entries.push({ level, message, details });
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

type Sent = { readonly address: string; readonly message: Rhea.Message; readonly delivery: Rhea.Delivery };

type Broker = {
  readonly port: number;
  // How each delivery was settled, in order: its outcome, and what came with it.
  readonly settled: { address: string; outcome: string; detail?: unknown }[];
  readonly sent: Sent[];
  // What it was told, in the order it read it: each outcome, as 'o-1
  // accepted', 'link drained', 'link closed' and 'connection closed'.
  readonly heard: string[];
  readonly queue: (address: string, ...messages: Rhea.Message[]) => void;
  // What the broker holds for an address, not yet sent.
  readonly waiting: (address: string) => number;
  // How many more messages the receivers of an address let it send.
  readonly credit: (address: string) => number;
  // Answers the drains that it has read, when it answers them late.
  readonly answerDrains: () => void;
  // Reads nothing more, as when the network is slow, until it goes on.
  readonly stall: () => void;
  readonly goOn: () => void;
  // Settles a delivery itself, as RabbitMQ does after its consumer timeout.
  readonly takeBack: (sent: Sent) => void;
  // Detaches every link of an address, as when its queue is deleted.
  readonly detach: (address: string) => void;
  // Ends the sessions of an address's links with an error, as RabbitMQ does.
  readonly endSession: (address: string) => void;
  // Ends the session of the next link it attaches, in the same write as its attach.
  readonly endNextAttach: () => void;
  // Refuses an address from now on, as `forbidden`.
  readonly forbid: (address: string) => void;
  // How many connections clients opened.
  readonly connections: () => number;
  // Drops every connection, putting back what wasn't settled.
  readonly drop: () => void;
  readonly close: () => Promise<void>;
};

const brokers: Broker[] = [];
const consumers: AmqpConsumer[] = [];

afterEach(async () => {
  await Promise.all(consumers.splice(0).map((consumer) => consumer.stop()));
  await Promise.all(brokers.splice(0).map((broker) => broker.close()));
});

// An outcome, by its type, as rhea names it.
function outcomeOf(state: unknown): { outcome: string; detail?: unknown } {
  const outcome = (state as { constructor?: { composite_type?: string } } | undefined)?.constructor?.composite_type;
  if (outcome === 'rejected') {
    return { outcome, detail: (state as { error?: { description?: unknown } }).error?.description };
  }
  if (outcome === 'modified') {
    const { delivery_failed, undeliverable_here } = state as {
      delivery_failed?: unknown;
      undeliverable_here?: unknown;
    };
    return { outcome, detail: { delivery_failed, undeliverable_here } };
  }
  return { outcome: outcome ?? 'none' };
}

// A frame the broker reads, as rhea's methods that read one take it.
type Frame = {
  readonly performative: {
    readonly first: number;
    readonly last?: number | null;
    readonly state: unknown;
    readonly drain?: boolean | null;
  };
};

// A broker of queues. `missing` doesn't exist, and `forbidden` ends the
// link's session, as RabbitMQ does for an address that the user has no right
// to. A delivery that isn't settled
// when its link or connection goes is put back at the head of its queue.
// The receiver, sender or delivery of an event, which it has.
function senderOf(context: Rhea.EventContext): Rhea.Sender {
  if (context.sender === undefined) {
    throw new Error('The event has no sender');
  }
  return context.sender;
}

function deliveryOf(context: Rhea.EventContext): Rhea.Delivery {
  if (context.delivery === undefined) {
    throw new Error('The event has no delivery');
  }
  return context.delivery;
}

// It answers a drain before it reads on, as RabbitMQ does, unless it answers
// late, when the test says, or never.
async function broker(drains: 'at once' | 'late' | 'never' = 'at once'): Promise<Broker> {
  const container = rhea.create_container({ id: 'stand-in' });
  const queues = new Map<string, Rhea.Message[]>();
  const senders = new Map<string, Rhea.Sender[]>();
  const settled: Broker['settled'] = [];
  const sent: Sent[] = [];
  const heard: string[] = [];
  const unsettled = new Set<Sent>();
  const forbidden = new Set(['forbidden']);
  let endNext = false;
  // How many messages each link was given: rhea counts a link's credit down
  // only as it writes a transfer, so what it hasn't written yet counts too.
  const given = new Map<Rhea.Sender, number>();
  const room = (sender: Rhea.Sender): number => {
    const { credit, delivery_count } = sender as unknown as { credit: number; delivery_count: number };
    return credit - ((given.get(sender) ?? 0) - delivery_count);
  };
  const addressOf = (sender: Rhea.Sender): string => String((sender.source as { address?: unknown }).address);
  const pump = (address: string): void => {
    const queue = queues.get(address) ?? [];
    for (const sender of senders.get(address) ?? []) {
      for (let message = queue.shift(); message !== undefined; message = queue.shift()) {
        if (!sender.is_open() || room(sender) <= 0) {
          queue.unshift(message);
          break;
        }
        given.set(sender, (given.get(sender) ?? 0) + 1);
        const record: Sent = { address, message, delivery: sender.send(message) };
        sent.push(record);
        unsettled.add(record);
      }
    }
  };
  // The drains that it has read, and answers when the test says.
  const late = new Set<Rhea.Sender>();
  // Answers a drain: sends what waits, as the link's credit allows, after
  // what the outcomes read before it put back, and takes the credit that is
  // left. rhea would do so only after the rest of what was read with it.
  const drain = (sender: Rhea.Sender): void => {
    const link = sender as unknown as { _draining: boolean; delivery_count: number };
    const { connection } = sender as unknown as { connection: { _process(): void } };
    connection._process();
    pump(addressOf(sender));
    connection._process();
    // rhea drops a drain once it reads credit without one, which a late answer takes too.
    link._draining = true;
    sender.set_drained(true);
    connection._process();
    given.set(sender, link.delivery_count);
  };
  // What a link or connection that goes leaves unsettled goes back. Of what
  // was settled before, in the same read, rhea tells only later.
  const giveBack = (gone: (record: Sent) => boolean): void => {
    for (const record of [...unsettled].reverse()) {
      if (gone(record) && !record.delivery.remote_settled) {
        unsettled.delete(record);
        queues.set(record.address, [record.message, ...(queues.get(record.address) ?? [])]);
      }
    }
  };
  // rhea's events don't come in the order of the frames: a close's comes as
  // it is read, and an outcome's after the rest of what was read with it. So
  // the frames are noted as rhea reads them, by methods its typings leave out.
  container.on('connection_open', (context: Rhea.EventContext) => {
    const reader = context.connection as unknown as Record<string, (frame: Frame) => void>;
    const note = (method: string, told: (frame: Frame) => string[]): void => {
      const read = reader[method];
      reader[method] = (frame) => {
        heard.push(...told(frame));
        read?.call(reader, frame);
      };
    };
    note('on_disposition', ({ performative: { first, last, state } }) => {
      const { unwrap_outcome } = rhea.message as unknown as { unwrap_outcome: (state: unknown) => unknown };
      const { outcome } = outcomeOf(unwrap_outcome(state));
      return sent
        .filter(({ delivery }) => delivery.link.connection === context.connection)
        .filter(({ delivery }) => delivery.id >= first && delivery.id <= (last ?? first))
        .map(({ message }) => `${String(message.message_id)} ${outcome}`);
    });
    note('on_flow', ({ performative }) => (performative.drain === true ? ['link drained'] : []));
    note('on_detach', () => ['link closed']);
    note('on_close', () => ['connection closed']);
  });
  container.on('sender_open', (context: Rhea.EventContext) => {
    const sender = senderOf(context);
    const address = addressOf(sender);
    if (address === 'missing') {
      sender.close({ condition: 'amqp:not-found', description: `no queue '${address}' in vhost '/'` });
      return;
    }
    if (forbidden.has(address)) {
      sender.session.close({
        condition: 'amqp:unauthorized-access',
        description: `read access to queue '${address}' in vhost '/' refused`,
      });
      return;
    }
    sender.set_source({ address });
    if (endNext) {
      endNext = false;
      sender.session.close({ condition: 'amqp:internal-error', description: 'the session failed' });
      return;
    }
    senders.set(address, [...(senders.get(address) ?? []), sender]);
  });
  container.on('sendable', (context: Rhea.EventContext) => {
    pump(addressOf(senderOf(context)));
  });
  container.on('sender_draining', (context: Rhea.EventContext) => {
    const sender = senderOf(context);
    if (drains === 'at once') {
      drain(sender);
    } else if (drains === 'late') {
      late.add(sender);
    }
  });
  container.on('settled', (context: Rhea.EventContext) => {
    const delivery = deliveryOf(context);
    const record = [...unsettled].find((item) => item.delivery === delivery);
    if (record !== undefined) {
      unsettled.delete(record);
      settled.push({ address: record.address, ...outcomeOf(delivery.remote_state) });
      const { outcome } = outcomeOf(delivery.remote_state);
      if (outcome === 'released' || outcome === 'modified') {
        queues.set(record.address, [record.message, ...(queues.get(record.address) ?? [])]);
        pump(record.address);
      }
    }
  });
  container.on('sender_close', (context: Rhea.EventContext) => {
    const sender = senderOf(context);
    const address = addressOf(sender);
    senders.set(
      address,
      (senders.get(address) ?? []).filter((other) => other !== sender),
    );
    giveBack((record) => record.delivery.link === sender);
  });
  container.on('disconnected', () => undefined);
  container.on('sender_error', () => undefined);
  let connections = 0;
  container.on('connection_open', () => {
    connections += 1;
  });
  const server = container.listen({ port: 0, host: '127.0.0.1' });
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const made: Broker = {
    port: (server.address() as AddressInfo).port,
    settled,
    sent,
    heard,
    drop: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      senders.clear();
      giveBack(() => true);
    },
    queue: (address, ...messages) => {
      queues.set(address, [...(queues.get(address) ?? []), ...messages]);
      pump(address);
    },
    waiting: (address) => (queues.get(address) ?? []).length,
    credit: (address) => (senders.get(address) ?? []).reduce((sum, sender) => sum + room(sender), 0),
    answerDrains: () => {
      for (const sender of late) {
        drain(sender);
      }
      late.clear();
    },
    stall: () => {
      for (const socket of sockets) {
        socket.pause();
      }
    },
    goOn: () => {
      for (const socket of sockets) {
        socket.resume();
      }
    },
    takeBack: (record) => {
      unsettled.delete(record);
      // rhea's typings leave its outcomes out.
      const outcomes = rhea.message as unknown as { released(): { described(): unknown } };
      record.delivery.update(true, outcomes.released().described());
      queues.set(record.address, [record.message, ...(queues.get(record.address) ?? [])]);
    },
    detach: (address) => {
      for (const sender of senders.get(address) ?? []) {
        sender.close({ condition: 'amqp:resource-deleted', description: `queue '${address}' was deleted` });
      }
    },
    endNextAttach: () => {
      endNext = true;
    },
    forbid: (address) => {
      forbidden.add(address);
    },
    endSession: (address) => {
      const ended = senders.get(address) ?? [];
      senders.delete(address);
      giveBack((record) => ended.includes(record.delivery.link as Rhea.Sender));
      for (const sender of ended) {
        sender.session.close({ condition: 'amqp:unauthorized-access', description: 'access refused' });
      }
    },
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

function consumer(port: number, entries: Logged[] = []): AmqpConsumer {
  const made = new AmqpConsumer({
    connection: amqpConnection({ brokers: `127.0.0.1:${String(port)}` }, "AmqpListener 'orders'"),
    name: 'orders',
    what: "AmqpListener 'orders'",
    logger: logger(entries),
    logFields: { listener: 'orders' },
    timeout: 5_000,
    reconnect: { initial: 20, max: 100 },
  });
  consumers.push(made);
  return made;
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

// The outcomes among what a broker heard.
const outcomesAmong = (heard: readonly string[]): string[] =>
  heard.filter((told) => !told.endsWith(' closed') && !told.endsWith(' drained'));

const order = (id: string): Rhea.Message => ({
  message_id: id,
  body: rhea.message.data_section(Buffer.from(JSON.stringify({ orderId: id }))) as unknown,
});

describe('AmqpConsumer', () => {
  it('reads as many messages ahead as their credit allows, and more once they are settled', async () => {
    const { port, queue, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: '/queues/orders', prefetch: 2 }], { message: (delivery) => got.push(delivery) });
    queue('/queues/orders', order('o-1'), order('o-2'), order('o-3'));
    await until(() => got.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(got.map(({ message }) => message.messageId)).toEqual(['o-1', 'o-2']);
    expect(waiting('/queues/orders')).toBe(1);
    expect(got[0]?.settle('accept')).toBe(true);
    await until(() => got.length === 3);
    expect(got[2]?.message).toMatchObject({ address: '/queues/orders', messageId: 'o-3' });
    expect(readBody(got[2]?.message.body ?? { kind: 'none' }, 'json')).toEqual({ orderId: 'o-3' });
  });

  it('settles each delivery as it is told, once, and the broker acts on it', async () => {
    const { port, queue, settled } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 10 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'), order('o-2'), order('o-3'), order('o-4'));
    await until(() => got.length === 4);
    const [accepted, rejected, released, requeued] = got as [AmqpDelivery, AmqpDelivery, AmqpDelivery, AmqpDelivery];
    accepted.settle('accept');
    rejected.settle('reject', 'its value is not JSON');
    released.settle('release');
    requeued.settle('requeue');
    expect(accepted.settle('reject')).toBe(false);
    await until(() => settled.length === 4);
    expect(settled).toEqual([
      { address: 'orders', outcome: 'accepted' },
      { address: 'orders', outcome: 'rejected', detail: 'its value is not JSON' },
      { address: 'orders', outcome: 'released' },
      { address: 'orders', outcome: 'modified', detail: { delivery_failed: true, undeliverable_here: false } },
    ]);
    // The broker delivers what came back again, in the order it came back.
    await until(() => got.length === 6);
    expect(got.slice(4).map(({ message }) => message.messageId)).toEqual(['o-3', 'o-4']);
  });

  it('fails to start when the broker refuses an address, and closes', async () => {
    const { port } = await broker();
    await expect(
      consumer(port).start(
        [
          { address: 'orders', prefetch: 1 },
          { address: 'missing', prefetch: 1 },
        ],
        { message: () => undefined },
      ),
    ).rejects.toMatchObject({
      code: 'AMQP_NOT_FOUND',
      condition: 'amqp:not-found',
      message: "AmqpListener 'orders' could not read 'missing': no queue 'missing' in vhost '/'",
    });
  });

  it('fails at once to start when the broker ends the session of an address, on the one connection', async () => {
    const { port, connections } = await broker();
    const start = Date.now();
    await expect(
      consumer(port).start(
        [
          { address: 'orders', prefetch: 1 },
          { address: 'forbidden', prefetch: 1 },
        ],
        { message: () => undefined },
      ),
    ).rejects.toMatchObject({
      code: 'AMQP_NOT_AUTHORIZED',
      condition: 'amqp:unauthorized-access',
      message:
        "AmqpListener 'orders' could not read 'forbidden': the broker ended the link's session: read access to queue 'forbidden' in vhost '/' refused",
    });
    // Well before the timeout of 5 seconds.
    expect(Date.now() - start).toBeLessThan(1_000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(connections()).toBe(1);
    // Another consumer reads the address beside it.
    await consumer(port).start([{ address: 'orders', prefetch: 1 }], { message: () => undefined });
  });

  it('attaches the links of a session the broker ends again, on the one connection', async () => {
    const { port, queue, endSession, connections } = await broker();
    const entries: Logged[] = [];
    const orders = consumer(port, entries);
    const got: AmqpDelivery[] = [];
    await orders.start(
      [
        { address: 'orders', prefetch: 1 },
        { address: 'returns', prefetch: 1 },
      ],
      { message: (delivery) => got.push(delivery) },
    );
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    endSession('orders');
    // The delivery went with its link, and comes again on the link attached again.
    await until(() => got[0]?.signal.aborted === true);
    await until(() => got.length === 2);
    expect(got[1]?.message.messageId).toBe('o-1');
    queue('returns', order('r-1'));
    await until(() => got.length === 3);
    expect(got[2]?.message).toMatchObject({ address: 'returns', messageId: 'r-1' });
    expect(entries).toContainEqual({
      level: 'warn',
      message: 'The AMQP broker ended a session, and the links on it',
      details: { listener: 'orders', broker: `127.0.0.1:${String(port)}`, error: 'access refused' },
    });
    expect(entries).toContainEqual(
      expect.objectContaining({
        message: 'The AMQP broker detached a receiver, which is attached again',
        details: expect.objectContaining({
          address: 'returns',
          error: "AmqpListener 'orders' could not read 'returns': the broker ended the link's session: access refused",
        }),
      }),
    );
    expect(connections()).toBe(1);
  });

  it('attaches a link whose attach ended the session on a session of its own, whose end leaves the others', async () => {
    const { port, queue, endSession, forbid, connections } = await broker();
    const entries: Logged[] = [];
    const orders = consumer(port, entries);
    const got: AmqpDelivery[] = [];
    await orders.start(
      [
        { address: 'orders', prefetch: 1 },
        { address: 'returns', prefetch: 1 },
      ],
      { message: (delivery) => got.push(delivery) },
    );
    const detached = (address: string): number =>
      entries.filter(
        ({ message, details }) =>
          message === 'The AMQP broker detached a receiver, which is attached again' &&
          (details as { address?: unknown }).address === address,
      ).length;
    // The user may no longer read returns: its session ends, and the
    // attach again of its link ends the one that orders shares with it.
    forbid('returns');
    endSession('returns');
    await until(() => detached('returns') >= 2);
    const before = detached('orders');
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    // Each attach after it is refused on a session of its own.
    await until(() => detached('returns') >= 6);
    expect(detached('orders')).toBe(before);
    expect(got).toHaveLength(1);
    expect(got[0]?.signal.aborted).toBe(false);
    expect(connections()).toBe(1);
  });

  it('attaches again a link whose session the broker ends right after it attached it, as the consumer starts', async () => {
    const { port, queue, endNextAttach, connections } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    endNextAttach();
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    expect(got[0]?.message.messageId).toBe('o-1');
    expect(connections()).toBe(1);
  });

  it("ends a delivery the broker takes back, as RabbitMQ's consumer timeout does, and takes another", async () => {
    const { port, queue, sent, takeBack } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'), order('o-2'));
    await until(() => got.length === 1);
    const [first] = sent;
    if (first === undefined) {
      throw new Error('The broker sent nothing');
    }
    takeBack(first);
    await until(() => got[0]?.signal.aborted === true);
    expect(got[0]?.settle('accept')).toBe(false);
    // Its credit is back: the broker delivers o-1 again.
    await until(() => got.length === 2);
    expect(got[1]?.message.messageId).toBe('o-1');
  });

  it('ends the deliveries of a lost connection, and reads again once it is restored', async () => {
    const { port, queue, drop } = await broker();
    const entries: Logged[] = [];
    const orders = consumer(port, entries);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    drop();
    await until(() => got[0]?.signal.aborted === true);
    expect(got[0]?.settle('accept')).toBe(false);
    await until(() => got.length === 2);
    expect(got[1]?.message.messageId).toBe('o-1');
    expect(got[1]?.settle('accept')).toBe(true);
    expect(entries.map(({ message }) => message)).toEqual([
      'The connection to the AMQP broker was lost, and is opened again',
      'The connection to the AMQP broker was restored',
    ]);
  });

  it('attaches a link again after the broker detaches it', async () => {
    const { port, queue, detach } = await broker();
    const entries: Logged[] = [];
    const orders = consumer(port, entries);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    detach('orders');
    await until(() => entries.some(({ message }) => message === 'The AMQP broker attached a receiver again'));
    expect(entries[0]).toMatchObject({
      level: 'warn',
      message: 'The AMQP broker detached a receiver, which is attached again',
      details: {
        listener: 'orders',
        address: 'orders',
        error: "AmqpListener 'orders' could not read 'orders': queue 'orders' was deleted",
      },
    });
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
  });

  it('gives no more credit while it is paused, and gives it again once it resumes', async () => {
    const { port, queue, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'), order('o-2'));
    await until(() => got.length === 1);
    orders.pause();
    got[0]?.settle('accept');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([got.length, waiting('orders')]).toEqual([1, 1]);
    orders.resume();
    await until(() => got.length === 2);
  });

  it.each<[string, 'at once' | 'late' | 'never', boolean]>([
    ['has answered before', 'at once', false],
    ['answers before it reads the new credit', 'at once', true],
    ['answers once it has the new credit, and takes that too', 'late', false],
    ['never answers', 'never', false],
  ])(
    'gives the credit that its prefetch leaves once it resumes, when a broker it took credit back from %s',
    async (_, drains, stalls) => {
      const { port, queue, heard, waiting, credit, answerDrains, stall, goOn } = await broker(drains);
      const orders = consumer(port);
      const got: AmqpDelivery[] = [];
      await orders.start([{ address: 'orders', prefetch: 5 }], { message: (delivery) => got.push(delivery) });
      queue('orders', order('o-1'), order('o-2'));
      await until(() => got.length === 2);
      if (stalls) {
        stall();
      }
      orders.pause();
      // Leaves room for one more than when it paused.
      got[0]?.settle('accept');
      await new Promise((resolve) => setTimeout(resolve, 20));
      orders.resume();
      goOn();
      if (drains === 'late') {
        await until(() => credit('orders') === 4);
        answerDrains();
        expect(credit('orders')).toBe(0);
      }
      // All but o-2's.
      await until(() => credit('orders') === 4);
      queue('orders', ...Array.from({ length: 10 }, (__, index) => order(`o-${String(index + 3)}`)));
      await until(() => got.length === 6);
      expect([credit('orders'), waiting('orders')]).toEqual([0, 6]);
      // It goes on reading, and its new credit isn't taken back.
      for (let index = 1; index < 12; index += 1) {
        await until(() => got.length > index);
        got[index]?.settle('accept');
      }
      await until(() => credit('orders') === 5);
      expect(heard.filter((told) => told === 'link drained')).toHaveLength(1);
    },
  );

  it.each<[string, 'drop' | 'detach', boolean]>([
    ['its connection is lost while it is paused', 'drop', false],
    ['its connection is lost after it resumed', 'drop', true],
    ['its link is detached while it is paused', 'detach', false],
    ['its link is detached after it resumed', 'detach', true],
  ])('reads again once it resumes, when %s', async (_, loss, resumed) => {
    const standIn = await broker();
    const { port, queue, heard, waiting, credit, stall, goOn } = standIn;
    const entries: Logged[] = [];
    const orders = consumer(port, entries);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 3 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    if (resumed) {
      // So that the broker hasn't answered when it resumes.
      stall();
    }
    orders.pause();
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (resumed) {
      orders.resume();
    }
    standIn[loss]('orders');
    goOn();
    // Says that the connection, or the link, is back.
    await until(() => entries.some(({ level }) => level === 'info'));
    if (!resumed) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect([got.length, credit('orders'), waiting('orders')]).toEqual([1, 0, 1]);
      orders.resume();
    }
    const drained = heard.filter((told) => told === 'link drained').length;
    // o-1 comes again, and leaves credit for two more.
    await until(() => got.length === 2 && credit('orders') === 2);
    queue('orders', order('o-2'), order('o-3'), order('o-4'));
    await until(() => got.length === 4);
    expect([credit('orders'), waiting('orders')]).toEqual([0, 1]);
    got[1]?.settle('accept');
    await until(() => got.length === 5);
    expect(heard.filter((told) => told === 'link drained')).toHaveLength(drained);
  });

  it('gives back what it holds when it stops, and can start again', async () => {
    const { port, queue, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    await orders.stop();
    await until(() => waiting('orders') === 1);
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    await until(() => got.length === 2);
    expect(got[1]?.message.messageId).toBe('o-1');
  });

  it.each<[Settlement, string, number]>([
    ['accept', 'accepted', 0],
    ['reject', 'rejected', 0],
    ['release', 'released', 1],
    ['requeue', 'modified', 1],
  ])('tells the broker to %s a message before it closes, when it stops at once', async (settlement, outcome, back) => {
    const { port, queue, heard, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 1 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    expect(got[0]?.settle(settlement)).toBe(true);
    await orders.stop();
    expect(heard).toEqual(['link drained', `o-1 ${outcome}`, 'link closed', 'connection closed']);
    expect(waiting('orders')).toBe(back);
  });

  it('sends the outcomes that wait, each its own and in their order, before it closes its links and its connection', async () => {
    const { port, queue, heard, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start(
      [
        { address: 'orders', prefetch: 5 },
        { address: 'returns', prefetch: 3 },
      ],
      { message: (delivery) => got.push(delivery) },
    );
    queue('orders', order('o-1'), order('o-2'), order('o-3'), order('o-4'), order('o-5'));
    queue('returns', order('r-1'), order('r-2'), order('r-3'));
    await until(() => got.length === 8);
    const told: [string, Settlement][] = [
      ['o-1', 'accept'],
      ['o-2', 'reject'],
      ['o-3', 'accept'],
      ['r-1', 'accept'],
      ['r-2', 'release'],
      ['o-4', 'requeue'],
      ['o-5', 'reject'],
    ];
    for (const [id, settlement] of told) {
      expect(got.find(({ message }) => message.messageId === id)?.settle(settlement)).toBe(true);
    }
    await orders.stop();
    expect(heard).toEqual([
      'link drained',
      'link drained',
      'o-1 accepted',
      'o-2 rejected',
      'o-3 accepted',
      'r-1 accepted',
      'r-2 released',
      'o-4 modified',
      'o-5 rejected',
      'link closed',
      'link closed',
      'connection closed',
    ]);
    // r-3 wasn't settled: it goes back with its link.
    expect([waiting('orders'), waiting('returns')]).toEqual([1, 2]);
  });

  it('sends what is settled while it sends the outcomes before it', async () => {
    const { port, queue, heard } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 2 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'), order('o-2'));
    await until(() => got.length === 2);
    got[0]?.settle('reject');
    const stopping = orders.stop();
    expect(got[1]?.settle('accept')).toBe(true);
    await stopping;
    expect(heard).toEqual(['link drained', 'o-1 rejected', 'o-2 accepted', 'link closed', 'connection closed']);
  });

  it('settles nothing once it has closed its links, before the broker has answered or after', async () => {
    const { port, queue, heard, sent, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 2 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'));
    await until(() => got.length === 1);
    // No outcome waits, so the links are closed at once.
    const stopping = orders.stop();
    // The broker sends another before it reads that.
    queue('orders', order('o-2'));
    // As a run does that goes on past the drain timeout.
    expect(got[0]?.settle('accept')).toBe(false);
    expect(got[0]?.signal.aborted).toBe(true);
    await stopping;
    expect(got[0]?.settle('accept')).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(heard).toEqual(['link closed', 'connection closed']);
    // Both went back with their link.
    expect([sent.length, got.length, waiting('orders')]).toEqual([2, 1, 2]);
  });

  it("takes back the broker's credit as it stops, so that what it releases doesn't come again", async () => {
    const { port, queue, sent, heard, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 100 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'), order('o-2'), order('o-3'));
    await until(() => got.length === 3);
    // As a listener that stops with one run in progress, whose broker has
    // credit left, and has just sent another message.
    got[1]?.settle('release');
    got[2]?.settle('release');
    const stopping = orders.stop();
    queue('orders', order('o-4'));
    expect(got[0]?.settle('accept')).toBe(true);
    await stopping;
    await until(() => waiting('orders') === 3);
    expect(sent.map(({ message }) => message.message_id)).toEqual(['o-1', 'o-2', 'o-3', 'o-4']);
    expect(heard[0]).toBe('link drained');
    expect(heard.slice(-2)).toEqual(['link closed', 'connection closed']);
  });

  it("takes back the broker's credit as it pauses, and keeps what it holds until it stops", async () => {
    const { port, queue, sent, heard, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    let paused = false;
    await orders.start([{ address: 'orders', prefetch: 100 }], {
      message: (delivery) => {
        got.push(delivery);
        if (paused) {
          delivery.settle('release');
        }
      },
    });
    queue('orders', order('o-1'), order('o-2'), order('o-3'));
    await until(() => got.length === 3);
    // As a listener does that stops with one run in progress.
    paused = true;
    orders.pause();
    // The broker sends another before it reads that.
    queue('orders', order('o-4'));
    got[1]?.settle('release');
    got[2]?.settle('release');
    await until(() => outcomesAmong(heard).length >= 3);
    expect(got[0]?.settle('accept')).toBe(true);
    await orders.stop();
    expect(heard).toEqual([
      'link drained',
      'o-2 released',
      'o-3 released',
      'o-4 released',
      'o-1 accepted',
      'link closed',
      'connection closed',
    ]);
    expect(sent.map(({ message }) => message.message_id)).toEqual(['o-1', 'o-2', 'o-3', 'o-4']);
    expect(waiting('orders')).toBe(3);
  });

  it('releases what still comes while it stops, and ends, when the broker keeps its credit', async () => {
    const { port, queue, sent, heard, waiting } = await broker('never');
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 100 }], { message: (delivery) => got.push(delivery) });
    // The broker has credit left for as many again, and gives back at once what it is given back.
    queue('orders', ...Array.from({ length: 50 }, (_, index) => order(`o-${String(index)}`)));
    await until(() => got.length === 50);
    for (const delivery of got) {
      delivery.settle('release');
    }
    const start = Date.now();
    await orders.stop();
    // Without waiting for an answer to its drain.
    expect(Date.now() - start).toBeLessThan(2_000);
    await until(() => waiting('orders') === 50);
    expect(got).toHaveLength(50);
    expect(sent.length).toBeGreaterThan(50);
    expect(sent.length).toBeLessThanOrEqual(100);
    expect(heard[0]).toBe('link drained');
    expect(heard.slice(-2)).toEqual(['link closed', 'connection closed']);
    expect(outcomesAmong(heard).every((told) => told.endsWith(' released'))).toBe(true);
  });

  it('stops when its connection is lost as it stops, and drops the outcomes the broker had not read', async () => {
    const { port, queue, drop, heard, waiting } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 50 }], { message: (delivery) => got.push(delivery) });
    queue('orders', ...Array.from({ length: 50 }, (_, index) => order(`o-${String(index)}`)));
    await until(() => got.length === 50);
    for (const delivery of got) {
      delivery.settle('reject');
    }
    const start = Date.now();
    const stopping = orders.stop();
    drop();
    await stopping;
    // Without waiting for an answer of a broker that is gone.
    expect(Date.now() - start).toBeLessThan(2_000);
    // It may have connected again by then, and closed that connection.
    expect(outcomesAmong(heard)).toEqual([]);
    expect(waiting('orders')).toBe(50);
  });

  it('stops while its connection is made again, and when it never had one', async () => {
    const { port, queue, drop, heard } = await broker();
    const orders = consumer(port);
    const got: AmqpDelivery[] = [];
    await orders.start([{ address: 'orders', prefetch: 2 }], { message: (delivery) => got.push(delivery) });
    queue('orders', order('o-1'), order('o-2'));
    await until(() => got.length === 2);
    drop();
    expect(got[0]?.settle('reject')).toBe(true);
    await until(() => got[0]?.signal.aborted === true);
    expect(got[1]?.settle('accept')).toBe(false);
    await orders.stop();
    expect(outcomesAmong(heard)).toEqual([]);
    await consumer(port).stop();
  });
});

describe('consumedMessage', () => {
  it("gives a message's properties and annotations as a script reads them", () => {
    const created = new Date('2026-11-30T10:00:00.000Z');
    expect(
      consumedMessage('/queues/orders', {
        message_id: 42,
        correlation_id: rhea.string_to_uuid('6ba7b810-9dad-11d1-80b4-00c04fd430c8'),
        user_id: Buffer.from('shop'),
        subject: 'OrderPlaced',
        reply_to: '/queues/replies',
        to: '/exchanges/shop/order.placed',
        content_type: 'application/json',
        creation_time: created,
        application_properties: { count: 2, when: created },
        message_annotations: { 'x-routing-key': 'order.placed' },
        durable: true,
        priority: 9,
        delivery_count: 3,
        body: rhea.message.data_sections([Buffer.from('{"a"'), Buffer.from(':1}')]) as unknown,
      }),
    ).toEqual({
      address: '/queues/orders',
      body: { kind: 'data', bytes: new Uint8Array(Buffer.from('{"a":1}')) },
      messageId: '42',
      correlationId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
      subject: 'OrderPlaced',
      replyTo: '/queues/replies',
      to: '/exchanges/shop/order.placed',
      contentType: 'application/json',
      creationTime: created.getTime(),
      properties: { count: 2, when: '2026-11-30T10:00:00.000Z' },
      annotations: { 'x-routing-key': 'order.placed' },
      durable: true,
      priority: 9,
      deliveryCount: 3,
      size: 7,
    });
  });

  it('reads bodies of every kind, and gives defaults for what a message leaves out', () => {
    expect(consumedMessage('q', { body: 'hello' })).toMatchObject({
      body: { kind: 'value', value: 'hello' },
      messageId: null,
      creationTime: null,
      properties: {},
      annotations: {},
      durable: false,
      priority: 4,
      deliveryCount: 0,
      size: undefined,
    });
    expect(consumedMessage('q', { body: rhea.message.sequence_section([1, 2]) as unknown }).body).toEqual({
      kind: 'sequence',
      values: [[1, 2]],
    });
    expect(consumedMessage('q', { body: null }).body).toEqual({ kind: 'none' });
    expect(consumedMessage('q', {}).body).toEqual({ kind: 'none' });
    expect(consumedMessage('q', undefined).body).toEqual({ kind: 'none' });
    expect(consumedMessage('q', { message_id: Buffer.from([1, 2, 3]), creation_time: 5 })).toMatchObject({
      messageId: 'AQID',
      creationTime: 5,
    });
  });
});
