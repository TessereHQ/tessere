import { Problem } from './Errors';

/** How a step's values are written to Redis, and read from it. */
export type RedisFormat = 'text' | 'json';

/** The formats a step may give, `text` first, the default. */
export const REDIS_FORMATS: readonly RedisFormat[] = ['text', 'json'];

// Where a value isn't JSON data, as its path from `at`, such as
// `value.items.2`, or undefined when it is: text, a finite number, a boolean,
// null, and lists and plain objects of them, without a cycle. A key of an
// object that is undefined is left out, as JSON leaves it out; an undefined
// in a list isn't data.
function notData(value: unknown, at: string, seen: Set<object>): string | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return undefined;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? undefined : at;
  }
  if (typeof value !== 'object' || seen.has(value)) {
    return at;
  }
  const list = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!list && prototype !== Object.prototype && prototype !== null) {
    return at;
  }
  seen.add(value);
  try {
    for (const [key, item] of Object.entries(value)) {
      const where = item === undefined && !list ? undefined : notData(item, `${at}.${key}`, seen);
      if (where !== undefined) {
        return where;
      }
    }
    return undefined;
  } finally {
    seen.delete(value);
  }
}

/**
 * A value a step gives, as the text Redis keeps: for `text`, a text as it is,
 * and a number or a boolean as its JSON; for `json`, any data as its JSON,
 * without the keys of an object that are undefined.
 *
 * @param what Where the value is, for an error, such as `values.0`.
 * @throws Problem `REDIS_INVALID_VALUE` for a value the format can't write.
 */
export function writeValue(value: unknown, format: RedisFormat, what: string): string {
  if (format === 'json') {
    const where = notData(value, what, new Set());
    if (where !== undefined) {
      throw new Problem('REDIS_INVALID_VALUE', `${where} isn't JSON data`);
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return value;
  }
  if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  throw new Problem(
    'REDIS_INVALID_VALUE',
    `${what} must be a text, a number or a boolean with format text; format json writes other data`,
  );
}

/**
 * A value Redis gives, as the format says: `null` for none; for `text`, the
 * text as it is; for `json`, the data it is the JSON of.
 *
 * @param note Said after the problem, such as that Redis made a change.
 * @throws Problem `REDIS_INVALID_VALUE` for a value that isn't JSON.
 */
export function readValue(reply: unknown, format: RedisFormat, note = ''): unknown {
  if (reply === null || reply === undefined) {
    return null;
  }
  if (typeof reply !== 'string' && typeof reply !== 'number') {
    throw new Problem('REDIS_ERROR', `Redis gave a reply that isn't a value${note}`);
  }
  const text = String(reply);
  if (format === 'text') {
    return text;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Problem('REDIS_INVALID_VALUE', `Redis holds a value that isn't JSON, which format json reads${note}`);
  }
}

/**
 * A whole number Redis gives, which the client reads as its text.
 *
 * @throws Problem `REDIS_INVALID_VALUE` for one beyond 2^53, which JSON can't
 *   hold exactly.
 */
export function readWhole(reply: unknown, note = ''): number {
  const value = Number(reply);
  if (!Number.isSafeInteger(value)) {
    throw new Problem(
      'REDIS_INVALID_VALUE',
      `Redis gave a whole number that can't be given exactly, beyond 2^53${note}`,
    );
  }
  return value;
}

/**
 * A number Redis gives as text, such as a score.
 *
 * @throws Problem `REDIS_INVALID_VALUE` for one that isn't finite, such as `inf`.
 */
export function readNumber(reply: unknown, note = ''): number {
  const value = Number(reply);
  if (!Number.isFinite(value)) {
    throw new Problem('REDIS_INVALID_VALUE', `Redis gave a number that JSON can't hold, such as inf${note}`);
  }
  return value;
}
