import { Buffer } from 'node:buffer';
import { ExpressionError } from './Expression';
import type { Util, UtilEntry } from './Util';

/**
 * The name on `util` that Tessere keeps for its own helpers, which every
 * engine that takes helpers has, whatever the distribution mounts (CORE-053).
 */
export const STD_UTIL = 'std';

// What a part of a URL can be made of.
type Scalar = string | number | boolean;

function isScalar(value: unknown): value is Scalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// The text a helper is given, which must be a string.
function textOf(helper: string, value: unknown): string {
  if (typeof value !== 'string') {
    throw new ExpressionError(`util.std.${helper} needs a string`);
  }
  return value;
}

// A value percent-encoded as encodeURIComponent does, which fails only for
// text that isn't well-formed Unicode.
function percentEncoded(helper: string, value: Scalar): string {
  try {
    return encodeURIComponent(value);
  } catch {
    throw new ExpressionError(
      `util.std.${helper} can't encode text that isn't well-formed Unicode, such as half of a surrogate pair`,
    );
  }
}

function encode(value: unknown): string {
  if (!isScalar(value)) {
    throw new ExpressionError('util.std.url.encode needs text, a number or a boolean');
  }
  return percentEncoded('url.encode', value);
}

function decode(value: unknown): string {
  const text = textOf('url.decode', value);
  try {
    return decodeURIComponent(text);
  } catch {
    throw new ExpressionError(
      "util.std.url.decode can't decode the text: it has a % that doesn't start an escape of UTF-8, as %20 or %C3%A9 do",
    );
  }
}

function query(values: unknown): string {
  if (!isPlainObject(values)) {
    throw new ExpressionError(
      'util.std.url.query needs an object of the values of the query, as util.std.url.query({ q: "tea" })',
    );
  }
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? (value as unknown[]) : [value]) {
      if (item === undefined || item === null) {
        continue;
      }
      if (!isScalar(item)) {
        throw new ExpressionError(
          `util.std.url.query can't put ${Array.isArray(item) ? 'a list in a list' : 'an object'} in a query: give '${key}' text, a number, a boolean or a list of them`,
        );
      }
      pairs.push(`${percentEncoded('url.query', key)}=${percentEncoded('url.query', item)}`);
    }
  }
  return pairs.join('&');
}

function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) {
    if (typeof child === 'object' && child !== null) {
      deepFreeze(child as object);
    }
  }
  return Object.freeze(value);
}

// Tessere's own helpers, which expressions find on `util.std` (CORE-053):
// only what Node.js itself gives, nothing that differs between runs, and
// functions that take and give plain values, never an object of Node.js such
// as a Buffer.
const STD = deepFreeze({
  url: { encode, decode, query },
  base64: {
    encode: (value: unknown): string => Buffer.from(textOf('base64.encode', value)).toString('base64'),
    decode: (value: unknown): string => Buffer.from(textOf('base64.decode', value), 'base64').toString(),
  },
});

const STD_ENTRY: UtilEntry = {
  value: STD,
  description: "Tessere's own helpers, which every engine of every distribution has.",
  descriptions: {
    'url.encode':
      'Percent-encodes text, a number or a boolean for a part of a URL, such as a path segment or a value of its query, as encodeURIComponent does: util.std.url.encode("a b&c") is "a%20b%26c".',
    'url.decode':
      'The text that percent-encoded text holds, as decodeURIComponent gives it: util.std.url.decode("a%20b") is "a b". Text with a % that starts no escape of UTF-8 fails the expression.',
    'url.query':
      'A query string, without its ?, of the values of an object, each percent-encoded, leaving out undefined and null and repeating the key for each item of a list: util.std.url.query({ q: "a b", tag: [1, 2] }) is "q=a%20b&tag=1&tag=2".',
    'base64.encode': 'The Base64 of the UTF-8 bytes of text, with padding: util.std.base64.encode("tea") is "dGVh".',
    'base64.decode': 'The text that Base64 holds, read as UTF-8: util.std.base64.decode("dGVh") is "tea".',
  },
  varies: false,
};

/**
 * The helpers to give an engine: Tessere's own, as `std`, and those the
 * distribution mounts (CORE-053), so that every engine that takes helpers
 * has `util.std`, also one that the distribution mounts none on.
 *
 * @throws Error if the distribution's helpers name one `std`, which is
 *   Tessere's own.
 */
export function withStd(util: Util): Util {
  if (Object.hasOwn(util, STD_UTIL)) {
    throw new Error(
      `util.${STD_UTIL} is Tessere's own, with the helpers every distribution has: give the helper another name`,
    );
  }
  return { [STD_UTIL]: STD_ENTRY, ...util };
}
