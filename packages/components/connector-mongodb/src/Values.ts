// Values in and out of MongoDB. A value a step gives is JSON data, and is
// sent as the BSON type of its own; a type JSON lacks, such as an ObjectId
// or a date, is named in the script, as { "$oid" = ":id" }, never by the
// value. What a step stores must be JSON data too, so each BSON value is
// converted here: an ObjectId to its hexadecimal digits, a date to ISO 8601
// in UTC, and a 64-bit integer or a decimal to a number only when the number
// is exact.
import { BSON, Decimal128, Long, ObjectId, UUID } from 'mongodb';

/** A value that can't be given as JSON data without changing it. */
export class UnsafeNumberError extends Error {
  constructor(
    readonly field: string,
    what: string,
  ) {
    super(`the field '${field}' holds ${what}: convert it to text in the query, as with $toString in a projection`);
    this.name = 'UnsafeNumberError';
  }
}

/** A value a step gives that MongoDB can't be sent as it is, or that isn't of the type the script names. */
export class ValueError extends Error {
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(`${path} ${reason}`);
    this.name = 'ValueError';
  }
}

/** The types a script names for a value: `{ "$oid" = ":id" }` and the like, as MongoDB's Extended JSON writes them. */
export type Typed = '$oid' | '$date' | '$numberLong' | '$numberDecimal' | '$uuid';

export const TYPED: ReadonlySet<string> = new Set<Typed>(['$oid', '$date', '$numberLong', '$numberDecimal', '$uuid']);

const NAME = /^[A-Za-z_$][\w$]*$/;
const HEX_ID = /^[0-9a-fA-F]{24}$/;
const INTEGER = /^-?\d+$/;
const UUID_TEXT = /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/;
// A day, which is UTC, or a time with its offset from UTC. A time without
// one would be read in the host's time zone.
const ISO_DATE = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/;
const LONG_MIN = -(2n ** 63n);
const LONG_MAX = 2n ** 63n - 1n;

/** Where a value is, as a path such as `params.order.items[0]`. */
export function child(path: string, key: string | number): string {
  if (typeof key === 'number') {
    return `${path}[${String(key)}]`;
  }
  return NAME.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

// Told by shape, not by prototype, since a value an expression gives may
// come from another realm.
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]' && !('_bsontype' in (value as object));
}

/**
 * A value of a step's params, as it is sent: a copy, so that nothing the
 * driver does to it, such as giving a document its `_id`, changes the
 * workflow's own. It must be JSON data, and hold no key that starts with
 * `$`, so that a value can never be an operator.
 *
 * @throws ValueError naming where in the value.
 */
export function dataOf(value: unknown, path: string): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ValueError(path, `is ${String(value)}, which JSON can't hold`);
    }
    return value;
  }
  if (value === undefined) {
    throw new ValueError(path, 'is undefined: give null for none');
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => dataOf(item, child(path, index)));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (key.startsWith('$')) {
          throw new ValueError(
            path,
            `holds the key '${key}': a value can't hold an operator, or a key that starts with $`,
          );
        }
        return [key, dataOf(item, child(path, key))];
      }),
    );
  }
  const kind = Object.prototype.toString.call(value).slice(8, -1).toLowerCase();
  throw new ValueError(
    path,
    `is ${kind === 'date' ? 'a Date' : `a ${typeof value === 'object' ? kind : typeof value}`}, which isn't JSON data${kind === 'date' ? ': give its ISO 8601 text, with { "$date" = ":name" } in the query' : ''}`,
  );
}

/**
 * A value as the type the script names for it.
 *
 * @throws ValueError if it isn't one, naming where.
 */
export function typedOf(type: Typed, value: unknown, path: string): unknown {
  switch (type) {
    case '$oid':
      if (typeof value !== 'string' || !HEX_ID.test(value)) {
        throw new ValueError(path, 'must be an ObjectId: 24 hexadecimal digits');
      }
      return ObjectId.createFromHexString(value);
    case '$date': {
      const time =
        typeof value === 'string' && ISO_DATE.test(value)
          ? Date.parse(value)
          : typeof value === 'number' && Number.isInteger(value)
            ? value
            : Number.NaN;
      const date = new Date(time);
      if (Number.isNaN(date.getTime())) {
        throw new ValueError(
          path,
          'must be a date: ISO 8601 text with its offset from UTC, as 2026-11-23T10:00:00Z, a day, as 2026-11-23, or milliseconds since 1970',
        );
      }
      return date;
    }
    case '$numberLong': {
      const digits =
        typeof value === 'string' && INTEGER.test(value)
          ? value
          : typeof value === 'number' && Number.isSafeInteger(value)
            ? String(value)
            : undefined;
      const number = digits === undefined ? undefined : BigInt(digits);
      if (number === undefined || number < LONG_MIN || number > LONG_MAX) {
        throw new ValueError(path, 'must be a 64-bit integer: a whole number, or its digits as text');
      }
      return Long.fromBigInt(number);
    }
    case '$numberDecimal':
      if ((typeof value === 'string' && value.trim() !== '') || (typeof value === 'number' && Number.isFinite(value))) {
        try {
          return Decimal128.fromString(String(value));
        } catch {
          // Reported below.
        }
      }
      throw new ValueError(path, 'must be a decimal: a number, or its digits as text, of at most 34 digits');
    case '$uuid':
      if (typeof value !== 'string' || !UUID_TEXT.test(value)) {
        throw new ValueError(path, 'must be a UUID, as 0f8fad5b-d9cb-469f-a165-70867728950e');
      }
      return new UUID(value);
  }
}

// A decimal as its sign, its significant digits and its exponent, so that
// 12.50, 12.5 and 1.25E+1 are the same.
function canonical(text: string): string | undefined {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const [, sign = '', whole = '', fraction = '', exponent = '0'] = match;
  let digits = `${whole}${fraction}`.replace(/^0+/, '');
  let power = Number(exponent) - fraction.length;
  if (digits === '') {
    return '0';
  }
  while (digits.endsWith('0')) {
    digits = digits.slice(0, -1);
    power += 1;
  }
  return `${sign === '-' ? '-' : ''}${digits}e${String(power)}`;
}

function bsonType(value: object): string | undefined {
  const type = (value as { _bsontype?: unknown })._bsontype;
  return typeof type === 'string' ? type : undefined;
}

/**
 * A value of a document MongoDB gave, as a step stores it.
 *
 * @throws UnsafeNumberError for a number that can't be given exactly, naming
 *   its field.
 */
export function fromBson(value: unknown, field: string): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new UnsafeNumberError(field, `${String(value)}, which JSON can't hold`);
    }
    return value;
  }
  if (typeof value === 'bigint') {
    if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new UnsafeNumberError(field, "a 64-bit integer that a JavaScript number can't hold exactly");
    }
    return Number(value);
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => fromBson(item, `${field}.${String(index)}`));
  }
  if (Object.prototype.toString.call(value) === '[object Date]') {
    const time = (value as Date).getTime();
    if (Number.isNaN(time)) {
      throw new UnsafeNumberError(field, "a date that a JavaScript date can't hold");
    }
    return (value as Date).toISOString();
  }
  switch (bsonType(value)) {
    case undefined:
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, fromBson(item, field === '' ? key : `${field}.${key}`)]),
      );
    case 'ObjectId':
      return (value as ObjectId).toHexString();
    case 'Decimal128': {
      const text = (value as Decimal128).toString();
      const number = Number(text);
      if (!Number.isFinite(number) || canonical(text) !== canonical(String(number))) {
        throw new UnsafeNumberError(field, "a decimal that a JavaScript number can't hold exactly");
      }
      return number;
    }
    case 'Long':
      return fromBson((value as Long).toBigInt(), field);
    case 'Int32':
    case 'Double':
      return fromBson((value as { value: number }).value, field);
    case 'Binary': {
      const binary = value as BSON.Binary;
      return binary.sub_type === BSON.Binary.SUBTYPE_UUID
        ? binary.toUUID().toHexString(true)
        : binary.toString('base64');
    }
    default:
      // A type JSON has no equivalent for, such as a timestamp or a regular
      // expression, as MongoDB's Extended JSON writes it.
      return BSON.EJSON.serialize(value, { relaxed: true });
  }
}
