import { Problem } from './Errors';

// A part of a key: `%` and `:` written as a URL writes them, so that a part a
// run gives can't add a part of its own.
function escaped(part: string): string {
  return part.replaceAll('%', '%25').replaceAll(':', '%3A');
}

/**
 * The name a request gives a key or a channel: a text the script wrote, as it
 * is; or a list of parts, each a text that isn't empty or a number, written
 * as its JSON, with `%` and `:` escaped, joined with `:`.
 *
 * @param field `key` or `channel`, for an error.
 * @throws Problem `REDIS_INVALID_REQUEST` for what is neither, an empty text
 *   or an empty list; `REDIS_INVALID_VALUE` for a part that can't be one.
 */
export function nameOf(name: unknown, field: 'key' | 'channel'): string {
  if (typeof name === 'string') {
    if (name === '') {
      throw new Problem('REDIS_INVALID_REQUEST', `${field} is empty`);
    }
    return name;
  }
  if (!Array.isArray(name)) {
    throw new Problem('REDIS_INVALID_REQUEST', `${field} must be a text, or a list of parts`);
  }
  const parts: readonly unknown[] = name;
  if (parts.length === 0) {
    throw new Problem('REDIS_INVALID_REQUEST', `${field} is a list of no parts`);
  }
  return parts
    .map((part, index) => {
      if (typeof part === 'string' && part !== '') {
        return escaped(part);
      }
      if (typeof part === 'number' && Number.isFinite(part)) {
        return JSON.stringify(part);
      }
      throw new Problem(
        'REDIS_INVALID_VALUE',
        `part ${String(index + 1)} of the ${field} must be a text that isn't empty, or a number`,
      );
    })
    .join(':');
}

/**
 * The name a request gives a field of a hash or a stream: a text, or a number,
 * written as its JSON.
 *
 * @param what What the name is, for an error, such as `a field of HSET`.
 * @throws Problem `REDIS_INVALID_VALUE` for anything else.
 */
export function fieldOf(field: unknown, what: string): string {
  if (typeof field === 'string') {
    return field;
  }
  if (typeof field === 'number' && Number.isFinite(field)) {
    return JSON.stringify(field);
  }
  throw new Problem('REDIS_INVALID_VALUE', `${what} must be named by a text or a number`);
}
