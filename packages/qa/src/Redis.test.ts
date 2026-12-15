import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The Redis connector end to end (NFR-019). A script of the test's own keeps
// carts in Redis, and an HTTP API of its own adds to them, checks them out
// under a lock into a stream, and lists the products put in carts most. Its
// RedisConnector runs Redis's own client against a Redis of the test's own,
// which speaks RESP2 and keeps its keys in memory (NFR-017), so that the
// test shows the commands a step's options become, from the DSL through the
// workflow and the connector to the wire, and what the API makes of Redis's
// replies. The script is written to a directory of the test's own (NFR-018).

const SCRIPT = `Service
  name = "Carts in Redis"

  Config
    port = %env(PORT)%
    redis_url = %env(REDIS_URL)%
    redis_password = %secret(REDIS_PASSWORD)%

  RedisConnector(shop)
    Config
      url = {{ config.redis_url }}
      user = "shop"
      password = {{ config.redis_password }}
      keyPrefix = "shop:"
      timeout = 2000

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "127.0.0.1"

    Routes
      Route(add)
        method = "POST"
        path = "/carts/{customer}/items"

        Handlers
          Handler
            Workflow(@add-item)
              params
                customer = {{ request.params.customer }}
                product = {{ request.body?.product }}
                quantity = {{ request.body?.quantity }}

            Responders
              Responder
                body = {{ workflow }}

      Route(cart)
        method = "GET"
        path = "/carts/{customer}"

        Handlers
          Handler
            Workflow(@get-cart)
              params
                customer = {{ request.params.customer }}

            Responders
              Responder
                body = {{ workflow }}

      Route(checkout)
        method = "POST"
        path = "/carts/{customer}/checkout"

        Handlers
          Handler
            Workflow(@checkout)
              params
                customer = {{ request.params.customer }}

            Responders
              Responder(placed)
                condition = {{ workflow.placed }}
                statusCode = 201
                body = {{ workflow }}
              Responder(refused)
                statusCode = 409
                body = {{ workflow }}

      Route(popular)
        method = "GET"
        path = "/popular"

        Handlers
          Handler
            Workflow(@popular)

            Responders
              Responder
                body = {{ workflow }}

  Workflow(add-item)
    Params
      customer: string
      product: string
      quantity: integer

    Result
      quantity: integer

      resolver = {{ ({ quantity: state.added.value }) }}

    Steps
      ConnectorStep(added)
        connector = @shop
        options
          command = "HINCRBY"
          key = ["cart", {{ params.customer }}]
          field = {{ params.product }}
          by = {{ params.quantity }}

      ConnectorStep(kept)
        connector = @shop
        options
          command = "PEXPIRE"
          key = ["cart", {{ params.customer }}]
          ttl = 86400000

      ConnectorStep(counted)
        connector = @shop
        options
          command = "ZINCRBY"
          key = "popular"
          value = {{ params.product }}
          by = {{ params.quantity }}

  Workflow(get-cart)
    Params
      customer: string

    Result
      items: map(string)

      resolver = {{ ({ items: state.cart.value }) }}

    Steps
      ConnectorStep(cart)
        connector = @shop
        options
          command = "HGETALL"
          key = ["cart", {{ params.customer }}]

  Workflow(checkout)
    Params
      customer: string

    Result
      placed: boolean
      order?: string
      reason?: "busy" | "empty"

      resolver = {{ state.order === null ? { placed: false, reason: "empty" } : { placed: true, order: state.order.value } }}

    Steps
      ConnectorStep(lock)
        connector = @shop
        options
          command = "SET"
          key = ["checkout", {{ params.customer }}]
          value = "locked"
          ttl = 10000
          condition = "NX"

      HaltStep(busy)
        condition = {{ state.lock.value === false }}
        resolver = {{ ({ placed: false, reason: "busy" }) }}

      ConnectorStep(cart)
        connector = @shop
        options
          command = "HGETALL"
          key = ["cart", {{ params.customer }}]

      ConnectorStep(order)
        condition = {{ Object.keys(state.cart.value).length > 0 }}
        connector = @shop
        options
          command = "XADD"
          key = "orders"
          fields
            customer = {{ params.customer }}
            items = {{ state.cart.value }}
          maxLength = 1000
          format = "json"

      ConnectorStep(emptied)
        condition = {{ state.order !== null }}
        connector = @shop
        options
          command = "DEL"
          key = ["cart", {{ params.customer }}]

      ConnectorStep(unlocked)
        connector = @shop
        options
          command = "DEL"
          key = ["checkout", {{ params.customer }}]

  Workflow(popular)
    Result
      products:
        - value: string
          score: number

      resolver = {{ ({ products: state.top.value }) }}

    Steps
      ConnectorStep(top)
        connector = @shop
        options
          command = "ZRANGE"
          key = "popular"
          start = 0
          stop = 9
          reverse = true
          withScores = true
`;

// A reply of RESP2: a bulk string, an integer, a null bulk string, an array,
// a simple string or an error.
type Reply = string | number | null | readonly Reply[] | { readonly simple: string } | { readonly error: string };

function encode(reply: Reply): string {
  if (reply === null) {
    return '$-1\r\n';
  }
  if (typeof reply === 'number') {
    return `:${String(reply)}\r\n`;
  }
  if (typeof reply === 'string') {
    return `$${String(Buffer.byteLength(reply))}\r\n${reply}\r\n`;
  }
  if ('simple' in reply) {
    return `+${reply.simple}\r\n`;
  }
  if ('error' in reply) {
    return `-${reply.error}\r\n`;
  }
  return `*${String(reply.length)}\r\n${reply.map((item) => encode(item)).join('')}`;
}

// The line at `at`, and where the next one starts, if the buffer holds all
// of it.
function line(buffer: Buffer, at: number): { text: string; next: number } | undefined {
  const end = buffer.indexOf('\r\n', at);
  return end === -1 ? undefined : { text: buffer.toString('utf8', at, end), next: end + 2 };
}

// The commands a buffer holds whole, each an array of bulk strings, as a
// client sends them, and the rest of it.
function parse(buffer: Buffer): { commands: string[][]; rest: Buffer } {
  const commands: string[][] = [];
  let at = 0;
  for (;;) {
    const header = line(buffer, at);
    if (header === undefined) {
      break;
    }
    const args: string[] = [];
    let next = header.next;
    for (let index = 0; index < Number(header.text.slice(1)); index += 1) {
      const length = line(buffer, next);
      const size = Number(length?.text.slice(1));
      if (length === undefined || buffer.length < length.next + size + 2) {
        return { commands, rest: buffer.subarray(at) };
      }
      args.push(buffer.toString('utf8', length.next, length.next + size));
      next = length.next + size + 2;
    }
    commands.push(args);
    at = next;
  }
  return { commands, rest: buffer.subarray(at) };
}

// What a key holds.
type Entry =
  | { readonly type: 'string'; readonly value: string }
  | { readonly type: 'hash'; readonly fields: Map<string, string> }
  | { readonly type: 'zset'; readonly members: Map<string, number> }
  | { readonly type: 'stream'; readonly entries: [string, string[]][] };

const WRONGTYPE = { error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };

// A Redis of the test's own, with one user, which keeps its keys in memory
// and runs the commands the script's steps send, as Redis does. It keeps
// every command it is sent, and each key's time to live.
class MiniRedis {
  readonly commands: string[][] = [];
  readonly keys = new Map<string, Entry>();
  readonly expiries = new Map<string, number>();
  private readonly server: Server = createServer((socket) => {
    this.serve(socket);
  });
  private readonly sockets = new Set<Socket>();
  private ids = 0;

  constructor(
    private readonly user: string,
    private readonly password: string,
  ) {}

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `redis://127.0.0.1:${String((this.server.address() as AddressInfo).port)}`;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  sent(name: string): string[][] {
    return this.commands.filter(([command]) => command === name);
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer: Buffer = Buffer.alloc(0);
    let signedIn = false;
    socket.on('data', (chunk: Buffer) => {
      const { commands, rest } = parse(Buffer.concat([buffer, chunk]));
      buffer = rest;
      for (const args of commands) {
        this.commands.push(args);
        const [name = '', ...given] = args;
        if (name === 'AUTH') {
          signedIn = given[0] === this.user && given[1] === this.password;
          socket.write(encode(signedIn ? { simple: 'OK' } : { error: 'WRONGPASS invalid username-password pair' }));
        } else {
          socket.write(encode(signedIn ? this.run(name, given) : { error: 'NOAUTH Authentication required.' }));
        }
      }
    });
  }

  private run(name: string, args: string[]): Reply {
    const [key = '', first = '', second = ''] = args;
    switch (name) {
      case 'PING':
        return { simple: 'PONG' };
      case 'SELECT':
      case 'CLIENT':
        return { simple: 'OK' };
      case 'SET': {
        if (args.includes('NX') && this.keys.has(key)) {
          return null;
        }
        this.keys.set(key, { type: 'string', value: first });
        const px = args.indexOf('PX');
        if (px !== -1) {
          this.expiries.set(key, Number(args[px + 1]));
        }
        return { simple: 'OK' };
      }
      case 'DEL': {
        this.expiries.delete(key);
        return this.keys.delete(key) ? 1 : 0;
      }
      case 'PEXPIRE': {
        if (!this.keys.has(key)) {
          return 0;
        }
        this.expiries.set(key, Number(first));
        return 1;
      }
      case 'HINCRBY': {
        const entry: Entry = this.keys.get(key) ?? { type: 'hash', fields: new Map() };
        if (entry.type !== 'hash') {
          return WRONGTYPE;
        }
        this.keys.set(key, entry);
        const value = Number(entry.fields.get(first) ?? '0') + Number(second);
        entry.fields.set(first, String(value));
        return value;
      }
      case 'HGETALL': {
        const entry = this.keys.get(key);
        if (entry === undefined) {
          return [];
        }
        return entry.type === 'hash' ? [...entry.fields].flat() : WRONGTYPE;
      }
      case 'ZINCRBY': {
        const entry: Entry = this.keys.get(key) ?? { type: 'zset', members: new Map() };
        if (entry.type !== 'zset') {
          return WRONGTYPE;
        }
        this.keys.set(key, entry);
        const score = (entry.members.get(second) ?? 0) + Number(first);
        entry.members.set(second, score);
        return String(score);
      }
      case 'ZRANGE': {
        const entry = this.keys.get(key);
        if (entry === undefined) {
          return [];
        }
        if (entry.type !== 'zset') {
          return WRONGTYPE;
        }
        const reverse = args.includes('REV');
        const sorted = [...entry.members].sort(([, a], [, b]) => (reverse ? b - a : a - b));
        const stop = Number(second) < 0 ? sorted.length + Number(second) + 1 : Number(second) + 1;
        const taken = sorted.slice(Number(first), stop);
        return args.includes('WITHSCORES')
          ? taken.flatMap(([member, score]) => [member, String(score)])
          : taken.map(([member]) => member);
      }
      case 'XADD': {
        const entry: Entry = this.keys.get(key) ?? { type: 'stream', entries: [] };
        if (entry.type !== 'stream') {
          return WRONGTYPE;
        }
        this.keys.set(key, entry);
        this.ids += 1;
        const id = `${String(1_764_770_400_000 + this.ids)}-0`;
        entry.entries.push([id, args.slice(args.indexOf('*') + 1)]);
        return id;
      }
      default:
        return { error: `ERR unknown command '${name}'` };
    }
  }
}

function freePort(): Promise<number> {
  const server = createHttpServer();
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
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

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

describe('a Redis connector', () => {
  it('keeps carts, checks them out under a lock into a stream, and counts the products put in carts', async () => {
    const redis = new MiniRedis('shop', 'secret');
    const url = await redis.start();
    closing.push(() => redis.stop());
    const dir = await mkdtemp(join(tmpdir(), 'tessere-redis-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, SCRIPT);

    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', PORT: String(port), REDIS_URL: `${url}/2`, REDIS_PASSWORD: 'secret' },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });
    closing.push(() => runtime.close());

    // When the service started, the connector signed in as shop, selected
    // the url's database, named itself, and checked the connection.
    expect(redis.sent('AUTH')).toEqual([['AUTH', 'shop', 'secret']]);
    expect(redis.sent('SELECT')).toEqual([['SELECT', '2']]);
    expect(redis.sent('CLIENT')).toContainEqual(['CLIENT', 'SETINFO', 'LIB-NAME', 'node-redis(tessere)']);
    expect(redis.sent('PING')).toHaveLength(1);

    const call = async (method: string, path: string, body?: unknown) => {
      const init: RequestInit =
        body === undefined
          ? { method }
          : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, init);
      const json: unknown = await response.json();
      return { status: response.status, body: json };
    };

    // A key's parts come after the prefix, joined with ":", and the ":" of
    // a customer's id is written %3A, so that it stays one part. HINCRBY's
    // whole number is a number.
    expect(await call('POST', '/carts/ann:x/items', { product: 'tea', quantity: 2 })).toEqual({
      status: 200,
      body: { quantity: 2 },
    });
    expect(await call('POST', '/carts/ann:x/items', { product: 'pot', quantity: 1 })).toEqual({
      status: 200,
      body: { quantity: 1 },
    });
    expect(redis.sent('HINCRBY')[0]).toEqual(['HINCRBY', 'shop:cart:ann%3Ax', 'tea', '2']);
    expect(redis.keys.get('shop:cart:ann%3Ax')).toEqual({
      type: 'hash',
      fields: new Map([
        ['tea', '2'],
        ['pot', '1'],
      ]),
    });
    expect(redis.expiries.get('shop:cart:ann%3Ax')).toBe(86_400_000);

    // HGETALL is an object of the fields, whose values are texts.
    expect(await call('GET', '/carts/ann:x')).toEqual({ status: 200, body: { items: { tea: '2', pot: '1' } } });
    expect(await call('GET', '/carts/nobody')).toEqual({ status: 200, body: { items: {} } });

    // The checkout takes its lock with SET NX, adds the order to the stream,
    // each field's value as its JSON, and removes the cart and the lock.
    const placed = await call('POST', '/carts/ann:x/checkout');
    expect(placed).toEqual({ status: 201, body: { placed: true, order: '1764770400001-0' } });
    expect(redis.sent('SET')).toEqual([['SET', 'shop:checkout:ann%3Ax', 'locked', 'PX', '10000', 'NX']]);
    expect(redis.sent('XADD')).toEqual([
      ['XADD', 'shop:orders', 'MAXLEN', '~', '1000', '*', 'customer', '"ann:x"', 'items', '{"tea":"2","pot":"1"}'],
    ]);
    expect([...redis.keys.keys()].sort()).toEqual(['shop:orders', 'shop:popular']);

    // An empty cart places no order, and lets its lock go.
    expect(await call('POST', '/carts/ann:x/checkout')).toEqual({
      status: 409,
      body: { placed: false, reason: 'empty' },
    });
    expect(redis.keys.has('shop:checkout:ann%3Ax')).toBe(false);

    // SET NX of a lock that is taken gives false, an answer the workflow
    // halts on, and the lock stays its holder's.
    redis.keys.set('shop:checkout:bob', { type: 'string', value: 'locked' });
    expect(await call('POST', '/carts/bob/checkout')).toEqual({ status: 409, body: { placed: false, reason: 'busy' } });
    expect(redis.keys.has('shop:checkout:bob')).toBe(true);

    // ZRANGE from the highest score, with each score as a number.
    expect(await call('GET', '/popular')).toEqual({
      status: 200,
      body: {
        products: [
          { value: 'tea', score: 2 },
          { value: 'pot', score: 1 },
        ],
      },
    });

    // A key of another type fails the step, and the request with it.
    redis.keys.set('shop:cart:carl', { type: 'string', value: 'not a cart' });
    expect((await call('GET', '/carts/carl')).status).toBe(500);
  });

  it("refuses a step that gives more than one of a command's values, beside its key", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-redis-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    // The lock's SET gives fields beside its value.
    const locked = '          value = "locked"\n';
    expect(SCRIPT).toContain(locked);
    await writeFile(script, SCRIPT.replace(locked, `${locked}          fields = ["a"]\n`));
    const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal' } });
    closing.push(() => runtime.close());
    const { diagnostics } = await runtime.validate(script);
    expect(diagnostics.map(({ code, message }) => `${code}: ${message}`)).toEqual([
      "DSL_EXCLUSIVE: 'options' takes only one of value, values, members, field, fields, not value and fields",
    ]);
  });
});
