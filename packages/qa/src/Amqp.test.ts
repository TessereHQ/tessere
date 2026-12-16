import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type * as Rhea from 'rhea';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The AMQP listener and connector end to end (NFR-019), on a broker of the
// test's own, which rhea serves: it routes what is sent to the exchange
// /exchanges/shop/order.placed to the queue /queues/shop.orders, as a
// RabbitMQ binding would, keeps what is sent to /queues/shop.receipts, and
// records how each delivery is settled. A script of the test's own posts an
// order over HTTP, which its connector sends to the exchange. Its listener
// reads the order from the queue and runs a workflow, which sends a receipt,
// and rejects an order it can't take, which the broker would dead-letter.

const require = createRequire(import.meta.url);
const rhea = require('rhea') as typeof Rhea;

const SCRIPT = `Service
  name = "Orders on AMQP"

  Config
    port = %env(PORT)%
    brokers = %env(AMQP_BROKERS)%

  AmqpConnector(events)
    Config
      brokers = {{ config.brokers }}

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(place)
        method = "POST"
        path = "/orders"

        Handlers
          Handler
            Workflow(@place)
              params
                orderId = {{ request.body?.orderId }}
                total = {{ request.body?.total }}

            Responders
              Responder
                statusCode = 202
                body = {{ workflow }}

  AmqpListener(fulfilment)
    Config
      brokers = {{ config.brokers }}
      prefetch = 2

    Routes
      Route(placed)
        address = "/queues/shop.orders"
        condition = {{ message.subject === "OrderPlaced" }}
        onFailure = "reject"
        retryCount = 0

        Workflow(@receipt)
          params
            orderId = {{ message.value.orderId }}
            total = {{ message.value.total }}

  Workflow(place)
    Params
      orderId: string
      total: number

    Result
      messageId: string

      resolver = {{ ({ messageId: state.sent.messageId }) }}

    Steps
      ConnectorStep(sent)
        connector = @events
        options
          address = "/exchanges/shop/order.placed"
          subject = "OrderPlaced"
          messageId = {{ params.orderId }}
          value
            orderId = {{ params.orderId }}
            total = {{ params.total }}

  Workflow(receipt)
    Params
      orderId: string
      total: number
        minimum = 0

    Result
      messageId: string

      resolver = {{ ({ messageId: state.receipt.messageId }) }}

    Steps
      ConnectorStep(receipt)
        connector = @events
        options
          address = "/queues/shop.receipts"
          correlationId = {{ params.orderId }}
          value
            orderId = {{ params.orderId }}
            total = {{ params.total }}
`;

type Stored = { readonly message: Record<string, unknown> };

// A broker of queues, with one binding.
type Broker = {
  readonly port: number;
  readonly receipts: Stored[];
  readonly settled: { messageId: unknown; outcome: string; description?: unknown }[];
  readonly close: () => Promise<void>;
};

// The receiver, sender or delivery of an event, which it has.
function receiverOf(context: Rhea.EventContext): Rhea.Receiver {
  if (context.receiver === undefined) {
    throw new Error('The event has no receiver');
  }
  return context.receiver;
}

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

async function broker(): Promise<Broker> {
  const container = rhea.create_container({ id: 'stand-in', credit_window: 0, autoaccept: false });
  const orders: Rhea.Message[] = [];
  const receipts: Stored[] = [];
  const settled: Broker['settled'] = [];
  const consumers: Rhea.Sender[] = [];
  const sent = new Map<Rhea.Delivery, Rhea.Message>();
  const pump = (): void => {
    for (const sender of consumers) {
      for (let message = orders.shift(); message !== undefined; message = orders.shift()) {
        if (!sender.sendable()) {
          orders.unshift(message);
          break;
        }
        sent.set(sender.send(message), message);
      }
    }
  };
  container.on('receiver_open', (context: Rhea.EventContext) => {
    const receiver = receiverOf(context);
    const address = String((receiver.target as { address?: unknown }).address);
    receiver.set_target({ address });
    receiver.add_credit(100);
  });
  container.on('message', (context: Rhea.EventContext) => {
    const receiver = receiverOf(context);
    const address = String((receiver.target as { address?: unknown }).address);
    if (address === '/exchanges/shop/order.placed' && context.message !== undefined) {
      orders.push(context.message);
      pump();
    } else {
      receipts.push({ message: context.message as unknown as Record<string, unknown> });
    }
    context.delivery?.accept();
    receiver.add_credit(1);
  });
  container.on('sender_open', (context: Rhea.EventContext) => {
    const sender = senderOf(context);
    sender.set_source({ address: String((sender.source as { address?: unknown }).address) });
    consumers.push(sender);
  });
  container.on('sendable', () => {
    pump();
  });
  container.on('settled', (context: Rhea.EventContext) => {
    const delivery = deliveryOf(context);
    const message = sent.get(delivery);
    if (message === undefined) {
      return;
    }
    const state = delivery.remote_state as {
      constructor?: { composite_type?: string };
      error?: { description?: unknown };
    };
    settled.push({
      messageId: (message as unknown as { message_id?: unknown }).message_id,
      outcome: state.constructor?.composite_type ?? 'none',
      ...(state.error === undefined ? {} : { description: state.error.description }),
    });
  });
  container.on('disconnected', () => undefined);
  const server = container.listen({ port: 0, host: '127.0.0.1' });
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    receipts,
    settled,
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
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

async function until(condition: () => boolean, timeout = 10_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) {
      throw new Error('The condition never held');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

let dir: string;
let stand: Broker;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tessere-amqp-'));
  stand = await broker();
});

afterAll(async () => {
  await stand.close();
  await rm(dir, { recursive: true, force: true });
});

describe('an AMQP listener and connector', () => {
  it('turn an order posted over HTTP into a receipt on another queue, and reject an order they can not take', async () => {
    const file = join(dir, 'index.tess');
    await writeFile(file, SCRIPT);
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', PORT: String(port), AMQP_BROKERS: `127.0.0.1:${String(stand.port)}` },
      });
      try {
        expect((await runtime.start(file)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });
    try {
      const post = async (body: unknown) => {
        const response = await fetch(`http://127.0.0.1:${String(port)}/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json()) as Record<string, unknown> };
      };
      expect(await post({ orderId: 'o-1', total: 34 })).toEqual({ status: 202, body: { messageId: 'o-1' } });
      expect((await post({ orderId: 'o-2', total: -1 })).status).toBe(202);
      await until(() => stand.settled.length === 2);
    } finally {
      await runtime.close();
    }

    expect(stand.receipts).toHaveLength(1);
    const [receipt] = stand.receipts as [Stored];
    const body = receipt.message.body as { content: Uint8Array };
    expect(JSON.parse(Buffer.from(body.content).toString())).toEqual({ orderId: 'o-1', total: 34 });
    expect(receipt.message).toMatchObject({ correlation_id: 'o-1', content_type: 'application/json', durable: true });
    expect(stand.settled).toEqual(
      expect.arrayContaining([
        { messageId: 'o-1', outcome: 'accepted' },
        expect.objectContaining({
          messageId: 'o-2',
          outcome: 'rejected',
          description: expect.stringMatching(/^parameters: /) as unknown,
        }),
      ]),
    );
  }, 60_000);
});

// A route's retryCount counts the retries of reject and skip only, which its
// manifest says (CORE-018), so that validating a script reports it with
// retry or requeue (DSL-138), before the service fails to start. requeue
// ignores the delays, which have defaults, and a script may still give them.
describe("an AMQP listener's route", () => {
  const ROUTE = '        onFailure = "reject"\n        retryCount = 0\n';
  const env = { PORT: '8080', AMQP_BROKERS: '127.0.0.1:5672' };

  const validated = async (route: string) => {
    if (!SCRIPT.includes(ROUTE)) {
      throw new Error("The script's route changed");
    }
    const file = join(dir, 'route.tess');
    await writeFile(file, SCRIPT.replace(ROUTE, route));
    const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', ...env } });
    try {
      return (await runtime.validate(file)).diagnostics.map(({ code, message }) => ({ code, message }));
    } finally {
      await runtime.close();
    }
  };

  it.each([
    ['        retryCount = 2\n', '"retry", its default'],
    ['        onFailure = "retry"\n        retryCount = 2\n', '"retry"'],
    ['        onFailure = "requeue"\n        retryCount = 0\n', '"requeue"'],
  ])('refuses retryCount with retry or requeue: %j', async (route, shown) => {
    expect(await validated(route)).toEqual([
      {
        code: 'DSL_EXCLUSIVE',
        message: `Route takes 'retryCount' only when 'onFailure' is "reject" or "skip", not ${shown}`,
      },
    ]);
  });

  it.each([
    '        onFailure = "reject"\n        retryCount = 2\n',
    '        onFailure = "skip"\n        retryCount = 0\n',
    '        onFailure = "requeue"\n        retryDelay = 500\n        maxRetryDelay = 5000\n',
    '        onFailure = "retry"\n',
    '',
  ])('takes %j', async (route) => {
    expect(await validated(route)).toEqual([]);
  });
});
