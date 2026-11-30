import { createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from '@jest/globals';
import type * as Rhea from 'rhea';
import type { ILogger } from '@tessere/core';
import { AmqpConnection } from './Connection';
import type { AmqpConnectionSettings } from './Settings';
import { amqpConnection } from './Settings';

// rhea serves a broker of the test's own (NFR-017), which signs clients in
// as a broker does, so that the real client connects to it.
const require = createRequire(import.meta.url);
const rhea = require('rhea') as typeof Rhea;

const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBmzCCAUGgAwIBAgIUBAo9EUnJi7WzSmPTM6JRFdCJi0swCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTEzMDAwNDA1OVoYDzIxMjYxMTA2
MDA0MDU5WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAATXgkWrtsRBUnVPwPMwiTFBZHEnO+QU/wi/+4pjj2ftAtfpXSYWYmzC
RwNdgpkPDR+dh2NABenhLV9ZyMBFdbKlo28wbTAdBgNVHQ4EFgQU2TsXtCLkiq8K
2gmf0V/RUTgaCa4wHwYDVR0jBBgwFoAU2TsXtCLkiq8K2gmf0V/RUTgaCa4wDwYD
VR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwCgYIKoZI
zj0EAwIDSAAwRQIhAKUt0pbkX58u5g2GhXv4hHFkdMtIEsVtU8AAAkDOsKvMAiBQ
g8YViuTwXmv44kTCm0flBVyiC0ZO971Gbk9sIOYenQ==
-----END CERTIFICATE-----
`;

const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgAAYsbY/xZsH+rRgq
WxNSHLztUOIcEX07R5D2UbFBQ+ChRANCAATXgkWrtsRBUnVPwPMwiTFBZHEnO+QU
/wi/+4pjj2ftAtfpXSYWYmzCRwNdgpkPDR+dh2NABenhLV9ZyMBFdbKl
-----END PRIVATE KEY-----
`;

type Logged = { level: string; message: string; details: unknown };

function logger(entries: Logged[] = []): ILogger {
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

type Broker = {
  readonly port: number;
  // The open frames of the clients that connected.
  readonly opened: { hostname?: string; container_id: string }[];
  // The sockets of the clients, to lose a connection on purpose.
  readonly sockets: Set<Socket>;
  close(): Promise<void>;
};

const brokers: Broker[] = [];
const connections: AmqpConnection[] = [];

afterEach(async () => {
  await Promise.all(connections.splice(0).map((connection) => connection.close()));
  await Promise.all(brokers.splice(0).map((broker) => broker.close()));
});

// A broker that signs clients in with a user and password, and as nobody,
// over TLS if it is given a certificate.
async function broker(options: { tls?: boolean; anonymous?: boolean } = {}): Promise<Broker> {
  const container = rhea.create_container({ id: 'stand-in' });
  const mechanisms = container.sasl_server_mechanisms as {
    enable_plain(check: (user: string, password: string) => boolean): void;
    enable_anonymous(): void;
  };
  mechanisms.enable_plain((user, password) => user === 'shop' && password === 'secret');
  if (options.anonymous === true) {
    mechanisms.enable_anonymous();
  }
  const opened: Broker['opened'] = [];
  container.on('connection_open', (context: Rhea.EventContext) => {
    opened.push((context.connection as unknown as { remote: { open: Broker['opened'][number] } }).remote.open);
  });
  container.on('disconnected', () => undefined);
  const server = container.listen(
    options.tls === true
      ? { port: 0, host: '127.0.0.1', transport: 'tls', cert: CERTIFICATE, key: KEY }
      : { port: 0, host: '127.0.0.1' },
  );
  const sockets = new Set<Socket>();
  server.on(options.tls === true ? 'secureConnection' : 'connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const made: Broker = {
    port: (server.address() as AddressInfo).port,
    opened,
    sockets,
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

// A port that nothing listens on.
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function connection(settings: AmqpConnectionSettings, entries: Logged[] = [], timeout = 5_000): AmqpConnection {
  const made = new AmqpConnection({
    connection: amqpConnection(settings, "AmqpListener 'orders'"),
    name: 'orders',
    what: "AmqpListener 'orders'",
    logger: logger(entries),
    logFields: { listener: 'orders' },
    timeout,
    reconnect: { initial: 20, max: 100 },
  });
  connections.push(made);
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

describe('AmqpConnection', () => {
  it('signs in with a user and a password, naming its virtual host and its component', async () => {
    const { port, opened } = await broker();
    const orders = connection({
      brokers: `127.0.0.1:${String(port)}`,
      user: 'shop',
      password: 'secret',
      vhost: 'shop',
    });
    await orders.open();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.hostname).toBe('vhost:shop');
    expect(opened[0]?.container_id).toMatch(/^tessere-orders-[0-9a-f]{8}$/);
    expect(orders.epoch).toBe(1);
    expect(orders.brokerName).toBe(`127.0.0.1:${String(port)}`);
    // Opening an open connection connects nothing more.
    await orders.open();
    expect(opened).toHaveLength(1);
  });

  it('signs in as nobody', async () => {
    const { port, opened } = await broker({ anonymous: true });
    await connection({ brokers: `127.0.0.1:${String(port)}` }).open();
    expect(opened).toHaveLength(1);
  });

  it('fails when the broker refuses the user, and tries nothing more', async () => {
    const { port, opened } = await broker();
    await expect(
      connection({ brokers: `127.0.0.1:${String(port)}`, user: 'shop', password: 'wrong' }).open(),
    ).rejects.toMatchObject({
      code: 'AMQP_AUTHENTICATION',
      message: `AmqpListener 'orders' could not connect to the broker 127.0.0.1:${String(port)}: the broker refused to let it sign in (SASL outcome 1)`,
    });
    expect(opened).toEqual([]);
  });

  it('tries each broker in turn, and fails once none can be reached', async () => {
    const down = await closedPort();
    const { port, opened } = await broker({ anonymous: true });
    await connection({ brokers: [`127.0.0.1:${String(down)}`, `127.0.0.1:${String(port)}`] }).open();
    expect(opened).toHaveLength(1);
    await expect(connection({ brokers: `127.0.0.1:${String(down)}` }).open()).rejects.toMatchObject({
      code: 'AMQP_CONNECTION',
      message: expect.stringMatching(
        new RegExp(`^AmqpListener 'orders' could not connect to the broker 127.0.0.1:${String(down)}: .*ECONNREFUSED`),
      ) as unknown,
    });
  });

  it('gives up on a broker that never answers, after its timeout', async () => {
    const accepted = new Set<Socket>();
    const silent = createServer((socket) => accepted.add(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = silent.address() as AddressInfo;
      await expect(connection({ brokers: `127.0.0.1:${String(port)}` }, [], 300).open()).rejects.toMatchObject({
        code: 'AMQP_CONNECTION',
        message: "AmqpListener 'orders' could not connect to the broker within 300 milliseconds",
      });
    } finally {
      for (const socket of accepted) {
        socket.destroy();
      }
      silent.close();
    }
  });

  it("encrypts, and checks the broker's certificate against its CA, or doesn't with require", async () => {
    const { port, opened } = await broker({ tls: true, anonymous: true });
    await connection({ brokers: `localhost:${String(port)}`, ssl: 'verify', sslCa: CERTIFICATE }).open();
    await connection({ brokers: `127.0.0.1:${String(port)}`, ssl: 'require' }).open();
    expect(opened).toHaveLength(2);
    await expect(connection({ brokers: `localhost:${String(port)}`, ssl: 'verify' }).open()).rejects.toMatchObject({
      code: 'AMQP_CONNECTION',
    });
  });

  it('tells its watchers when the connection is lost and restored, and counts its connections', async () => {
    const { port, sockets } = await broker({ anonymous: true });
    const entries: Logged[] = [];
    const orders = connection({ brokers: `127.0.0.1:${String(port)}` }, entries);
    const told: string[] = [];
    const stop = orders.watch({ lost: () => told.push('lost'), restored: () => told.push('restored') });
    await orders.open();
    for (const socket of sockets) {
      socket.destroy();
    }
    await until(() => told.length === 2);
    expect(told).toEqual(['lost', 'restored']);
    expect(orders.epoch).toBe(2);
    expect(entries.map(({ level, message }) => [level, message])).toEqual([
      ['warn', 'The connection to the AMQP broker was lost, and is opened again'],
      ['info', 'The connection to the AMQP broker was restored'],
    ]);
    stop();
    for (const socket of sockets) {
      socket.destroy();
    }
    await until(() => orders.epoch === 3);
    expect(told).toEqual(['lost', 'restored']);
  });

  it('ends a connection being made when it closes, and makes another when it opens again', async () => {
    const accepted = new Set<Socket>();
    const silent = createServer((socket) => accepted.add(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = silent.address() as AddressInfo;
      const orders = connection({ brokers: `127.0.0.1:${String(port)}` });
      const opening = orders.open();
      await orders.close();
      await expect(opening).rejects.toMatchObject({ message: "AmqpListener 'orders' closed before it connected" });
    } finally {
      for (const socket of accepted) {
        socket.destroy();
      }
      silent.close();
    }
    const { port, opened } = await broker({ anonymous: true });
    const orders = connection({ brokers: `127.0.0.1:${String(port)}` });
    await orders.open();
    await orders.close();
    await orders.open();
    expect(opened).toHaveLength(2);
    // Closing what never opened does nothing.
    await connection({ brokers: `127.0.0.1:${String(port)}` }).close();
  });
});
