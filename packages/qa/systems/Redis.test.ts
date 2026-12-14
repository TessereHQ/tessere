import { connect as connectSocket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { RedisConnector } from '@tessere/connector-redis';
import type { RedisConnectorConfig, RedisConnectorRequest } from '@tessere/connector-redis';
import { HOST, portOf, startService, USERS } from './Systems';

jest.setTimeout(60_000);

// The Redis connector against Redis itself (NFR-024): signing in, when a key
// expires, what a command does to a key that is there, a lock that many want
// at once, and what Redis still does for a command that timed out. Each test
// has a key prefix of its own.

const port = portOf('redis');
const url = `redis://${HOST}:${String(port)}`;
const { password } = USERS.redis;

// A theatre's seats, each held for one guest for ten minutes.
const SCRIPT = `Service
  name = "Seats in Redis"

  Config
    port = %env(PORT)%
    redis_url = %env(REDIS_URL)%
    redis_password = %secret(REDIS_PASSWORD)%

  RedisConnector(seats)
    Config
      url = {{ config.redis_url }}
      password = {{ config.redis_password }}
      keyPrefix = "theatre:"

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "${HOST}"

    Routes
      Route(hold)
        method = "POST"
        path = "/seats/{seat}/hold"

        Handlers
          Handler
            Workflow(@hold)
              params
                seat = {{ request.params.seat }}
                guest = {{ request.body?.guest }}

            Responders
              Responder(held)
                condition = {{ workflow.held }}
                statusCode = 201
                body = {{ workflow }}
              Responder(taken)
                statusCode = 409
                body = {{ workflow }}

      Route(seat)
        method = "GET"
        path = "/seats/{seat}"

        Handlers
          Handler
            Workflow(@get)
              params
                seat = {{ request.params.seat }}

            Responders
              Responder(held)
                condition = {{ workflow.hold !== null }}
                body = {{ workflow.hold }}
              Responder(free)
                statusCode = 404

      Route(release)
        method = "DELETE"
        path = "/seats/{seat}/hold"

        Handlers
          Handler
            Workflow(@release)
              params
                seat = {{ request.params.seat }}

            Responders
              Responder(released)
                condition = {{ workflow.released }}
                statusCode = 204
              Responder(free)
                statusCode = 404

  Workflow(hold)
    Params
      seat: string
      guest: string

    Result
      held: boolean
      ms: integer

      resolver = {{ ({ held: state.hold.value, ms: state.left.value }) }}

    Steps
      ConnectorStep(hold)
        connector = @seats
        options
          command = "SET"
          key = ["seat", {{ params.seat }}]
          value
            guest = {{ params.guest }}
          format = "json"
          condition = "NX"
          ttl = 600000

      ConnectorStep(left)
        connector = @seats
        options
          command = "PTTL"
          key = ["seat", {{ params.seat }}]

  Workflow(get)
    Params
      seat: string

    Result
      hold: any

      resolver = {{ ({ hold: state.hold.value }) }}

    Steps
      ConnectorStep(hold)
        connector = @seats
        options
          command = "GET"
          key = ["seat", {{ params.seat }}]
          format = "json"

  Workflow(release)
    Params
      seat: string

    Result
      released: boolean

      resolver = {{ ({ released: state.released.value === 1 }) }}

    Steps
      ConnectorStep(released)
        connector = @seats
        options
          command = "DEL"
          key = ["seat", {{ params.seat }}]
`;

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

// A connector that is connected, as it is when a service starts, with the
// password unless it is given another way to sign in.
async function connect(config: RedisConnectorConfig = {}, signIn: RedisConnectorConfig = { password }) {
  const retried: unknown[] = [];
  const nothing = () => undefined;
  const connector = new RedisConnector(
    'redis',
    { url, timeout: 5000, ...signIn, ...config },
    { trace: nothing, debug: nothing, info: nothing, warn: nothing, error: nothing, fatal: nothing },
    { emit: (name, data) => (name === 'call.retried' ? retried.push(data) : undefined) },
  );
  await connector.connect();
  closing.push(() => connector.close());
  const run = async (command: string, rest: Omit<RedisConnectorRequest, 'command'>) =>
    (await connector.do({ command, ...rest })).value;
  return { run, retried };
}

// Sends Redis a command that the connector doesn't have, and gives its
// reply, of one line.
function send(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connectSocket(port, HOST);
    let replies = '';
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      replies += chunk.toString();
      // The reply to AUTH, then the command's.
      const [, reply, rest] = replies.split('\r\n');
      if (reply !== undefined && rest !== undefined) {
        socket.destroy();
        resolve(reply);
      }
    });
    socket.write(`AUTH ${password}\r\n${command}\r\n`);
  });
}

describe('Redis', () => {
  it('keeps what a script is sent over HTTP, and holds a seat for one of many at once', async () => {
    const service = await startService(SCRIPT, { REDIS_URL: url, REDIS_PASSWORD: password });
    closing.push(() => service.close());

    expect(await service.call('GET', '/seats/B12')).toEqual({ status: 404 });
    const all = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        service.call('POST', '/seats/B12/hold', { guest: `guest ${String(index)}` }),
      ),
    );
    const winner = all.findIndex(({ status }) => status === 201);
    expect(all.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(all.filter(({ status }) => status === 409)).toHaveLength(19);
    // Each is told how long the one hold still lasts.
    for (const { body } of all) {
      const { ms } = body as { ms: number };
      expect(ms).toBeGreaterThan(500_000);
      expect(ms).toBeLessThanOrEqual(600_000);
    }

    expect(await service.call('GET', '/seats/B12')).toEqual({
      status: 200,
      body: { guest: `guest ${String(winner)}` },
    });
    expect(await service.call('DELETE', '/seats/B12/hold')).toEqual({ status: 204 });
    expect((await service.call('POST', '/seats/B12/hold', { guest: 'late' })).status).toBe(201);
  });

  it('signs in with the password, and stops the start without it', async () => {
    const { run } = await connect();
    expect(await run('EXISTS', { key: 'nothing' })).toBe(0);
    await expect(connect({}, { password: 'wrong' })).rejects.toMatchObject({
      code: 'REDIS_PERMISSION',
      redisError: 'WRONGPASS',
    });
    await expect(connect({}, {})).rejects.toMatchObject({ code: 'REDIS_PERMISSION', redisError: 'NOAUTH' });
  });

  it('gives the milliseconds that a key has left, -1 without an expiry and -2 without the key', async () => {
    const { run } = await connect({ keyPrefix: 'left:' });
    expect(await run('PTTL', { key: 'nothing' })).toBe(-2);
    await run('SET', { key: 'kept', value: 'x' });
    expect(await run('PTTL', { key: 'kept' })).toBe(-1);

    await run('SET', { key: 'short', value: 'x', ttl: 300 });
    expect(await run('GET', { key: 'short' })).toBe('x');
    await sleep(600);
    expect(await run('GET', { key: 'short' })).toBeNull();
  });

  it('keeps the expiry of a key that a command changes, and drops it when SET writes it anew', async () => {
    const { run } = await connect({ keyPrefix: 'expiry:' });
    const changes: Record<string, Omit<RedisConnectorRequest, 'command' | 'key'>> = {
      INCRBY: {},
      HSET: { fields: { a: 1 } },
      HINCRBY: { field: 'a' },
      SADD: { values: ['a'] },
      RPUSH: { values: ['a'] },
      ZADD: { members: [{ value: 'a', score: 1 }] },
    };
    for (const [command, rest] of Object.entries(changes)) {
      const key = ['changed', command];
      await run(command, { ...rest, key });
      expect(await run('PEXPIRE', { key, ttl: 60_000 })).toBe(true);
      await run(command, { ...rest, key });
      expect(await run('PTTL', { key })).toBeGreaterThan(50_000);
    }

    await run('SET', { key: 'anew', value: 'x', ttl: 60_000 });
    await run('SET', { key: 'anew', value: 'y' });
    expect(await run('PTTL', { key: 'anew' })).toBe(-1);
  });

  it('sets a key that is not there with NX, for exactly one of many at once', async () => {
    const { run } = await connect({ keyPrefix: 'lock:' });
    const all = await Promise.all(
      Array.from({ length: 50 }, (_, index) => run('SET', { key: 'lock', value: index, condition: 'NX' })),
    );
    expect(all.filter((value) => value === true)).toHaveLength(1);
    expect(all.filter((value) => value === false)).toHaveLength(49);
    expect(await run('SET', { key: 'nothing', value: 1, condition: 'XX' })).toBe(false);
  });

  it('keeps a stream near its maxLength, not at it', async () => {
    const { run } = await connect({ keyPrefix: 'stream:' });
    for (let n = 0; n < 150; n += 1) {
      const id = await run('XADD', { key: 'readings', fields: { n }, maxLength: 10 });
      expect(id).toMatch(/^\d+-\d+$/);
    }
    // Redis drops entries a block at a time, 100 as it is configured.
    const length = Number((await send('XLEN stream:readings')).slice(1));
    expect(length).toBeGreaterThan(10);
    expect(length).toBeLessThan(150);
  });

  it('gives what it wrote as text, or as data with json, and nothing as null or empty', async () => {
    const { run } = await connect({ keyPrefix: 'types:' });
    await run('SET', { key: 'number', value: 5 });
    await run('SET', { key: 'flag', value: true });
    await run('HSET', { key: 'hash', fields: { a: 2 } });
    expect(await run('GET', { key: 'number' })).toBe('5');
    expect(await run('GET', { key: 'number', format: 'json' })).toBe(5);
    expect(await run('GET', { key: 'flag' })).toBe('true');
    expect(await run('GET', { key: 'flag', format: 'json' })).toBe(true);
    expect(await run('HGETALL', { key: 'hash' })).toEqual({ a: '2' });
    expect(await run('HGETALL', { key: 'hash', format: 'json' })).toEqual({ a: 2 });

    await run('ZADD', {
      key: 'scores',
      members: ['a', 'b', 'c'].map((value, index) => ({ value, score: index + 1.5 })),
    });
    expect(await run('ZRANGE', { key: 'scores', min: 2, max: 3.5, reverse: true, withScores: true })).toEqual([
      { value: 'c', score: 3.5 },
      { value: 'b', score: 2.5 },
    ]);

    const key = 'nothing';
    expect(await run('GET', { key })).toBeNull();
    expect(await run('HMGET', { key, fields: ['a', 'b'] })).toEqual([null, null]);
    expect(await run('HGETALL', { key })).toEqual({});
    expect(await run('LRANGE', { key })).toEqual([]);
    expect(await run('LPOP', { key })).toBeNull();
    expect(await run('LPOP', { key, count: 2 })).toBeNull();
    expect(await run('ZSCORE', { key, value: 'a' })).toBeNull();
  });

  it('says that a key is of another type, or holds no number, and that a number is beyond 2^53', async () => {
    const { run } = await connect({ keyPrefix: 'refused:' });
    await run('HSET', { key: 'hash', fields: { a: 1 } });
    await expect(run('INCRBY', { key: 'hash' })).rejects.toMatchObject({
      code: 'REDIS_WRONG_TYPE',
      redisError: 'WRONGTYPE',
    });
    await run('SET', { key: 'word', value: 'north' });
    await expect(run('INCRBY', { key: 'word' })).rejects.toMatchObject({ code: 'REDIS_ERROR', redisError: 'ERR' });

    // Redis counts with 64 bits: it added, and only the answer is refused.
    await run('SET', { key: 'huge', value: '9007199254740991' });
    await expect(run('INCRBY', { key: 'huge', by: 2 })).rejects.toMatchObject({ code: 'REDIS_INVALID_VALUE' });
    expect(await run('GET', { key: 'huge' })).toBe('9007199254740993');
  });

  it('sends a read that timed out again, and not a write, which Redis still runs', async () => {
    const { run } = await connect({ keyPrefix: 'late:' });
    const impatient = { keyPrefix: 'late:', timeout: 400, retryCount: 5 };
    const writer = await connect(impatient);
    const reader = await connect(impatient);

    expect(await send('CLIENT PAUSE 1500 ALL')).toBe('+OK');
    await expect(writer.run('INCRBY', { key: 'count' })).rejects.toMatchObject({ code: 'REDIS_TIMEOUT' });
    expect(writer.retried).toEqual([]);
    await sleep(2000);
    expect(await run('GET', { key: 'count' })).toBe('1');

    expect(await send('CLIENT PAUSE 900 ALL')).toBe('+OK');
    expect(await reader.run('GET', { key: 'count' })).toBe('1');
    expect(reader.retried).not.toEqual([]);
  });
});
