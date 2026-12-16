import { describe, expect, it } from '@jest/globals';
import type { Call, CallContext, RedisConnectorRequest } from './Commands';
import { REDIS_COMMANDS, callOf, commandOf, isRedisCommand, writes } from './Commands';
import type { RedisErrorCode } from './Errors';
import { Problem } from './Errors';

// The command table on its own: what each command takes, the arguments it
// sends, and how its reply is read. RedisConnector.test.ts sends them to a
// stand-in for Redis's server.

const CONTEXT: CallContext = { keyPrefix: '', maxItems: 1000 };

function call(request: RedisConnectorRequest, context: Partial<CallContext> = {}): Call {
  return callOf(request, { ...CONTEXT, ...context });
}

function args(request: RedisConnectorRequest, context: Partial<CallContext> = {}): readonly string[] {
  return call(request, context).args;
}

// The code and message of the problem a function throws.
function problem(fn: () => unknown): { code: RedisErrorCode; message: string } {
  try {
    fn();
  } catch (error) {
    if (error instanceof Problem) {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error('nothing was thrown');
}

describe('callOf', () => {
  describe('keys', () => {
    it('sends a key written as a text as it is, after the keyPrefix', () => {
      expect(args({ command: 'GET', key: 'visits' })).toEqual(['GET', 'visits']);
      expect(args({ command: 'GET', key: 'a:b%c' }, { keyPrefix: 'shop:' })).toEqual(['GET', 'shop:a:b%c']);
    });

    it('joins the parts of a key with colons, a number as its JSON', () => {
      expect(args({ command: 'GET', key: ['cart', 42, 'items'] }, { keyPrefix: 'shop:' })).toEqual([
        'GET',
        'shop:cart:42:items',
      ]);
      expect(args({ command: 'GET', key: ['score', 1.5] })).toEqual(['GET', 'score:1.5']);
    });

    it('escapes a colon and a percent sign in a part, so that no part adds a part', () => {
      expect(args({ command: 'GET', key: ['cart', '1:items'] })).toEqual(['GET', 'cart:1%3Aitems']);
      expect(args({ command: 'GET', key: ['cart', '100%:x'] })).toEqual(['GET', 'cart:100%25%3Ax']);
    });

    it('refuses a part that is empty, or neither a text nor a number, as a value of the run', () => {
      expect(problem(() => call({ command: 'GET', key: ['cart', ''] }))).toEqual({
        code: 'REDIS_INVALID_VALUE',
        message: "part 2 of the key must be a text that isn't empty, or a number",
      });
      expect(problem(() => call({ command: 'GET', key: ['cart', null] })).code).toBe('REDIS_INVALID_VALUE');
      expect(problem(() => call({ command: 'GET', key: ['cart', { id: 1 }] })).code).toBe('REDIS_INVALID_VALUE');
      expect(problem(() => call({ command: 'GET', key: ['cart', Number.NaN] })).code).toBe('REDIS_INVALID_VALUE');
    });

    it('refuses a key that is empty, a list of no parts, or neither a text nor a list', () => {
      expect(problem(() => call({ command: 'GET', key: '' }))).toEqual({
        code: 'REDIS_INVALID_REQUEST',
        message: 'key is empty',
      });
      expect(problem(() => call({ command: 'GET', key: [] })).message).toBe('key is a list of no parts');
      expect(problem(() => call({ command: 'GET', key: 42 })).message).toBe('key must be a text, or a list of parts');
    });

    it('writes a channel as a key, without the keyPrefix', () => {
      expect(args({ command: 'PUBLISH', channel: ['orders', 'a:b'], value: 'hi' }, { keyPrefix: 'shop:' })).toEqual([
        'PUBLISH',
        'orders:a%3Ab',
        'hi',
      ]);
      expect(problem(() => call({ command: 'PUBLISH', channel: [], value: 'hi' })).message).toBe(
        'channel is a list of no parts',
      );
    });
  });

  describe('requests', () => {
    it('refuses what is not an object, and a command it does not run, without naming it', () => {
      expect(problem(() => callOf(undefined, CONTEXT))).toEqual({
        code: 'REDIS_INVALID_REQUEST',
        message: 'the request must be an object',
      });
      expect(problem(() => call({ command: 'FLUSHALL' })).message).toBe(
        'command must be one of the commands the connector runs, such as GET or HSET',
      );
      expect(problem(() => call({ command: 'get', key: 'k' })).code).toBe('REDIS_INVALID_REQUEST');
    });

    it('refuses a field it does not know, one the command does not take, and one the command needs that is missing', () => {
      expect(problem(() => call({ command: 'GET', key: 'k', args: ['x'] } as RedisConnectorRequest)).message).toBe(
        "the request has args, which the connector doesn't take",
      );
      expect(problem(() => call({ command: 'GET', key: 'k', ttl: 10 })).message).toBe("GET doesn't take ttl");
      expect(problem(() => call({ command: 'SET', key: 'k' })).message).toBe('SET needs value');
      expect(problem(() => call({ command: 'PUBLISH', value: 'x' })).message).toBe('PUBLISH needs channel');
    });

    it('takes a field that is undefined as not given, as an optional value of a run is', () => {
      expect(args({ command: 'SET', key: 'k', value: 'v', ttl: undefined, condition: undefined })).toEqual([
        'SET',
        'k',
        'v',
      ]);
    });

    it('refuses a format it does not know, and a null one', () => {
      expect(problem(() => call({ command: 'GET', key: 'k', format: 'xml' })).message).toBe(
        'format must be one of text, json',
      );
      expect(problem(() => call({ command: 'GET', key: 'k', format: null }))).toEqual({
        code: 'REDIS_INVALID_REQUEST',
        message: 'format must be one of text, json',
      });
    });

    it('names the commands it runs, and those that write', () => {
      expect(REDIS_COMMANDS).toHaveLength(37);
      expect(isRedisCommand('HGETALL')).toBe(true);
      expect(isRedisCommand('EVAL')).toBe(false);
      expect(commandOf({ command: 'LPOP' })).toBe('LPOP');
      expect(commandOf({ command: 'EVAL' })).toBeUndefined();
      expect(commandOf('GET')).toBeUndefined();
      expect(REDIS_COMMANDS.filter((command) => !writes(command))).toEqual([
        'GET',
        'EXISTS',
        'PTTL',
        'HGET',
        'HMGET',
        'HGETALL',
        'HEXISTS',
        'HLEN',
        'LRANGE',
        'LLEN',
        'SISMEMBER',
        'SMEMBERS',
        'SCARD',
        'ZSCORE',
        'ZRANGE',
        'ZCARD',
      ]);
    });
  });

  describe('values', () => {
    it('writes a text as it is, and a number or a boolean as its JSON, with format text', () => {
      expect(args({ command: 'SET', key: 'k', value: 'hello' })).toEqual(['SET', 'k', 'hello']);
      expect(args({ command: 'SET', key: 'k', value: 42 })).toEqual(['SET', 'k', '42']);
      expect(args({ command: 'SET', key: 'k', value: true })).toEqual(['SET', 'k', 'true']);
    });

    it('refuses anything else with format text, as a value of the run', () => {
      for (const value of [{ a: 1 }, [1], null, Number.POSITIVE_INFINITY]) {
        expect(problem(() => call({ command: 'SET', key: 'k', value }))).toEqual({
          code: 'REDIS_INVALID_VALUE',
          message: 'value must be a text, a number or a boolean with format text; format json writes other data',
        });
      }
    });

    it('writes any data as its JSON with format json, and refuses what is not data', () => {
      expect(args({ command: 'SET', key: 'k', value: { a: [1, 'x', null, true] }, format: 'json' })).toEqual([
        'SET',
        'k',
        '{"a":[1,"x",null,true]}',
      ]);
      expect(args({ command: 'SET', key: 'k', value: 'x', format: 'json' })).toEqual(['SET', 'k', '"x"']);
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      const cases: [unknown, string][] = [
        [new Date(0), 'values.0'],
        [{ n: Number.NaN }, 'values.0.n'],
        [cyclic, 'values.0.self'],
        [undefined, 'values.0'],
        [() => 1, 'values.0'],
        [{ items: [1, 2, undefined] }, 'values.0.items.2'],
      ];
      for (const [value, where] of cases) {
        expect(problem(() => call({ command: 'SADD', key: 'k', values: [value], format: 'json' }))).toEqual({
          code: 'REDIS_INVALID_VALUE',
          message: `${where} isn't JSON data`,
        });
      }
      const bare = Object.assign(Object.create(null) as object, { a: 1 });
      expect(args({ command: 'SET', key: 'k', value: bare, format: 'json' })).toEqual(['SET', 'k', '{"a":1}']);
    });

    it('leaves out the keys of an object that are undefined with format json, as JSON does', () => {
      expect(args({ command: 'SET', key: 'k', value: { a: 1, b: undefined }, format: 'json' })).toEqual([
        'SET',
        'k',
        '{"a":1}',
      ]);
      expect(
        args({
          command: 'HSET',
          key: 'k',
          fields: { order: { id: 7, note: undefined, tags: [{ x: undefined }] } },
          format: 'json',
        }),
      ).toEqual(['HSET', 'k', 'order', '{"id":7,"tags":[{}]}']);
      expect(
        problem(() => call({ command: 'HSET', key: 'k', fields: { a: 1, note: undefined }, format: 'json' })),
      ).toEqual({
        code: 'REDIS_INVALID_VALUE',
        message: "fields.note isn't JSON data",
      });
    });

    it('reads a value as text, or as JSON, and null for none', () => {
      expect(call({ command: 'GET', key: 'k' }).read('{"a":1}')).toBe('{"a":1}');
      expect(call({ command: 'GET', key: 'k', format: 'json' }).read('{"a":1}')).toEqual({ a: 1 });
      expect(call({ command: 'GET', key: 'k', format: 'json' }).read(null)).toBeNull();
    });

    it("refuses a value Redis holds that isn't JSON, saying when Redis ran a command that writes", () => {
      expect(problem(() => call({ command: 'GET', key: 'k', format: 'json' }).read('not json'))).toEqual({
        code: 'REDIS_INVALID_VALUE',
        message: "Redis holds a value that isn't JSON, which format json reads",
      });
      expect(problem(() => call({ command: 'LPOP', key: 'k', format: 'json' }).read('x')).message).toBe(
        "Redis holds a value that isn't JSON, which format json reads; Redis ran the command",
      );
    });

    it('refuses a reply that is not a value where a value must be, as a server that is not Redis could give', () => {
      expect(problem(() => call({ command: 'GET', key: 'k' }).read(['a']))).toEqual({
        code: 'REDIS_ERROR',
        message: "Redis gave a reply that isn't a value",
      });
      expect(problem(() => call({ command: 'LPOP', key: 'k' }).read({})).message).toBe(
        "Redis gave a reply that isn't a value; Redis ran the command",
      );
    });

    it('refuses a whole number beyond 2^53, and a number that is not finite', () => {
      expect(call({ command: 'INCRBY', key: 'k' }).read('9007199254740991')).toBe(9_007_199_254_740_991);
      expect(problem(() => call({ command: 'INCRBY', key: 'k' }).read('9007199254740993'))).toEqual({
        code: 'REDIS_INVALID_VALUE',
        message: "Redis gave a whole number that can't be given exactly, beyond 2^53; Redis ran the command",
      });
      expect(problem(() => call({ command: 'ZSCORE', key: 'k', value: 'a' }).read('inf'))).toEqual({
        code: 'REDIS_INVALID_VALUE',
        message: "Redis gave a number that JSON can't hold, such as inf",
      });
    });
  });

  describe('commands', () => {
    it('GET, SET, DEL and EXISTS', () => {
      expect(args({ command: 'SET', key: 'k', value: 'v', ttl: 1500, condition: 'NX' })).toEqual([
        'SET',
        'k',
        'v',
        'PX',
        '1500',
        'NX',
      ]);
      expect(args({ command: 'SET', key: 'k', value: 'v', condition: 'XX' })).toEqual(['SET', 'k', 'v', 'XX']);
      expect(call({ command: 'SET', key: 'k', value: 'v' }).read('OK')).toBe(true);
      expect(call({ command: 'SET', key: 'k', value: 'v', condition: 'NX' }).read(null)).toBe(false);
      expect(problem(() => call({ command: 'SET', key: 'k', value: 'v', condition: 'GT' })).message).toBe(
        'condition must be NX or XX',
      );
      expect(args({ command: 'DEL', key: 'k' })).toEqual(['DEL', 'k']);
      expect(call({ command: 'DEL', key: 'k' }).read('1')).toBe(1);
      expect(call({ command: 'EXISTS', key: 'k' }).read('0')).toBe(0);
    });

    it('PEXPIRE, PERSIST and PTTL, in milliseconds', () => {
      expect(args({ command: 'PEXPIRE', key: 'k', ttl: 60_000 })).toEqual(['PEXPIRE', 'k', '60000']);
      expect(call({ command: 'PEXPIRE', key: 'k', ttl: 1 }).read('1')).toBe(true);
      expect(call({ command: 'PEXPIRE', key: 'k', ttl: 1 }).read('0')).toBe(false);
      expect(call({ command: 'PERSIST', key: 'k' }).read('1')).toBe(true);
      expect(call({ command: 'PTTL', key: 'k' }).read('-2')).toBe(-2);
      for (const ttl of [0, -5, 1.5, '100']) {
        expect(problem(() => call({ command: 'PEXPIRE', key: 'k', ttl }))).toEqual({
          code: 'REDIS_INVALID_REQUEST',
          message: 'ttl must be a whole number of milliseconds, 1 or more',
        });
      }
    });

    it('INCRBY by a whole number, and INCRBYFLOAT by any, 1 if not given', () => {
      expect(args({ command: 'INCRBY', key: 'k' })).toEqual(['INCRBY', 'k', '1']);
      expect(args({ command: 'INCRBY', key: 'k', by: -3 })).toEqual(['INCRBY', 'k', '-3']);
      expect(problem(() => call({ command: 'INCRBY', key: 'k', by: 1.5 })).message).toBe('by must be a whole number');
      expect(args({ command: 'INCRBYFLOAT', key: 'k', by: 0.25 })).toEqual(['INCRBYFLOAT', 'k', '0.25']);
      expect(args({ command: 'INCRBYFLOAT', key: 'k' })).toEqual(['INCRBYFLOAT', 'k', '1']);
      expect(problem(() => call({ command: 'INCRBYFLOAT', key: 'k', by: '2' })).message).toBe('by must be a number');
      for (const command of ['INCRBY', 'INCRBYFLOAT']) {
        expect(problem(() => call({ command, key: 'k', by: null }))).toEqual({
          code: 'REDIS_INVALID_REQUEST',
          message: command === 'INCRBY' ? 'by must be a whole number' : 'by must be a number',
        });
      }
      expect(call({ command: 'INCRBYFLOAT', key: 'k' }).read('10.75')).toBe(10.75);
    });

    it('the commands of hashes', () => {
      expect(args({ command: 'HGET', key: 'k', field: 'name' })).toEqual(['HGET', 'k', 'name']);
      expect(args({ command: 'HGET', key: 'k', field: 7 })).toEqual(['HGET', 'k', '7']);
      expect(problem(() => call({ command: 'HGET', key: 'k', field: true }))).toEqual({
        code: 'REDIS_INVALID_VALUE',
        message: 'field must be named by a text or a number',
      });
      expect(args({ command: 'HMGET', key: 'k', fields: ['a', 2] })).toEqual(['HMGET', 'k', 'a', '2']);
      expect(call({ command: 'HMGET', key: 'k', fields: ['a', 'b'], format: 'json' }).read(['1', null])).toEqual([
        1,
        null,
      ]);
      expect(problem(() => call({ command: 'HMGET', key: 'k', fields: [] })).message).toBe(
        'fields of HMGET must be a list of at least one',
      );
      expect(problem(() => call({ command: 'HDEL', key: 'k', fields: [{}] })).message).toBe(
        'fields.0 must be named by a text or a number',
      );
      expect(args({ command: 'HSET', key: 'k', fields: { name: 'Ann', visits: 3 } })).toEqual([
        'HSET',
        'k',
        'name',
        'Ann',
        'visits',
        '3',
      ]);
      expect(args({ command: 'HSET', key: 'k', fields: { tags: ['a'] }, format: 'json' })).toEqual([
        'HSET',
        'k',
        'tags',
        '["a"]',
      ]);
      expect(problem(() => call({ command: 'HSET', key: 'k', fields: {} })).message).toBe(
        'fields of HSET must be an object of at least one field and its value',
      );
      expect(problem(() => call({ command: 'HSET', key: 'k', fields: ['a'] })).code).toBe('REDIS_INVALID_REQUEST');
      expect(problem(() => call({ command: 'HSET', key: 'k', fields: { a: {} } })).message).toBe(
        'fields.a must be a text, a number or a boolean with format text; format json writes other data',
      );
      expect(call({ command: 'HSET', key: 'k', fields: { a: 1 } }).read('1')).toBe(1);
      expect(args({ command: 'HDEL', key: 'k', fields: ['a'] })).toEqual(['HDEL', 'k', 'a']);
      expect(call({ command: 'HEXISTS', key: 'k', field: 'a' }).read('1')).toBe(true);
      expect(args({ command: 'HINCRBY', key: 'k', field: 'a', by: 5 })).toEqual(['HINCRBY', 'k', 'a', '5']);
      expect(problem(() => call({ command: 'HINCRBY', key: 'k', field: 'a', by: null })).message).toBe(
        'by must be a whole number',
      );
      expect(args({ command: 'HLEN', key: 'k' })).toEqual(['HLEN', 'k']);
    });

    it('HGETALL, as an object of its fields, of no more than maxItems', () => {
      const all = call({ command: 'HGETALL', key: 'k' }, { maxItems: 2 });
      expect(all.read(['a', '1', 'b', 'x'])).toEqual({ a: '1', b: 'x' });
      expect(all.read([])).toEqual({});
      expect(call({ command: 'HGETALL', key: 'k', format: 'json' }).read(['__proto__', '{"x":1}'])).toEqual(
        JSON.parse('{"__proto__":{"x":1}}'),
      );
      expect(problem(() => all.read(['a', '1', 'b', '2', 'c', '3']))).toEqual({
        code: 'REDIS_TOO_MANY_ITEMS',
        message: 'Redis gave 3 items, more than maxItems, 2',
      });
    });

    it('the commands of lists', () => {
      expect(args({ command: 'LPUSH', key: 'k', values: ['a', 1] })).toEqual(['LPUSH', 'k', 'a', '1']);
      expect(args({ command: 'RPUSH', key: 'k', values: [{ a: 1 }], format: 'json' })).toEqual([
        'RPUSH',
        'k',
        '{"a":1}',
      ]);
      expect(problem(() => call({ command: 'RPUSH', key: 'k', values: 'a' })).message).toBe(
        'values of RPUSH must be a list of at least one',
      );
      expect(args({ command: 'LPOP', key: 'k' })).toEqual(['LPOP', 'k']);
      expect(call({ command: 'LPOP', key: 'k' }).read('a')).toBe('a');
      expect(call({ command: 'LPOP', key: 'k' }).read(null)).toBeNull();
      expect(args({ command: 'RPOP', key: 'k', count: 2 })).toEqual(['RPOP', 'k', '2']);
      expect(call({ command: 'RPOP', key: 'k', count: 2 }).read(['a', 'b'])).toEqual(['a', 'b']);
      expect(call({ command: 'RPOP', key: 'k', count: 2 }).read(null)).toBeNull();
      expect(problem(() => call({ command: 'LPOP', key: 'k', count: 0 })).message).toBe(
        'count must be a whole number, 1 or more',
      );
      expect(problem(() => call({ command: 'LPOP', key: 'k', count: 3 }, { maxItems: 2 }))).toEqual({
        code: 'REDIS_TOO_MANY_ITEMS',
        message: 'count, 3, is more than maxItems, 2',
      });
      expect(args({ command: 'LRANGE', key: 'k' })).toEqual(['LRANGE', 'k', '0', '-1']);
      expect(args({ command: 'LRANGE', key: 'k', start: 2, stop: 5 })).toEqual(['LRANGE', 'k', '2', '5']);
      expect(call({ command: 'LRANGE', key: 'k', format: 'json' }).read(['1', '"a"'])).toEqual([1, 'a']);
      expect(call({ command: 'LRANGE', key: 'k' }).read(undefined)).toEqual([]);
      expect(problem(() => call({ command: 'LRANGE', key: 'k' }, { maxItems: 1 }).read(['a', 'b'])).code).toBe(
        'REDIS_TOO_MANY_ITEMS',
      );
      expect(args({ command: 'LTRIM', key: 'k', start: 0, stop: 99 })).toEqual(['LTRIM', 'k', '0', '99']);
      expect(call({ command: 'LTRIM', key: 'k', start: 0, stop: 99 }).read('OK')).toBe(true);
      expect(problem(() => call({ command: 'LTRIM', key: 'k', start: 0 })).message).toBe('LTRIM needs stop');
      expect(problem(() => call({ command: 'LRANGE', key: 'k', start: 'a' })).message).toBe(
        'start must be a whole number',
      );
      expect(args({ command: 'LLEN', key: 'k' })).toEqual(['LLEN', 'k']);
    });

    it('the commands of sets', () => {
      expect(args({ command: 'SADD', key: 'k', values: ['a', 'b'] })).toEqual(['SADD', 'k', 'a', 'b']);
      expect(args({ command: 'SREM', key: 'k', values: ['a'] })).toEqual(['SREM', 'k', 'a']);
      expect(args({ command: 'SISMEMBER', key: 'k', value: 'a' })).toEqual(['SISMEMBER', 'k', 'a']);
      expect(call({ command: 'SISMEMBER', key: 'k', value: 'a' }).read('0')).toBe(false);
      expect(call({ command: 'SMEMBERS', key: 'k' }).read(['b', 'a'])).toEqual(['b', 'a']);
      expect(call({ command: 'SCARD', key: 'k' }).read('2')).toBe(2);
    });

    it('the commands of sorted sets', () => {
      expect(
        args({
          command: 'ZADD',
          key: 'k',
          members: [
            { value: 'ann', score: 10 },
            { value: 'bob', score: 2.5 },
          ],
          condition: 'NX',
        }),
      ).toEqual(['ZADD', 'k', 'NX', '10', 'ann', '2.5', 'bob']);
      expect(problem(() => call({ command: 'ZADD', key: 'k', members: [{ score: 1 }] })).message).toBe(
        'members.0 must be an object with a value and a score',
      );
      expect(problem(() => call({ command: 'ZADD', key: 'k', members: [{ value: 'a', score: '1' }] })).message).toBe(
        'members.0.score must be a number',
      );
      expect(args({ command: 'ZINCRBY', key: 'k', value: 'ann', by: 5 })).toEqual(['ZINCRBY', 'k', '5', 'ann']);
      expect(call({ command: 'ZINCRBY', key: 'k', value: 'ann' }).read('15')).toBe(15);
      expect(args({ command: 'ZSCORE', key: 'k', value: 'ann' })).toEqual(['ZSCORE', 'k', 'ann']);
      expect(call({ command: 'ZSCORE', key: 'k', value: 'ann' }).read('2.5')).toBe(2.5);
      expect(call({ command: 'ZSCORE', key: 'k', value: 'ann' }).read(null)).toBeNull();
      expect(args({ command: 'ZREM', key: 'k', values: ['ann'] })).toEqual(['ZREM', 'k', 'ann']);
      expect(args({ command: 'ZCARD', key: 'k' })).toEqual(['ZCARD', 'k']);
    });

    it('ZRANGE by place, from the highest score, with scores', () => {
      expect(args({ command: 'ZRANGE', key: 'k' })).toEqual(['ZRANGE', 'k', '0', '-1']);
      const top = { command: 'ZRANGE', key: 'k', start: 0, stop: 9, reverse: true, withScores: true } as const;
      expect(args(top)).toEqual(['ZRANGE', 'k', '0', '9', 'REV', 'WITHSCORES']);
      expect(call(top).read(['ann', '10', 'bob', '2.5'])).toEqual([
        { value: 'ann', score: 10 },
        { value: 'bob', score: 2.5 },
      ]);
      expect(problem(() => call(top, { maxItems: 1 }).read(['ann', '10', 'bob', '2.5'])).code).toBe(
        'REDIS_TOO_MANY_ITEMS',
      );
      expect(problem(() => call({ command: 'ZRANGE', key: 'k', reverse: 'yes' })).message).toBe(
        'reverse must be true or false',
      );
      for (const field of ['reverse', 'withScores']) {
        expect(problem(() => call({ command: 'ZRANGE', key: 'k', [field]: null }))).toEqual({
          code: 'REDIS_INVALID_REQUEST',
          message: `${field} must be true or false`,
        });
      }
    });

    it('ZRANGE by score, with no more than maxItems + 1 unless the step gives a count', () => {
      expect(args({ command: 'ZRANGE', key: 'k', min: 5 }, { maxItems: 10 })).toEqual([
        'ZRANGE',
        'k',
        '5',
        '+inf',
        'BYSCORE',
        'LIMIT',
        '0',
        '11',
      ]);
      expect(args({ command: 'ZRANGE', key: 'k', min: 1, max: 2.5, offset: 20, count: 10, reverse: true })).toEqual([
        'ZRANGE',
        'k',
        '2.5',
        '1',
        'BYSCORE',
        'REV',
        'LIMIT',
        '20',
        '10',
      ]);
      expect(args({ command: 'ZRANGE', key: 'k', count: 3, withScores: true })).toEqual([
        'ZRANGE',
        'k',
        '-inf',
        '+inf',
        'BYSCORE',
        'LIMIT',
        '0',
        '3',
        'WITHSCORES',
      ]);
      expect(problem(() => call({ command: 'ZRANGE', key: 'k', start: 0, max: 3 })).message).toBe(
        'ZRANGE takes start and stop, or min, max, offset and count, not both',
      );
      expect(problem(() => call({ command: 'ZRANGE', key: 'k', min: Number.NaN })).message).toBe(
        'min must be a number',
      );
      expect(problem(() => call({ command: 'ZRANGE', key: 'k', offset: -1 })).message).toBe(
        'offset must be a whole number, 0 or more',
      );
    });

    it('PUBLISH and XADD', () => {
      expect(args({ command: 'PUBLISH', channel: 'orders', value: { id: 1 }, format: 'json' })).toEqual([
        'PUBLISH',
        'orders',
        '{"id":1}',
      ]);
      expect(call({ command: 'PUBLISH', channel: 'orders', value: 'x' }).read('3')).toBe(3);
      expect(args({ command: 'XADD', key: 'events', fields: { type: 'paid', total: 12.5 } })).toEqual([
        'XADD',
        'events',
        '*',
        'type',
        'paid',
        'total',
        '12.5',
      ]);
      expect(args({ command: 'XADD', key: 'events', fields: { a: 1 }, maxLength: 1000 })).toEqual([
        'XADD',
        'events',
        'MAXLEN',
        '~',
        '1000',
        '*',
        'a',
        '1',
      ]);
      expect(call({ command: 'XADD', key: 'events', fields: { a: 1 } }).read('1764770400000-0')).toBe(
        '1764770400000-0',
      );
      expect(problem(() => call({ command: 'XADD', key: 'events', fields: { a: 1 }, maxLength: 0 })).message).toBe(
        'maxLength must be a whole number, 1 or more',
      );
    });
  });
});
