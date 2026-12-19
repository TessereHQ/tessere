import { Buffer } from 'node:buffer';
import { createHash, createHmac } from 'node:crypto';
import { ExpressionError } from './Expression';
import { DATE } from './StdDate';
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

// The text a helper is given, which must be a string, and which of its
// arguments it is, for a helper that takes more than one.
function textOf(helper: string, value: unknown, argument?: string): string {
  if (typeof value !== 'string') {
    throw new ExpressionError(`util.std.${helper} needs a string${argument === undefined ? '' : ` as ${argument}`}`);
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

// The encodings a digest can be given in, the first by default.
const ENCODINGS = ['hex', 'base64', 'base64url'] as const;

type Encoding = (typeof ENCODINGS)[number];

function encodingOf(helper: string, value: unknown): Encoding {
  if (value === undefined) {
    return 'hex';
  }
  if (!(ENCODINGS as readonly unknown[]).includes(value)) {
    throw new ExpressionError(
      `util.std.${helper} gives its digest in "hex", "base64" or "base64url": give one of them as its encoding, or none for "hex"`,
    );
  }
  return value as Encoding;
}

// The digest of text's UTF-8 bytes.
function hash(algorithm: 'sha256' | 'sha512' | 'sha1' | 'md5', text: unknown, encoding: unknown): string {
  const helper = `hash.${algorithm}`;
  const data = textOf(helper, text);
  return createHash(algorithm).update(data, 'utf8').digest(encodingOf(helper, encoding));
}

// How an HMAC's key can be written, the first by default: as text, whose
// UTF-8 bytes are the key, or as the bytes themselves in hex or Base64.
const KEY_ENCODINGS = ['text', 'hex', 'base64', 'base64url'] as const;

type KeyEncoding = (typeof KEY_ENCODINGS)[number];

// What each way of writing a key in bytes is made of, for its error.
const KEY_FORMS: Record<Exclude<KeyEncoding, 'text'>, string> = {
  hex: 'hex, as { key: "hex" } says it is: give it as an even number of the digits 0-9 and a-f, in either case',
  base64:
    'Base64, as { key: "base64" } says it is: give it exactly as Base64 writes its bytes, in letters, digits, + and /, with = only as padding at its end',
  base64url:
    'Base64url, as { key: "base64url" } says it is: give it exactly as Base64url writes its bytes, in letters, digits, - and _, with = only as padding at its end',
};

function keyEncodingOf(helper: string, value: unknown): KeyEncoding {
  if (value === undefined) {
    return 'text';
  }
  if (!(KEY_ENCODINGS as readonly unknown[]).includes(value)) {
    throw new ExpressionError(
      `util.std.${helper} reads its key as "text", "hex", "base64" or "base64url": give one of them as key, or none for "text"`,
    );
  }
  return value as KeyEncoding;
}

// What an HMAC's last argument says: the encoding of its digest, as text, or
// an object of its options, the digest's encoding and how its key is written.
function hmacOptions(helper: string, value: unknown): { encoding: Encoding; key: KeyEncoding } {
  if (value === undefined || typeof value === 'string') {
    return { encoding: encodingOf(helper, value), key: 'text' };
  }
  if (!isPlainObject(value)) {
    throw new ExpressionError(
      `util.std.${helper} takes as its last argument the encoding of its digest, as "base64", or an object of its options, as { key: "hex" }`,
    );
  }
  for (const name of Object.keys(value)) {
    if (name !== 'encoding' && name !== 'key') {
      throw new ExpressionError(`util.std.${helper} has no option '${name}': its options are encoding and key`);
    }
  }
  return { encoding: encodingOf(helper, value.encoding), key: keyEncodingOf(helper, value.key) };
}

// The bytes of a key, read strictly: Node.js itself skips what it can't
// read, such as an odd hex digit, a space or a character of the other
// Base64 alphabet, so the key must be exactly as its encoding writes its
// bytes, with or without the padding of Base64. Its errors never hold it.
function keyOf(helper: string, key: string, encoding: KeyEncoding): string | Buffer {
  if (encoding === 'text') {
    return key;
  }
  const bytes = Buffer.from(key, encoding);
  const written = bytes.toString(encoding).replace(/=+$/, '');
  const valid =
    encoding === 'hex'
      ? /^(?:[0-9a-f]{2})*$/i.test(key)
      : key === written || key === written.padEnd(Math.ceil(written.length / 4) * 4, '=');
  if (!valid) {
    throw new ExpressionError(`util.std.${helper}'s key isn't ${KEY_FORMS[encoding]}`);
  }
  return bytes;
}

// The HMAC of text's UTF-8 bytes, with a key's, or with the bytes that the
// key writes in hex or Base64, if its options say so.
function hmac(algorithm: 'sha256' | 'sha512', key: unknown, text: unknown, options: unknown): string {
  const helper = `hmac.${algorithm}`;
  const secret = textOf(helper, key, 'its key');
  const data = textOf(helper, text, 'its text');
  const { encoding, key: written } = hmacOptions(helper, options);
  return createHmac(algorithm, keyOf(helper, secret, written))
    .update(data, 'utf8')
    .digest(encoding);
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
// only what Node.js itself gives, and Temporal, which Node.js 24 doesn't give
// yet, nothing that differs between runs, and functions that take and give
// plain values, never an object of Node.js such as a Buffer or a Hash, or of
// Temporal.
const STD = deepFreeze({
  url: { encode, decode, query },
  base64: {
    encode: (value: unknown): string => Buffer.from(textOf('base64.encode', value)).toString('base64'),
    decode: (value: unknown): string => Buffer.from(textOf('base64.decode', value), 'base64').toString(),
  },
  hash: {
    sha256: (text: unknown, encoding?: unknown): string => hash('sha256', text, encoding),
    sha512: (text: unknown, encoding?: unknown): string => hash('sha512', text, encoding),
    sha1: (text: unknown, encoding?: unknown): string => hash('sha1', text, encoding),
    md5: (text: unknown, encoding?: unknown): string => hash('md5', text, encoding),
  },
  hmac: {
    sha256: (key: unknown, text: unknown, options?: unknown): string => hmac('sha256', key, text, options),
    sha512: (key: unknown, text: unknown, options?: unknown): string => hmac('sha512', key, text, options),
  },
  date: DATE,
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
    'hash.sha256':
      'The SHA-256 digest of the UTF-8 bytes of text, in lower-case hex, or in "base64" or "base64url" if its second argument says so: util.std.hash.sha256("abc") is "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".',
    'hash.sha512':
      'The SHA-512 digest of the UTF-8 bytes of text, in lower-case hex, or in "base64" or "base64url" if its second argument says so: util.std.hash.sha512(text, "base64").',
    'hash.sha1':
      'The SHA-1 digest of the UTF-8 bytes of text, in hex, "base64" or "base64url", as hash.sha256 gives its own: util.std.hash.sha1("abc") is "a9993e364706816aba3e25717850c26c9cd0d89d". Only for a system that asks for SHA-1, never for security, which it no longer gives.',
    'hash.md5':
      'The MD5 digest of the UTF-8 bytes of text, in hex, "base64" or "base64url", as hash.sha256 gives its own: util.std.hash.md5("abc") is "900150983cd24fb0d6963f7d28e17f72". Only for a system that asks for MD5, never for security, which it no longer gives.',
    'hmac.sha256':
      'The HMAC-SHA256 of the UTF-8 bytes of text with a key, such as a signature an API asks for, in lower-case hex, or in "base64" or "base64url" if its third argument says so. The key is text, whose UTF-8 bytes it uses, unless the third argument is an object of options, { encoding, key }, whose key says that the key writes its bytes in "hex", "base64" or "base64url", as a secret often does, or as the hex of another HMAC does: util.std.hmac.sha256("key", "The quick brown fox jumps over the lazy dog") is "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8", and so is util.std.hmac.sha256("6b6579", "The quick brown fox jumps over the lazy dog", { key: "hex" }).',
    'hmac.sha512':
      'The HMAC-SHA512 of the UTF-8 bytes of text with a key, in lower-case hex, or in "base64" or "base64url" if its third argument says so, or with options, { encoding, key }, as hmac.sha256 takes them: util.std.hmac.sha512(config.secret, text, { encoding: "base64url", key: "base64" }).',
    date: 'Dates and times, by Temporal. Each function takes a date as ISO 8601 text, epoch milliseconds or a Date, and gives a date as ISO text of the kind it was given: an instant, with Z or an offset, a zoned date-time, with its time zone in brackets, as [Europe/Amsterdam], a plain date, a plain time or a plain date-time. Epoch milliseconds and a Date are instants, in UTC. Text with an annotation other than its time zone\'s and [u-ca=iso8601], such as another calendar\'s, and text longer than 256 characters fail the expression. A duration is ISO 8601 text, as "P1DT2H", with each unit at most once, in order, or an object, as { days: 1, hours: 2 }. There is no current time: take it from the input.',
    'date.parse':
      'The date as ISO 8601 text of its own kind, keeping its offset or time zone, and epoch milliseconds or a Date as an instant in UTC: util.std.date.parse(1797672600000) is "2026-12-19T09:30:00Z". Text that is no date, or no day of the calendar, such as "2026-02-30", fails the expression, as does text longer than 256 characters, and text with an annotation other than its time zone\'s and [u-ca=iso8601], such as another calendar\'s, [u-ca=hebrew].',
    'date.isValid':
      'Whether a value is a date that the other functions read, where they would fail the expression: util.std.date.isValid("2026-02-30") is false.',
    'date.kind':
      'The kind of a date, "instant", "zoned", "date", "time" or "datetime": util.std.date.kind("2026-12-19") is "date".',
    'date.add':
      'The date a duration later, of the same kind. A zoned date-time keeps its wall-clock time across a change of its offset, and a month from 31 January is the last day of February: util.std.date.add("2026-03-28T12:00:00[Europe/Amsterdam]", { days: 1 }) is "2026-03-29T12:00:00+02:00[Europe/Amsterdam]".',
    'date.subtract':
      'The date a duration earlier, as add gives a later one: util.std.date.subtract("2026-12-19", "P1M") is "2026-11-19".',
    'date.diff':
      'The whole number of a unit from one date to another, truncated toward zero, and negative if the second is earlier, in years, months, weeks, days, hours, minutes, seconds or milliseconds: util.std.date.diff("2026-01-01", "2026-12-19", "days") is 352.',
    'date.between':
      'The duration from one date to another as ISO 8601 text, in years and less, or in hours and less between plain times, or up to the largest unit given: util.std.date.between("2026-01-01", "2026-12-19") is "P11M18D".',
    'date.compare':
      '-1, 0 or 1 as the first date is earlier than the second, the same, or later, as sort takes it. Two moments compare as the instants they are, whatever their time zones: util.std.date.compare("2026-01-01", "2026-12-19") is -1.',
    'date.isBefore':
      'Whether the first date is earlier than the second, or, given a unit, such as "day", whether the unit it is in is, in the time zone of the first: util.std.date.isBefore("2026-12-19T09:30:00Z", "2026-12-19T10:00:00Z") is true.',
    'date.isAfter':
      'Whether the first date is later than the second, or, given a unit, whether the unit it is in is, as isBefore: util.std.date.isAfter("2026-12-19", "2026-12-18") is true.',
    'date.isSame':
      'Whether two dates are the same moment, or, given a unit, in the same one, such as the same "day" or "month", in the time zone of the first: util.std.date.isSame("2026-12-19T09:30:00Z", "2026-12-19T23:00:00Z", "day") is true.',
    'date.startOf':
      'The start of the year, month, week, from Monday, day, hour, minute or second that a date is in, of the same kind: util.std.date.startOf("2026-12-19T09:30:00Z", "month") is "2026-12-01T00:00:00Z".',
    'date.endOf':
      'The last millisecond of the unit that a date is in, as startOf takes them, or the last day, for a plain date: util.std.date.endOf("2026-02-10", "month") is "2026-02-28".',
    'date.round':
      'A date rounded to a day, hour, minute, second or millisecond, half up, or by the mode given, such as "floor" or "ceil": util.std.date.round("2026-12-19T09:30:31Z", "minute") is "2026-12-19T09:31:00Z".',
    'date.set':
      'The date with fields set, of year, month, day, hour, minute, second and millisecond, as its kind has them: util.std.date.set("2026-12-19", { day: 1 }) is "2026-12-01". A field out of its range, such as a day past the end of its month, fails the expression.',
    'date.toZone':
      'A zoned date-time in a time zone: the same moment, the wall-clock time of a plain date-time there, or the start of the day of a plain date there: util.std.date.toZone("2026-12-19T09:30:00Z", "Asia/Tokyo") is "2026-12-19T18:30:00+09:00[Asia/Tokyo]".',
    'date.toInstant':
      'The instant of a moment, in UTC: util.std.date.toInstant("2026-12-19T10:30:00+01:00[Europe/Amsterdam]") is "2026-12-19T09:30:00Z".',
    'date.toPlainDate':
      'The plain date of a date, in its own time zone or offset, or in the time zone given: util.std.date.toPlainDate("2026-12-19T23:30:00Z", "Europe/Amsterdam") is "2026-12-20".',
    'date.toPlainTime':
      'The plain time of a date, as toPlainDate gives its date: util.std.date.toPlainTime("2026-12-19T09:30:00Z", "Europe/Amsterdam") is "10:30:00".',
    'date.toPlainDateTime':
      'The plain date-time of a date, as toPlainDate gives its date, and of a plain date at midnight: util.std.date.toPlainDateTime("2026-12-19") is "2026-12-19T00:00:00".',
    'date.parts':
      'The parts of a date, as its kind has them, in the time zone given, if any: year, month, day, hour, minute, second, millisecond, dayOfWeek, from 1 for Monday to 7 for Sunday, dayOfYear, weekOfYear and yearOfWeek of its ISO week, daysInMonth, daysInYear, inLeapYear, and a moment\'s offset and timeZone: util.std.date.parts("2026-12-19").dayOfWeek is 6.',
    'date.fromParts':
      'A date of its parts: year, month and day, with hour, minute, second and millisecond, or those alone, and a timeZone for a zoned date-time: util.std.date.fromParts({ year: 2026, month: 12, day: 19 }) is "2026-12-19".',
    'date.epoch':
      'The milliseconds since 1970-01-01T00:00:00Z of a moment: util.std.date.epoch("2026-12-19T09:30:00Z") is 1797672600000.',
    'date.fromEpoch':
      'The instant of epoch milliseconds, in UTC, or the zoned date-time in the time zone given: util.std.date.fromEpoch(1797672600000) is "2026-12-19T09:30:00Z".',
    'date.format':
      'A date written with a pattern of Day.js\'s tokens, in English, in its own time zone or offset, or in the one given: YYYY, YY, M, MM, MMM, MMMM, D, DD, Do, d, dd, ddd, dddd, H, HH, h, hh, k, kk, m, mm, s, ss, SSS, A, a, Z, ZZ, Q, W, WW, GGGG, X and x, with other text in brackets, as [at]: util.std.date.format("2026-12-19T09:30:00Z", "YYYY-MM-DD HH:mm", "Europe/Amsterdam") is "2026-12-19 10:30".',
    'date.formatLocale':
      'A date written for a locale by Intl.DateTimeFormat, with its options, such as dateStyle and timeStyle, "full", "long", "medium" or "short", or year, month, day, hour and minute: util.std.date.formatLocale("2026-12-19", "en-GB", { dateStyle: "full" }) is "Saturday, 19 December 2026". Without a style or a part, weekday, year, month, day, dayPeriod, hour, minute, second or fractionalSecondDigits, it writes the date, the time or both, as the kind has them, as Intl.DateTimeFormat does by default, also with era, hour12 or hourCycle: util.std.date.formatLocale("09:30", "en-GB") is "09:30:00". An option that is undefined is left out. A locale that Intl.DateTimeFormat has not, such as "zz", fails the expression, rather than writing for the host\'s.',
    'date.duration':
      'A duration as ISO 8601 text, of an object or of text: util.std.date.duration({ hours: 1, minutes: 30 }) is "PT1H30M".',
    'date.total':
      'The length of a duration in a unit, as a number with a fraction, counted from the date given as its third argument if it has years, months or weeks: util.std.date.total("PT1H30M", "minutes") is 90.',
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
