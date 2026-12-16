import { Problem } from './Errors';
import { fieldOf, nameOf } from './Keys';
import type { RedisFormat } from './Values';
import { REDIS_FORMATS, readNumber, readValue, readWhole, writeValue } from './Values';

/** The commands a connector runs, as Redis names them. */
export const REDIS_COMMANDS = [
  'GET',
  'SET',
  'DEL',
  'EXISTS',
  'PEXPIRE',
  'PERSIST',
  'PTTL',
  'INCRBY',
  'INCRBYFLOAT',
  'HGET',
  'HMGET',
  'HGETALL',
  'HSET',
  'HDEL',
  'HEXISTS',
  'HINCRBY',
  'HLEN',
  'LPUSH',
  'RPUSH',
  'LPOP',
  'RPOP',
  'LRANGE',
  'LTRIM',
  'LLEN',
  'SADD',
  'SREM',
  'SISMEMBER',
  'SMEMBERS',
  'SCARD',
  'ZADD',
  'ZINCRBY',
  'ZSCORE',
  'ZREM',
  'ZRANGE',
  'ZCARD',
  'PUBLISH',
  'XADD',
] as const;

/** A command the connector runs. */
export type RedisCommand = (typeof REDIS_COMMANDS)[number];

/**
 * What a `ConnectorStep` gives the connector in its `options`: the command,
 * its key, or its channel, and what the command takes. Section 3 of the
 * proposal says which fields each command takes.
 */
export type RedisConnectorRequest = {
  readonly command: string;
  /** A text, or a list of parts, joined with `:`. */
  readonly key?: unknown;
  /** The channel of `PUBLISH`, written as a key is. */
  readonly channel?: unknown;
  readonly value?: unknown;
  readonly values?: unknown;
  /** The members of `ZADD`, each `{ value, score }`. */
  readonly members?: unknown;
  readonly field?: unknown;
  /** A list of names, or for `HSET` and `XADD`, an object of names and values. */
  readonly fields?: unknown;
  /** Milliseconds. */
  readonly ttl?: unknown;
  /** `NX` or `XX`. */
  readonly condition?: unknown;
  readonly by?: unknown;
  readonly count?: unknown;
  readonly start?: unknown;
  readonly stop?: unknown;
  readonly min?: unknown;
  readonly max?: unknown;
  readonly offset?: unknown;
  readonly reverse?: unknown;
  readonly withScores?: unknown;
  readonly maxLength?: unknown;
  /** `text`, the default, or `json`. */
  readonly format?: unknown;
};

/** A field of a request that one command may take and another not. */
type Field = Exclude<keyof RedisConnectorRequest, 'command' | 'format'>;

const FIELDS: ReadonlySet<string> = new Set<Field>([
  'key',
  'channel',
  'value',
  'values',
  'members',
  'field',
  'fields',
  'ttl',
  'condition',
  'by',
  'count',
  'start',
  'stop',
  'min',
  'max',
  'offset',
  'reverse',
  'withScores',
  'maxLength',
]);

/** What a call is made with: the connector's settings that change what it sends and gets. */
export type CallContext = {
  readonly keyPrefix: string;
  readonly maxItems: number;
};

/** A command ready to be sent, and how its reply is read. */
export type Call = {
  readonly command: RedisCommand;
  /** The command's name, then its arguments. */
  readonly args: readonly string[];
  /** Whether it writes, which `readOnly` refuses, and which isn't sent again once it may have run. */
  readonly writes: boolean;
  /**
   * Redis's reply as the step gets it.
   *
   * @throws Problem for a reply that can't be given, as JSON or within `maxItems`.
   */
  read(reply: unknown): unknown;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a value is a command the connector runs. */
export function isRedisCommand(value: unknown): value is RedisCommand {
  return typeof value === 'string' && (REDIS_COMMANDS as readonly string[]).includes(value);
}

// One request, read for its command: each field checked as it is read.
class Reader {
  // Said after a problem with the reply of a command that writes.
  readonly note: string;

  constructor(
    readonly command: RedisCommand,
    private readonly request: RedisConnectorRequest,
    readonly format: RedisFormat,
    readonly context: CallContext,
    writes: boolean,
  ) {
    this.note = writes ? '; Redis ran the command' : '';
  }

  has(field: Field): boolean {
    return this.request[field] !== undefined;
  }

  key(): string {
    return this.context.keyPrefix + nameOf(this.request.key, 'key');
  }

  channel(): string {
    return nameOf(this.request.channel, 'channel');
  }

  value(): string {
    return writeValue(this.request.value, this.format, 'value');
  }

  field(): string {
    return fieldOf(this.request.field, 'field');
  }

  values(): string[] {
    return this.list('values').map((value, index) => writeValue(value, this.format, `values.${String(index)}`));
  }

  // The names of `fields`, as a list.
  names(): string[] {
    return this.list('fields').map((name, index) => fieldOf(name, `fields.${String(index)}`));
  }

  // The names and values of `fields`, as an object, one after the other.
  pairs(): string[] {
    const { fields } = this.request;
    if (!isRecord(fields) || Object.keys(fields).length === 0) {
      throw new Problem(
        'REDIS_INVALID_REQUEST',
        `fields of ${this.command} must be an object of at least one field and its value`,
      );
    }
    return Object.entries(fields).flatMap(([name, value]) => [name, writeValue(value, this.format, `fields.${name}`)]);
  }

  // The scores and values of `members`, one after the other, as ZADD takes them.
  members(): string[] {
    return this.list('members').flatMap((member, index) => {
      const at = `members.${String(index)}`;
      if (!isRecord(member) || !Object.hasOwn(member, 'value')) {
        throw new Problem('REDIS_INVALID_REQUEST', `${at} must be an object with a value and a score`);
      }
      const { score } = member;
      if (typeof score !== 'number' || !Number.isFinite(score)) {
        throw new Problem('REDIS_INVALID_REQUEST', `${at}.score must be a number`);
      }
      return [JSON.stringify(score), writeValue(member.value, this.format, `${at}.value`)];
    });
  }

  // A whole number, at least `minimum`, or `fallback` when the request
  // doesn't give one. A null is given, and fails.
  whole(field: Field, fallback: number, minimum = Number.NEGATIVE_INFINITY): number {
    const given = this.request[field];
    const value = given === undefined ? fallback : given;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
      const least = minimum === Number.NEGATIVE_INFINITY ? '' : `, ${String(minimum)} or more`;
      throw new Problem('REDIS_INVALID_REQUEST', `${field} must be a whole number${least}`);
    }
    return value;
  }

  // A finite number as Redis reads it, or `fallback` when the request doesn't
  // give one.
  number(field: Field, fallback: string): string {
    const value = this.request[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Problem('REDIS_INVALID_REQUEST', `${field} must be a number`);
    }
    return JSON.stringify(value);
  }

  ttl(): string {
    const value = this.request.ttl;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      throw new Problem('REDIS_INVALID_REQUEST', 'ttl must be a whole number of milliseconds, 1 or more');
    }
    return String(value);
  }

  // A boolean, or false when the request doesn't give one. A null is given,
  // and fails.
  flag(field: 'reverse' | 'withScores'): boolean {
    const given = this.request[field];
    const value = given === undefined ? false : given;
    if (typeof value !== 'boolean') {
      throw new Problem('REDIS_INVALID_REQUEST', `${field} must be true or false`);
    }
    return value;
  }

  // `NX` or `XX`, as the request's `condition` gives it, or nothing.
  condition(): string[] {
    const { condition } = this.request;
    if (condition === undefined) {
      return [];
    }
    if (condition !== 'NX' && condition !== 'XX') {
      throw new Problem('REDIS_INVALID_REQUEST', 'condition must be NX or XX');
    }
    return [condition];
  }

  // Redis's reply, read.

  readValue(reply: unknown): unknown {
    return readValue(reply, this.format, this.note);
  }

  readWhole(reply: unknown): number {
    return readWhole(reply, this.note);
  }

  readNumber(reply: unknown): number {
    return readNumber(reply, this.note);
  }

  // A list Redis gives, of no more than maxItems items, each a value; or of
  // pairs, each made into one item.
  readList(reply: unknown, pairs = false): unknown[] {
    const items: unknown[] = Array.isArray(reply) ? reply : [];
    const count = pairs ? Math.floor(items.length / 2) : items.length;
    if (count > this.context.maxItems) {
      throw new Problem(
        'REDIS_TOO_MANY_ITEMS',
        `Redis gave ${String(count)} items, more than maxItems, ${String(this.context.maxItems)}${this.note}`,
      );
    }
    if (!pairs) {
      return items.map((item) => this.readValue(item));
    }
    const read: unknown[] = [];
    for (let at = 0; at + 1 < items.length; at += 2) {
      read.push([items[at], items[at + 1]]);
    }
    return read;
  }

  private list(field: 'values' | 'fields' | 'members'): readonly unknown[] {
    const value = this.request[field];
    if (!Array.isArray(value) || value.length === 0) {
      throw new Problem('REDIS_INVALID_REQUEST', `${field} of ${this.command} must be a list of at least one`);
    }
    return value;
  }
}

/** What a command takes, what it sends, and how its reply is read. */
type Entry = {
  readonly writes: boolean;
  /** The fields it needs. */
  readonly needs: readonly Field[];
  /** The fields it may take besides. */
  readonly may?: readonly Field[];
  args(request: Reader): string[];
  read(reply: unknown, request: Reader): unknown;
};

const key = (request: Reader): string[] => [request.key()];
const value = (reply: unknown, request: Reader): unknown => request.readValue(reply);
const whole = (reply: unknown, request: Reader): number => request.readWhole(reply);
const yes = (reply: unknown, request: Reader): boolean => request.readWhole(reply) === 1;
const list = (reply: unknown, request: Reader): unknown[] => request.readList(reply);
const ok = (reply: unknown): boolean => reply !== null;

const reads = (read: Entry['read'] = whole): Entry => ({ writes: false, needs: ['key'], args: key, read });
const pushes: Entry = {
  writes: true,
  needs: ['key', 'values'],
  args: (request) => [request.key(), ...request.values()],
  read: whole,
};
const pops: Entry = {
  writes: true,
  needs: ['key'],
  may: ['count'],
  args: (request) => {
    if (!request.has('count')) {
      return [request.key()];
    }
    const count = request.whole('count', 1, 1);
    // Popping takes what it gives, so a count of more than maxItems is
    // refused before anything is taken and lost.
    if (count > request.context.maxItems) {
      throw new Problem(
        'REDIS_TOO_MANY_ITEMS',
        `count, ${String(count)}, is more than maxItems, ${String(request.context.maxItems)}`,
      );
    }
    return [request.key(), String(count)];
  },
  read: (reply, request) =>
    request.has('count') ? (reply === null ? null : request.readList(reply)) : request.readValue(reply),
};

const COMMANDS: Readonly<Record<RedisCommand, Entry>> = {
  GET: reads(value),
  SET: {
    writes: true,
    needs: ['key', 'value'],
    may: ['ttl', 'condition'],
    args: (request) => [
      request.key(),
      request.value(),
      ...(request.has('ttl') ? ['PX', request.ttl()] : []),
      ...request.condition(),
    ],
    read: ok,
  },
  DEL: { writes: true, needs: ['key'], args: key, read: whole },
  EXISTS: reads(),
  PEXPIRE: {
    writes: true,
    needs: ['key', 'ttl'],
    args: (request) => [request.key(), request.ttl()],
    read: yes,
  },
  PERSIST: { writes: true, needs: ['key'], args: key, read: yes },
  PTTL: reads(),
  INCRBY: {
    writes: true,
    needs: ['key'],
    may: ['by'],
    args: (request) => [request.key(), String(request.whole('by', 1))],
    read: whole,
  },
  INCRBYFLOAT: {
    writes: true,
    needs: ['key'],
    may: ['by'],
    args: (request) => [request.key(), request.number('by', '1')],
    read: (reply, request) => request.readNumber(reply),
  },
  HGET: {
    writes: false,
    needs: ['key', 'field'],
    args: (request) => [request.key(), request.field()],
    read: value,
  },
  HMGET: {
    writes: false,
    needs: ['key', 'fields'],
    args: (request) => [request.key(), ...request.names()],
    read: list,
  },
  HGETALL: reads((reply, request) =>
    Object.fromEntries(
      (request.readList(reply, true) as [unknown, unknown][]).map(([name, item]) => [
        String(name),
        request.readValue(item),
      ]),
    ),
  ),
  HSET: {
    writes: true,
    needs: ['key', 'fields'],
    args: (request) => [request.key(), ...request.pairs()],
    read: whole,
  },
  HDEL: {
    writes: true,
    needs: ['key', 'fields'],
    args: (request) => [request.key(), ...request.names()],
    read: whole,
  },
  HEXISTS: {
    writes: false,
    needs: ['key', 'field'],
    args: (request) => [request.key(), request.field()],
    read: yes,
  },
  HINCRBY: {
    writes: true,
    needs: ['key', 'field'],
    may: ['by'],
    args: (request) => [request.key(), request.field(), String(request.whole('by', 1))],
    read: whole,
  },
  HLEN: reads(),
  LPUSH: pushes,
  RPUSH: pushes,
  LPOP: pops,
  RPOP: pops,
  LRANGE: {
    writes: false,
    needs: ['key'],
    may: ['start', 'stop'],
    args: (request) => [request.key(), String(request.whole('start', 0)), String(request.whole('stop', -1))],
    read: list,
  },
  LTRIM: {
    writes: true,
    needs: ['key', 'start', 'stop'],
    args: (request) => [request.key(), String(request.whole('start', 0)), String(request.whole('stop', -1))],
    read: ok,
  },
  LLEN: reads(),
  SADD: pushes,
  SREM: pushes,
  SISMEMBER: {
    writes: false,
    needs: ['key', 'value'],
    args: (request) => [request.key(), request.value()],
    read: yes,
  },
  SMEMBERS: reads(list),
  SCARD: reads(),
  ZADD: {
    writes: true,
    needs: ['key', 'members'],
    may: ['condition'],
    args: (request) => [request.key(), ...request.condition(), ...request.members()],
    read: whole,
  },
  ZINCRBY: {
    writes: true,
    needs: ['key', 'value'],
    may: ['by'],
    args: (request) => [request.key(), request.number('by', '1'), request.value()],
    read: (reply, request) => request.readNumber(reply),
  },
  ZSCORE: {
    writes: false,
    needs: ['key', 'value'],
    args: (request) => [request.key(), request.value()],
    read: (reply, request) => (reply === null ? null : request.readNumber(reply)),
  },
  ZREM: pushes,
  ZRANGE: {
    writes: false,
    needs: ['key'],
    may: ['start', 'stop', 'min', 'max', 'offset', 'count', 'reverse', 'withScores'],
    args: (request) => {
      const byScore = (['min', 'max', 'offset', 'count'] as const).some((field) => request.has(field));
      if (byScore && (request.has('start') || request.has('stop'))) {
        throw new Problem(
          'REDIS_INVALID_REQUEST',
          'ZRANGE takes start and stop, or min, max, offset and count, not both',
        );
      }
      const reverse = request.flag('reverse');
      const args = [request.key()];
      if (byScore) {
        const min = request.number('min', '-inf');
        const max = request.number('max', '+inf');
        // Taken from the highest score, Redis reads the bounds the other way.
        args.push(...(reverse ? [max, min] : [min, max]), 'BYSCORE', ...(reverse ? ['REV'] : []));
        const count = request.has('count')
          ? request.whole('count', 1, 1)
          : // No more than one beyond maxItems, which is enough to tell.
            request.context.maxItems + 1;
        args.push('LIMIT', String(request.whole('offset', 0, 0)), String(count));
      } else {
        args.push(String(request.whole('start', 0)), String(request.whole('stop', -1)), ...(reverse ? ['REV'] : []));
      }
      return request.flag('withScores') ? [...args, 'WITHSCORES'] : args;
    },
    read: (reply, request) =>
      request.flag('withScores')
        ? (request.readList(reply, true) as [unknown, unknown][]).map(([member, score]) => ({
            value: request.readValue(member),
            score: request.readNumber(score),
          }))
        : request.readList(reply),
  },
  ZCARD: reads(),
  PUBLISH: {
    writes: true,
    needs: ['channel', 'value'],
    args: (request) => [request.channel(), request.value()],
    read: whole,
  },
  XADD: {
    writes: true,
    needs: ['key', 'fields'],
    may: ['maxLength'],
    args: (request) => [
      request.key(),
      ...(request.has('maxLength') ? ['MAXLEN', '~', String(request.whole('maxLength', 1, 1))] : []),
      '*',
      ...request.pairs(),
    ],
    read: (reply) => String(reply),
  },
};

/** The command a request names, if it is one the connector runs. */
export function commandOf(request: unknown): RedisCommand | undefined {
  const command = isRecord(request) ? request.command : undefined;
  return isRedisCommand(command) ? command : undefined;
}

/** Whether a command writes, so that `readOnly` refuses it. */
export function writes(command: RedisCommand): boolean {
  return COMMANDS[command].writes;
}

/**
 * The call a request makes: its command, checked, with the arguments the
 * connector writes from its fields, and how its reply is read.
 *
 * @throws Problem `REDIS_INVALID_REQUEST` for a request the connector can't
 *   send; `REDIS_INVALID_VALUE` for a part of a key, a field or a value that
 *   can't be written; `REDIS_TOO_MANY_ITEMS` for a pop of more than
 *   `maxItems`.
 */
export function callOf(request: unknown, context: CallContext): Call {
  if (!isRecord(request)) {
    throw new Problem('REDIS_INVALID_REQUEST', 'the request must be an object');
  }
  const { command } = request;
  if (!isRedisCommand(command)) {
    throw new Problem(
      'REDIS_INVALID_REQUEST',
      'command must be one of the commands the connector runs, such as GET or HSET',
    );
  }
  const entry = COMMANDS[command];
  for (const [name, given] of Object.entries(request)) {
    if (given === undefined || name === 'command' || name === 'format') {
      continue;
    }
    if (!FIELDS.has(name)) {
      throw new Problem('REDIS_INVALID_REQUEST', `the request has ${name}, which the connector doesn't take`);
    }
    if (!entry.needs.includes(name as Field) && !(entry.may ?? []).includes(name as Field)) {
      throw new Problem('REDIS_INVALID_REQUEST', `${command} doesn't take ${name}`);
    }
  }
  for (const name of entry.needs) {
    if (request[name] === undefined) {
      throw new Problem('REDIS_INVALID_REQUEST', `${command} needs ${name}`);
    }
  }
  const format = request.format === undefined ? 'text' : request.format;
  if (!REDIS_FORMATS.includes(format as RedisFormat)) {
    throw new Problem('REDIS_INVALID_REQUEST', `format must be one of ${REDIS_FORMATS.join(', ')}`);
  }
  const reader = new Reader(command, request as RedisConnectorRequest, format as RedisFormat, context, entry.writes);
  return {
    command,
    args: [command, ...entry.args(reader)],
    writes: entry.writes,
    read: (reply) => entry.read(reply, reader),
  };
}
