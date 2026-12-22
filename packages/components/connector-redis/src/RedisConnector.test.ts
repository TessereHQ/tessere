import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, ILogger, LogInput, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import { RedisConnectorConfigError, RedisConnectorError } from './Errors';
import type { RedisConnectorEvent } from './RedisConnector';
import { RedisConnector, redacted } from './RedisConnector';
import type { RedisConnectorConfig } from './Settings';

// The connector with the real client, @redis/client, against a stand-in for
// Redis's server: a server of the test's own that speaks RESP2, records each
// command the client sends, and gives the reply the test scripts, in order,
// as Redis would. So these tests show what the connector sends, and what it
// makes of the client's replies, errors, timeouts and lost connections,
// without Redis. Commands.test.ts reads every command's reply on its own.

// A reply, as the stand-in writes it: a text is a bulk string, a number or a
// bigint an integer, null a null bulk string, and a list an array.
type Reply =
  | string
  | number
  | bigint
  | null
  | readonly Reply[]
  | { readonly simple: string }
  | { readonly error: string }
  | { readonly nullArray: true };

// What the stand-in does for a command: give a reply, give it later, never
// give one, or close the connection.
type Answer =
  Reply | { readonly after: number; readonly reply: Reply } | { readonly hang: true } | { readonly close: true };

function encode(reply: Reply): string {
  if (reply === null) {
    return '$-1\r\n';
  }
  if (typeof reply === 'number' || typeof reply === 'bigint') {
    return `:${String(reply)}\r\n`;
  }
  if (typeof reply === 'string') {
    return `$${String(Buffer.byteLength(reply))}\r\n${reply}\r\n`;
  }
  if (Array.isArray(reply)) {
    return `*${String(reply.length)}\r\n${(reply as readonly Reply[]).map(encode).join('')}`;
  }
  if ('simple' in reply) {
    return `+${reply.simple}\r\n`;
  }
  if ('error' in reply) {
    return `-${reply.error}\r\n`;
  }
  return '*-1\r\n';
}

// One command of a client, an array of bulk strings, from `at`; undefined if
// it hasn't all come yet.
function parse(buffer: Buffer, at: number): { args: string[]; next: number } | undefined {
  let end = buffer.indexOf('\r\n', at);
  if (end < 0) {
    return undefined;
  }
  const count = Number(buffer.toString('utf8', at + 1, end));
  let next = end + 2;
  const args: string[] = [];
  for (let index = 0; index < count; index += 1) {
    end = buffer.indexOf('\r\n', next);
    if (end < 0) {
      return undefined;
    }
    const length = Number(buffer.toString('utf8', next + 1, end));
    if (end + 2 + length + 2 > buffer.length) {
      return undefined;
    }
    args.push(buffer.toString('utf8', end + 2, end + 2 + length));
    next = end + 2 + length + 2;
  }
  return { args, next };
}

const HANDSHAKE: ReadonlySet<string> = new Set(['AUTH', 'SELECT', 'CLIENT']);

class FakeRedis {
  // Every command, the handshake's included, in the order they came.
  readonly commands: string[][] = [];
  // The password AUTH must give, if any.
  password: string | undefined;
  connections = 0;
  // The answer to a command; undefined for the stand-in's own.
  answer: (args: readonly string[]) => Answer | undefined = () => undefined;
  private readonly server: Server = createServer((socket) => {
    this.serve(socket);
  });
  private readonly sockets = new Set<Socket>();

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `redis://127.0.0.1:${String((this.server.address() as AddressInfo).port)}`;
  }

  async stop(): Promise<void> {
    this.drop();
    if (this.server.listening) {
      await new Promise<void>((resolve) => {
        this.server.close(() => {
          resolve();
        });
      });
    }
  }

  // Ends every connection, as a server that restarts does.
  drop(): void {
    for (const socket of this.sockets) {
      socket.destroy();
    }
  }

  // The commands of the steps, without the handshake's and PING.
  sent(): string[][] {
    return this.commands.filter(([name = '']) => !HANDSHAKE.has(name) && name !== 'PING');
  }

  private serve(socket: Socket): void {
    this.connections += 1;
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    // Replies go out in the order the commands came, as Redis's do, even
    // when one of them is given later.
    let replies = Promise.resolve();
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (let parsed = parse(pending, 0); parsed !== undefined; parsed = parse(pending, 0)) {
        pending = pending.subarray(parsed.next);
        const { args } = parsed;
        this.commands.push(args);
        const scripted = this.answer(args);
        const answer = scripted === undefined ? this.own(args) : scripted;
        replies = replies.then(async () => {
          if (typeof answer === 'object' && answer !== null && 'hang' in answer) {
            await new Promise<never>(() => undefined);
            return;
          }
          if (typeof answer === 'object' && answer !== null && 'close' in answer) {
            socket.destroy();
            return;
          }
          if (typeof answer === 'object' && answer !== null && 'after' in answer) {
            await new Promise((resolve) => setTimeout(resolve, answer.after));
            socket.write(encode(answer.reply));
            return;
          }
          socket.write(encode(answer));
        });
      }
    });
  }

  private own(args: readonly string[]): Reply {
    const [name, ...rest] = args;
    if (name === 'AUTH') {
      return this.password === undefined || rest.at(-1) === this.password
        ? { simple: 'OK' }
        : { error: 'WRONGPASS invalid username-password pair or user is disabled.' };
    }
    if (name === 'PING') {
      return { simple: 'PONG' };
    }
    return { simple: 'OK' };
  }
}

type Emitted = [RedisConnectorEvent, unknown][];
type Logged = [string, string, unknown][];

function emitter(emitted: Emitted): IEventEmitter<RedisConnectorEvent> {
  return {
    emit: (name, data?: LogInput) => {
      emitted.push([name, data]);
    },
  };
}

function logger(logged: Logged): ILogger {
  const log = (level: string) => (message: string, event?: unknown) => {
    logged.push([level, message, event]);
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

// Waits until a condition holds, for up to a second.
async function until(condition: () => boolean): Promise<void> {
  for (let waited = 0; !condition(); waited += 10) {
    if (waited > 1000) {
      throw new Error('the condition never held');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// The error a promise rejects with.
async function failure(promise: Promise<unknown>): Promise<RedisConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RedisConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('the promise was fulfilled');
}

let fake: FakeRedis;
let url: string;
let emitted: Emitted;
let logged: Logged;
let telemetry: RecordingTelemetry;
const connectors: RedisConnector[] = [];

function connector(config: Partial<RedisConnectorConfig> = {}): RedisConnector {
  const made = new RedisConnector('cache', { url, timeout: 1000, ...config }, logger(logged), emitter(emitted), {
    description: "The shop's cache",
    telemetry: telemetry.handle('RedisConnector', 'cache'),
  });
  connectors.push(made);
  return made;
}

async function started(config: Partial<RedisConnectorConfig> = {}): Promise<RedisConnector> {
  const made = connector(config);
  await made.connect();
  return made;
}

// A port nothing listens on.
async function closedPort(): Promise<string> {
  const closed = new FakeRedis();
  const address = await closed.start();
  await closed.stop();
  return address;
}

beforeEach(async () => {
  fake = new FakeRedis();
  url = await fake.start();
  emitted = [];
  logged = [];
  telemetry = new RecordingTelemetry();
});

afterEach(async () => {
  await Promise.all(connectors.splice(0).map((made) => made.close()));
  await fake.stop();
});

describe('RedisConnector', () => {
  it('is built from its settings, and refuses one it can not take', () => {
    const cache = connector({ keyPrefix: 'shop:' });
    expect(cache.getId()).toBe('cache');
    expect(cache.getType()).toBe('RedisConnector');
    expect(cache.getDescription()).toBe("The shop's cache");
    expect(cache.getConfig()).toEqual({ url, timeout: 1000, keyPrefix: 'shop:' });
    expect(() => connector({ url: 'http://cache' })).toThrow(RedisConnectorConfigError);
    expect(new RedisConnector('plain', { url }, logger(logged), emitter(emitted)).getDescription()).toBeUndefined();
  });

  describe('connecting', () => {
    it('signs in, selects its database, names itself and sends PING when the service starts', async () => {
      fake.password = 'secret';
      await started({ user: 'shop', password: 'secret', database: 2 });
      expect(fake.commands).toEqual([
        ['AUTH', 'shop', 'secret'],
        ['SELECT', '2'],
        ['CLIENT', 'SETINFO', 'LIB-VER', expect.any(String)],
        ['CLIENT', 'SETINFO', 'LIB-NAME', 'node-redis(tessere)'],
        ['PING'],
      ]);
    });

    it('stops the start when Redis refuses its password, without naming it', async () => {
      fake.password = 'secret';
      const error = await failure(connector({ password: 'wrong' }).connect());
      expect(error.code).toBe('REDIS_PERMISSION');
      expect(error.redisError).toBe('WRONGPASS');
      expect(error.command).toBeUndefined();
      expect(error.message).toBe(
        "RedisConnector 'cache' could not connect to Redis: WRONGPASS invalid username-password pair or user is disabled.",
      );
      expect(error.message).not.toContain('wrong');
    });

    it('stops the start when Redis can not be reached', async () => {
      url = await closedPort();
      const error = await failure(connector().connect());
      expect(error.code).toBe('REDIS_CONNECTION');
      expect(error.message).toMatch(/^RedisConnector 'cache' could not connect to Redis: .*ECONNREFUSED/);
      expect(logged).toEqual([]);
    });

    it('stops the start when Redis does not answer within the timeout', async () => {
      fake.answer = () => ({ hang: true });
      const begun = performance.now();
      const error = await failure(connector({ timeout: 200 }).connect());
      expect(error.code).toBe('REDIS_TIMEOUT');
      expect(error.message).toBe(
        "RedisConnector 'cache' could not connect to Redis: Redis didn't answer within 200 milliseconds",
      );
      expect(performance.now() - begun).toBeLessThan(1000);
    });

    it('connects without waiting with verify false, and its first command waits for the connection', async () => {
      const cache = await started({ verify: false });
      fake.answer = ([name]) => (name === 'PTTL' ? 1 : undefined);
      await expect(cache.do({ command: 'PTTL', key: 'k' })).resolves.toEqual({ value: 1 });
      expect(fake.commands.some(([name]) => name === 'PING')).toBe(false);
    });

    it('connects for its first command when the service did not connect it', async () => {
      fake.answer = ([name]) => (name === 'EXISTS' ? 1 : undefined);
      await expect(connector().do({ command: 'EXISTS', key: 'k' })).resolves.toEqual({ value: 1 });
      expect(fake.connections).toBe(1);
    });
  });

  describe('commands', () => {
    it('sends each command with its key, and gives Redis answer as its value', async () => {
      const cache = await started({ keyPrefix: 'shop:' });
      fake.answer = ([name]) =>
        ({
          HGETALL: ['apple', '2', 'pear', '1'],
          HINCRBY: 3,
          GET: null,
          SET: null,
          ZRANGE: ['ann', '12.5'],
        })[name ?? ''];
      await expect(cache.do({ command: 'HINCRBY', key: ['cart', 42], field: 'apple', by: 2 })).resolves.toEqual({
        value: 3,
      });
      await expect(cache.do({ command: 'HGETALL', key: ['cart', 42] })).resolves.toEqual({
        value: { apple: '2', pear: '1' },
      });
      await expect(cache.do({ command: 'GET', key: ['session', 'a:b'], format: 'json' })).resolves.toEqual({
        value: null,
      });
      await expect(cache.do({ command: 'SET', key: 'lock', value: 'me', ttl: 5000, condition: 'NX' })).resolves.toEqual(
        {
          value: false,
        },
      );
      await expect(
        cache.do({ command: 'ZRANGE', key: 'top', start: 0, stop: 0, reverse: true, withScores: true }),
      ).resolves.toEqual({ value: [{ value: 'ann', score: 12.5 }] });
      expect(fake.sent()).toEqual([
        ['HINCRBY', 'shop:cart:42', 'apple', '2'],
        ['HGETALL', 'shop:cart:42'],
        ['GET', 'shop:session:a%3Ab'],
        ['SET', 'shop:lock', 'me', 'PX', '5000', 'NX'],
        ['ZRANGE', 'shop:top', '0', '0', 'REV', 'WITHSCORES'],
      ]);
      expect(emitted).toEqual([
        ['call.completed', { command: 'HINCRBY', duration: expect.any(Number) }],
        ['call.completed', { command: 'HGETALL', duration: expect.any(Number) }],
        ['call.completed', { command: 'GET', duration: expect.any(Number) }],
        ['call.completed', { command: 'SET', duration: expect.any(Number) }],
        ['call.completed', { command: 'ZRANGE', duration: expect.any(Number) }],
      ]);
    });

    it('reads a whole number Redis gives as a number, and refuses one beyond 2^53, saying Redis ran the command', async () => {
      const cache = await started();
      fake.answer = () => 9_007_199_254_740_993n;
      const error = await failure(cache.do({ command: 'INCRBY', key: 'k', by: 2 }));
      expect(error.code).toBe('REDIS_INVALID_VALUE');
      expect(error.message).toBe(
        "RedisConnector 'cache' ran INCRBY, but Redis gave a whole number that can't be given exactly, beyond 2^53; Redis ran the command",
      );
    });

    it('refuses a request it can not send, before anything is sent', async () => {
      const cache = await started();
      const error = await failure(cache.do({ command: 'EVAL', key: 'k' }));
      expect(error.code).toBe('REDIS_INVALID_REQUEST');
      expect(error.message).toBe(
        "RedisConnector 'cache' can't run the request: command must be one of the commands the connector runs, such as GET or HSET",
      );
      const named = await failure(cache.do({ command: 'SET', key: ['user', {}], value: 'x' }));
      expect(named.code).toBe('REDIS_INVALID_VALUE');
      expect(named.message).toBe(
        "RedisConnector 'cache' can't run SET: part 2 of the key must be a text that isn't empty, or a number",
      );
      expect(fake.sent()).toEqual([]);
      expect(emitted).toEqual([
        [
          'call.failed',
          {
            command: undefined,
            code: 'REDIS_INVALID_REQUEST',
            redisError: undefined,
            error: error.message,
            duration: expect.any(Number),
          },
        ],
        [
          'call.failed',
          {
            command: 'SET',
            code: 'REDIS_INVALID_VALUE',
            redisError: undefined,
            error: named.message,
            duration: expect.any(Number),
          },
        ],
      ]);
    });

    it('refuses every command that writes on a readOnly connector, before anything is sent', async () => {
      const cache = await started({ readOnly: true });
      const error = await failure(cache.do({ command: 'PUBLISH', channel: 'orders', value: 'x' }));
      expect(error.code).toBe('REDIS_READ_ONLY');
      expect(error.message).toBe(
        "RedisConnector 'cache' can't run PUBLISH: PUBLISH writes, which a readOnly connector refuses",
      );
      await expect(cache.do({ command: 'GET', key: 'k' })).resolves.toEqual({ value: 'OK' });
      expect(fake.sent()).toEqual([['GET', 'k']]);
    });

    it('refuses a reply of more than maxItems items', async () => {
      const cache = await started({ maxItems: 2 });
      fake.answer = () => ['a', 'b', 'c'];
      const error = await failure(cache.do({ command: 'LRANGE', key: 'k' }));
      expect(error.code).toBe('REDIS_TOO_MANY_ITEMS');
      expect(error.message).toBe("RedisConnector 'cache' ran LRANGE, but Redis gave 3 items, more than maxItems, 2");
    });
  });

  describe('failures', () => {
    it("gives Redis's errors their codes and Redis's word for them, without what they quote", async () => {
      const cache = await started();
      const errors: Record<string, string> = {
        HGET: 'WRONGTYPE Operation against a key holding the wrong kind of value',
        SET: "NOPERM User shop has no permissions to run the 'set' command",
        INCRBY: 'ERR value is not an integer or out of range',
        LPUSH: "OOM command not allowed when used memory > 'maxmemory'.",
        GET: "ERR unknown command 'GET', with args beginning with: 'cart:42' ",
      };
      fake.answer = ([name]) => ({ error: errors[name ?? ''] ?? 'ERR' });
      const codes: [string, string | undefined, string][] = [];
      for (const request of [
        { command: 'HGET', key: 'k', field: 'f' },
        { command: 'SET', key: 'k', value: 'v' },
        { command: 'INCRBY', key: 'k' },
        { command: 'LPUSH', key: 'k', values: ['v'] },
        { command: 'GET', key: 'cart:42' },
      ] as const) {
        const error = await failure(cache.do(request));
        codes.push([error.code, error.redisError, error.message]);
      }
      expect(codes).toEqual([
        [
          'REDIS_WRONG_TYPE',
          'WRONGTYPE',
          "RedisConnector 'cache' ran HGET, which Redis refused: WRONGTYPE Operation against a key holding the wrong kind of value",
        ],
        [
          'REDIS_PERMISSION',
          'NOPERM',
          "RedisConnector 'cache' ran SET, which Redis refused: NOPERM User shop has no permissions to run the '…' command",
        ],
        [
          'REDIS_ERROR',
          'ERR',
          "RedisConnector 'cache' ran INCRBY, which Redis refused: ERR value is not an integer or out of range",
        ],
        [
          'REDIS_ERROR',
          'OOM',
          "RedisConnector 'cache' ran LPUSH, which Redis refused: OOM command not allowed when used memory > '…'.",
        ],
        [
          'REDIS_ERROR',
          'ERR',
          "RedisConnector 'cache' ran GET, which Redis refused: ERR unknown command '…', with args beginning with: '…' ",
        ],
      ]);
      expect(emitted.at(0)).toEqual([
        'call.failed',
        {
          command: 'HGET',
          code: 'REDIS_WRONG_TYPE',
          redisError: 'WRONGTYPE',
          error: codes[0]?.[2],
          duration: expect.any(Number),
        },
      ]);
      expect(JSON.stringify(emitted)).not.toContain('cart:42');
    });

    it('tries a command again, up to retryCount, when Redis refused it before running it', async () => {
      const cache = await started({ retryCount: 2, retryDelay: 10 });
      let loading = 2;
      fake.answer = ([name]) => {
        if (name !== 'INCRBY') {
          return undefined;
        }
        loading -= 1;
        return loading >= 0 ? { error: 'LOADING Redis is loading the dataset in memory' } : 1;
      };
      await expect(cache.do({ command: 'INCRBY', key: 'k' })).resolves.toEqual({ value: 1 });
      expect(fake.sent()).toHaveLength(3);
      expect(emitted.map(([name]) => name)).toEqual(['call.retried', 'call.retried', 'call.completed']);
      expect(emitted[0]).toEqual([
        'call.retried',
        {
          command: 'INCRBY',
          attempt: 1,
          redisError: 'LOADING',
          error:
            "RedisConnector 'cache' ran INCRBY, which Redis refused: LOADING Redis is loading the dataset in memory",
        },
      ]);
    });

    it('does not try a command again without retryCount, nor after an error that may have run it', async () => {
      const busy = await started();
      fake.answer = ([name]) => (name === 'GET' ? { error: 'BUSY Redis is busy running a script.' } : undefined);
      expect((await failure(busy.do({ command: 'GET', key: 'k' }))).redisError).toBe('BUSY');
      const retrying = await started({ retryCount: 3 });
      fake.answer = ([name]) =>
        name === 'GET' ? { error: 'WRONGTYPE Operation against a key holding the wrong kind of value' } : undefined;
      await failure(retrying.do({ command: 'GET', key: 'k' }));
      expect(fake.sent()).toHaveLength(2);
      expect(emitted.map(([name]) => name)).toEqual(['call.failed', 'call.failed']);
    });

    it('fails a command whose reply does not come within the timeout, and tries a read again', async () => {
      const cache = await started({ timeout: 200, retryCount: 1 });
      let first = true;
      fake.answer = ([name]) => {
        if (name !== 'GET') {
          return undefined;
        }
        if (first) {
          first = false;
          return { after: 300, reply: 'late' };
        }
        return 'fresh';
      };
      await expect(cache.do({ command: 'GET', key: 'k' })).resolves.toEqual({ value: 'fresh' });
      expect(emitted[0]).toEqual([
        'call.retried',
        {
          command: 'GET',
          attempt: 1,
          redisError: undefined,
          error: "RedisConnector 'cache' got no reply to GET within 200 milliseconds",
        },
      ]);
    });

    it('never tries a write again once it may have run', async () => {
      const cache = await started({ timeout: 200, retryCount: 3 });
      fake.answer = ([name]) => (name === 'INCRBY' ? { after: 400, reply: 1 } : undefined);
      const error = await failure(cache.do({ command: 'INCRBY', key: 'k' }));
      expect(error.code).toBe('REDIS_TIMEOUT');
      expect(error.message).toBe(
        "RedisConnector 'cache' got no reply to INCRBY within 200 milliseconds, and Redis may have run it",
      );
      expect(fake.sent()).toHaveLength(1);
    });

    it('makes a lost connection again, tries a read again on it, and writes the outage to the log', async () => {
      const cache = await started({ retryCount: 1 });
      let close = true;
      fake.answer = ([name]) => {
        if (name === 'HGET' && close) {
          close = false;
          return { close: true };
        }
        return name === 'HGET' ? 'value' : undefined;
      };
      await expect(cache.do({ command: 'HGET', key: 'k', field: 'f' })).resolves.toEqual({ value: 'value' });
      expect(fake.connections).toBe(2);
      const [retried] = emitted;
      expect(retried?.[0]).toBe('call.retried');
      expect(retried?.[1]).toMatchObject({
        command: 'HGET',
        error: expect.stringMatching(/^RedisConnector 'cache' lost its connection to Redis before the reply to HGET: /),
      });
      await until(() => logged.length === 2);
      expect(logged).toEqual([
        [
          'warn',
          expect.stringMatching(/^RedisConnector 'cache' has no connection to Redis, and tries again: /),
          { connector: 'cache' },
        ],
        ['info', "RedisConnector 'cache' is connected to Redis again", { connector: 'cache' }],
      ]);
    });

    it('does not try a write again on a lost connection', async () => {
      const cache = await started({ retryCount: 1 });
      fake.answer = ([name]) => (name === 'RPUSH' ? { close: true } : undefined);
      const error = await failure(cache.do({ command: 'RPUSH', key: 'k', values: ['a'] }));
      expect(error.code).toBe('REDIS_CONNECTION');
      expect(fake.sent()).toHaveLength(1);
    });

    it('fails a command that can not be sent within the timeout while there is no connection', async () => {
      url = await closedPort();
      const cache = await started({ verify: false, timeout: 200 });
      const error = await failure(cache.do({ command: 'GET', key: 'k' }));
      expect(error.code).toBe('REDIS_CONNECTION');
      expect(error.message).toMatch(
        /^RedisConnector 'cache' could not send GET within 200 milliseconds, with no connection to Redis: .*ECONNREFUSED/,
      );
      expect(logged).toEqual([
        [
          'warn',
          expect.stringMatching(/has no connection to Redis, and tries again: .*ECONNREFUSED/),
          { connector: 'cache' },
        ],
      ]);
    });

    it('fails a command after it is closed', async () => {
      const cache = await started();
      await cache.close();
      const error = await failure(cache.do({ command: 'GET', key: 'k' }));
      expect(error.code).toBe('REDIS_CONNECTION');
      expect(error.message).toBe("RedisConnector 'cache' is closed, so GET wasn't sent, or its reply didn't come");
    });
  });

  describe('closing', () => {
    it('waits for the replies of the commands sent, once', async () => {
      const cache = await started();
      fake.answer = ([name]) => (name === 'GET' ? { after: 100, reply: 'v' } : undefined);
      const pending = cache.do({ command: 'GET', key: 'k' });
      await until(() => fake.sent().length === 1);
      await cache.close();
      await expect(pending).resolves.toEqual({ value: 'v' });
      await cache.close();
    });

    it('ends a connection whose replies do not come within the timeout', async () => {
      const cache = await started({ timeout: 200 });
      fake.answer = ([name]) => (name === 'GET' ? { hang: true } : undefined);
      const pending = failure(cache.do({ command: 'GET', key: 'k' }));
      await until(() => fake.sent().length === 1);
      const begun = performance.now();
      await cache.close();
      expect(performance.now() - begun).toBeLessThan(1000);
      expect((await pending).code).toMatch(/^REDIS_(TIMEOUT|CONNECTION)$/);
    });

    it('ends a connection it is still making', async () => {
      url = await closedPort();
      const cache = await started({ verify: false });
      await cache.close();
      expect(logged.filter(([level]) => level === 'info')).toEqual([]);
    });
  });

  describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
    // Where the script defines the connector: line 4, as an editor counts.
    const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 3, column: 2 };

    function traced(config: Partial<RedisConnectorConfig> = {}): RedisConnector {
      const made = new RedisConnector('cache', { url, timeout: 1000, ...config }, logger(logged), emitter(emitted), {
        telemetry: telemetry.handle('RedisConnector', 'cache'),
        source,
      });
      connectors.push(made);
      return made;
    }

    it("runs each command in a client span named for the connector, a child of the step's", async () => {
      const cache = traced();
      await cache.connect();
      await telemetry
        .handle('ConnectorStep', 'cart')
        .span('ConnectorStep(cart)', {}, () => cache.do({ command: 'HGETALL', key: 'cart' }));

      const [step, attempt] = telemetry.spans;
      expect(telemetry.spans).toHaveLength(2);
      expect(attempt).toEqual(
        expect.objectContaining({
          name: 'RedisConnector(@cache)',
          kind: 'client',
          parentSpanId: step?.spanId,
          failure: undefined,
        }),
      );
      expect(attempt?.attributes).toEqual({
        'tessere.component.type': 'RedisConnector',
        'tessere.component.id': 'cache',
        'tessere.block.type': 'RedisConnector',
        'tessere.block.id': 'cache',
        'code.file.path': 'shop.tess',
        'code.line.number': 4,
        'db.system.name': 'redis',
        'db.operation.name': 'HGETALL',
        'db.namespace': '0',
        'server.address': '127.0.0.1',
        'server.port': Number(new URL(url).port),
      });
    });

    it('records a client span and a duration for each attempt, without a key or a value', async () => {
      const cache = await started({ database: 3, retryCount: 1 });
      let loading = true;
      fake.answer = ([name]) => {
        if (name === 'SET' && loading) {
          loading = false;
          return { error: 'LOADING Redis is loading the dataset in memory' };
        }
        return undefined;
      };
      await cache.do({ command: 'SET', key: 'secret-key', value: 'secret-value' });
      const spans = telemetry.named('RedisConnector(@cache)');
      expect(spans).toHaveLength(2);
      const port = Number(new URL(url).port);
      expect(spans[1]).toMatchObject({
        kind: 'client',
        attributes: {
          'tessere.block.type': 'RedisConnector',
          'tessere.block.id': 'cache',
          'db.system.name': 'redis',
          'db.operation.name': 'SET',
          'db.namespace': '3',
          'server.address': '127.0.0.1',
          'server.port': port,
          'tessere.component.id': 'cache',
        },
        failure: undefined,
      });
      // A connector made in code has no place in a script.
      expect(spans[1]?.attributes).not.toHaveProperty('code.line.number');
      expect(spans[0]?.failure).toEqual({
        type: 'REDIS_ERROR',
        message: "RedisConnector 'cache' ran SET, which Redis refused: LOADING Redis is loading the dataset in memory",
      });
      expect(spans[0]?.attributes['db.response.status_code']).toBe('LOADING');
      const durations = telemetry.values('db.client.operation.duration');
      expect(
        durations.map(({ attributes }) => [attributes['error.type'], attributes['db.response.status_code']]),
      ).toEqual([
        ['REDIS_ERROR', 'LOADING'],
        [undefined, undefined],
      ]);
      expect(durations[0]?.attributes).not.toHaveProperty('tessere.block.type');
      expect(durations[0]?.options).toEqual({ description: 'Duration of database client operations', duration: true });
      expect(JSON.stringify([telemetry.spans, durations])).not.toMatch(/secret/);
    });

    it("holds the wait for a connection in each attempt's span, which fails when none is made", async () => {
      url = await closedPort();
      const cache = traced({ verify: false, timeout: 200, retryCount: 1 });
      await cache.connect();

      await expect(failure(cache.do({ command: 'GET', key: 'k' }))).resolves.toMatchObject({
        code: 'REDIS_CONNECTION',
      });

      const spans = telemetry.spans;
      expect(spans.map(({ name, kind, failure: failed }) => [name, kind, failed?.type])).toEqual([
        ['RedisConnector(@cache)', 'client', 'REDIS_CONNECTION'],
        ['RedisConnector(@cache)', 'client', 'REDIS_CONNECTION'],
      ]);
      for (const { startTime, endTime } of spans) {
        expect((endTime ?? 0) - startTime).toBeGreaterThanOrEqual(150);
      }
    });

    it('records no span for a request it refuses, which sends nothing', async () => {
      const cache = traced({ readOnly: true });
      await cache.connect();

      await expect(failure(cache.do({ command: 'SET', key: 'k', value: 'v' }))).resolves.toMatchObject({
        code: 'REDIS_READ_ONLY',
      });

      expect(telemetry.spans).toEqual([]);
    });

    it('names its span the same way for every command', async () => {
      const cache = traced();
      await cache.connect();
      await cache.do({ command: 'GET', key: 'k' });
      await cache.do({ command: 'HGETALL', key: 'cart' });
      expect(telemetry.spans.map(({ name, attributes }) => [name, attributes['db.operation.name']])).toEqual([
        ['RedisConnector(@cache)', 'GET'],
        ['RedisConnector(@cache)', 'HGETALL'],
      ]);
    });

    it('records nothing while telemetry is off', async () => {
      telemetry = new RecordingTelemetry(false);
      const cache = traced();
      await cache.connect();
      await cache.do({ command: 'GET', key: 'k' });
      expect(telemetry.spans).toEqual([]);
      expect(telemetry.measurements).toEqual([]);
    });
  });

  describe('capture of calls (OBS-014)', () => {
    async function captured(capturing: RecordingTelemetry, config: Partial<RedisConnectorConfig> = {}) {
      const made = new RedisConnector('cache', { url, timeout: 1000, ...config }, logger(logged), emitter(emitted), {
        telemetry: capturing.handle('RedisConnector', 'cache'),
      });
      connectors.push(made);
      await made.connect();
      return made;
    }

    it("captures the causes of the error an attempt failed with, Redis's text as it gave it, and no key or value", async () => {
      const capturing = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
      const cache = await captured(capturing);
      await cache.do({ command: 'SET', key: 'secret-key', value: 'secret-value' });
      fake.answer = () => ({ error: "ERR value 'secret-value' is not an integer or out of range" });
      await failure(cache.do({ command: 'INCRBY', key: 'secret-key', by: 2 }));

      const [set, incr] = capturing.spans;
      expect(set?.captured.map(({ kind }) => kind)).toEqual(['calls']);
      expect(set?.attributes).not.toHaveProperty(['tessere.error.causes']);
      expect(incr?.failure?.message).not.toContain('secret-value');
      expect(incr?.attributes['tessere.error.causes']).toEqual([
        "ERR value 'secret-value' is not an integer or out of range",
      ]);
      expect(Object.keys(incr?.attributes ?? {}).filter((name) => name.startsWith('db.query.parameter'))).toEqual([]);
      expect(JSON.stringify(set?.attributes)).not.toMatch(/secret/);
    });

    it("captures under 'failed' only on an attempt that failed, and nothing of a reply the connector refuses", async () => {
      const capturing = new RecordingTelemetry(true, { capture: ['calls'] });
      const cache = await captured(capturing);
      await cache.do({ command: 'GET', key: 'k' });
      expect(capturing.captureCalls).toBe(1);
      expect(capturing.capturesBuilt).toBe(0);
      fake.answer = () => 9_007_199_254_740_993n;
      await expect(failure(cache.do({ command: 'INCRBY', key: 'k', by: 2 }))).resolves.toMatchObject({
        code: 'REDIS_INVALID_VALUE',
      });

      expect(capturing.capturesBuilt).toBe(1);
      expect(capturing.spans[1]?.failure?.type).toBe('REDIS_INVALID_VALUE');
      expect(capturing.spans[1]?.attributes).not.toHaveProperty(['tessere.error.causes']);
    });

    it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
      const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
      const otherCache = await captured(other);
      const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
      const offCache = await captured(off);
      fake.answer = () => ({ error: 'ERR no' });
      await failure(otherCache.do({ command: 'GET', key: 'k' }));
      expect(other.captureCalls).toBe(0);
      expect(other.spans[0]?.attributes).not.toHaveProperty(['tessere.error.causes']);

      await failure(offCache.do({ command: 'GET', key: 'k' }));
      expect(off.captureCalls).toBe(0);
      expect(off.capturesBuilt).toBe(0);
      expect(off.spans).toEqual([]);
    });
  });

  it('leaves what a message quotes out of it', () => {
    expect(redacted(`ERR 'a' and "b" but not c`)).toBe(`ERR '…' and "…" but not c`);
  });
});
