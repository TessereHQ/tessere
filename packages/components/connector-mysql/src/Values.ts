// Values in and out of MySQL. What a step stores must be data that can be
// written as JSON. The driver gives big integers and decimals as their
// digits, dates and times as their text, and JSON as its text (the pool's
// supportBigNumbers, bigNumberStrings, dateStrings and jsonStrings), so each
// column is converted here, by its type: never through a JavaScript Date,
// and to a number only when the number is exact.

/** A value that can't be given as JSON data without changing it. */
export class UnsafeNumberError extends Error {
  constructor(readonly column: string) {
    super(
      `the column '${column}' holds a number that a JavaScript number can't hold exactly: cast it to text in the SQL, as CAST(${column} AS CHAR), to get its digits`,
    );
    this.name = 'UnsafeNumberError';
  }
}

// MySQL's numbers for the types of columns.
const DECIMAL = 0;
const TINY = 1;
const SHORT = 2;
const LONG = 3;
const FLOAT = 4;
const DOUBLE = 5;
const TIMESTAMP = 7;
const LONGLONG = 8;
const INT24 = 9;
const DATE = 10;
const DATETIME = 12;
const YEAR = 13;
const NEWDATE = 14;
const BIT = 16;
const JSON_TYPE = 245;
const NEWDECIMAL = 246;

// A decimal as its sign, its significant digits and its exponent, so that
// 12.50, 12.5 and 1.25e1 are the same.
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
  return `${sign === '-' ? '-' : ''}${digits}e${power}`;
}

// A bigint or decimal as a number, if the number is exactly what MySQL gave.
function exact(text: string, column: string): number {
  const number = Number(text);
  if (Number.isFinite(number) && canonical(text) === canonical(String(number))) {
    return number;
  }
  throw new UnsafeNumberError(column);
}

// A FLOAT, which the driver reads as the 32-bit number it is, as the
// shortest decimal that is that number, as MySQL itself writes it: 0.1
// rather than 0.10000000149011612.
function float(value: number): number {
  for (let digits = 1; digits <= 9; digits += 1) {
    const shortest = Number(value.toPrecision(digits));
    if (Math.fround(shortest) === value) {
      return shortest;
    }
  }
  return value;
}

// A BIT column's bytes as the unsigned number they hold, if it is exact.
function bits(value: Uint8Array, column: string): number {
  let number = 0;
  for (const byte of value) {
    number = number * 256 + byte;
  }
  if (!Number.isSafeInteger(number)) {
    throw new UnsafeNumberError(column);
  }
  return number;
}

function isBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array;
}

// A date and time as MySQL writes it, `2026-11-23 10:00:00.123`, in ISO 8601,
// or as it is when it isn't one, such as MySQL's zero date.
function datetime(text: string, utc: boolean): string {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(text) || text.startsWith('0000-00-00')) {
    return text;
  }
  return `${text.replace(' ', 'T')}${utc ? 'Z' : ''}`;
}

/**
 * A column's value as a step stores it, from what the driver gave and the
 * column's type.
 *
 * @throws UnsafeNumberError for a number that can't be given exactly.
 */
export function fromMysql(type: number, value: unknown, column: string): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (type) {
    case LONGLONG:
    case DECIMAL:
    case NEWDECIMAL:
      return typeof value === 'string' || typeof value === 'number' ? exact(String(value), column) : value;
    case FLOAT:
      return typeof value === 'number' ? float(value) : value;
    case DOUBLE:
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new UnsafeNumberError(column);
      }
      return value;
    case TINY:
    case SHORT:
    case LONG:
    case INT24:
    case YEAR:
      return value;
    case DATE:
    case NEWDATE:
      return value;
    case DATETIME:
      return typeof value === 'string' ? datetime(value, false) : value;
    case TIMESTAMP:
      // Shown in the session's time zone, which the connector sets to UTC.
      return typeof value === 'string' ? datetime(value, true) : value;
    case JSON_TYPE:
      return typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
    case BIT:
      return isBytes(value) ? bits(value, column) : value;
    default:
      return isBytes(value) ? Buffer.from(value).toString('base64') : value;
  }
}

/**
 * A parameter's value as it is sent. A list or an object is sent as its
 * JSON, as text, which MySQL takes for a JSON column and in JSON functions,
 * such as `id MEMBER OF (CAST(:ids AS JSON))`; anything else as it is.
 */
export function toMysql(value: unknown): unknown {
  if (value !== null && typeof value === 'object') {
    return JSON.stringify(value);
  }
  return value;
}
