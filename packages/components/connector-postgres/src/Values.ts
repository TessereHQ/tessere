// Values in and out of Postgres. What a step stores must be data that can be
// written as JSON, so each column is read from the text Postgres sends, by its
// type: never through a JavaScript Date, which would shift a timestamp to the
// host's time zone, and as a number only when the number is exact.
import { parse as parseArray } from 'postgres-array';

/** A value that can't be given as JSON data without changing it. */
export class UnsafeNumberError extends Error {
  constructor(readonly column: string) {
    super(
      `the column '${column}' holds a number that a JavaScript number can't hold exactly: cast it to text in the SQL, as ${column}::text, to get its digits`,
    );
    this.name = 'UnsafeNumberError';
  }
}

// The types Postgres identifies by these numbers in every database.
const BOOL = 16;
const BYTEA = 17;
const INT8 = 20;
const INT2 = 21;
const INT4 = 23;
const TEXT = 25;
const OID = 26;
const JSON_TYPE = 114;
const FLOAT4 = 700;
const FLOAT8 = 701;
const DATE = 1082;
const TIMESTAMP = 1114;
const TIMESTAMPTZ = 1184;
const NUMERIC = 1700;
const JSONB = 3802;

// The arrays of those types, and of other built-in ones, by their elements'.
const ARRAYS: Readonly<Record<number, number>> = {
  1000: BOOL,
  1001: BYTEA,
  1005: INT2,
  1007: INT4,
  1016: INT8,
  1028: OID,
  199: JSON_TYPE,
  1021: FLOAT4,
  1022: FLOAT8,
  1182: DATE,
  1115: TIMESTAMP,
  1185: TIMESTAMPTZ,
  1231: NUMERIC,
  3807: JSONB,
  // Arrays of types given as text: text, varchar, char, name, uuid, time,
  // timetz and interval.
  1009: TEXT,
  1015: TEXT,
  1014: TEXT,
  1003: TEXT,
  2951: TEXT,
  1183: TEXT,
  1270: TEXT,
  1187: TEXT,
};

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

// A bigint or numeric as a number, if the number is exactly what Postgres
// gave.
function exact(text: string, column: string): number {
  const number = Number(text);
  if (Number.isFinite(number) && canonical(text) === canonical(String(number))) {
    return number;
  }
  throw new UnsafeNumberError(column);
}

// A timestamp with a time zone, which Postgres writes in the session's, UTC,
// as `2026-11-23 10:00:00.123+00`.
function timestamptz(text: string): string {
  const match = /^(\d{4,}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?)([+-])(\d\d)(?::?(\d\d))?(?::?(\d\d))?$/.exec(text);
  if (match === null) {
    // Such as infinity, or a date before the Common Era.
    return text;
  }
  const [, date, time, sign, hours, minutes = '00', seconds] = match;
  if (hours === '00' && minutes === '00' && (seconds === undefined || seconds === '00')) {
    return `${date}T${time}Z`;
  }
  return `${date}T${time}${sign}${hours}:${minutes}${seconds === undefined ? '' : `:${seconds}`}`;
}

function scalar(type: number, text: string, column: string): unknown {
  switch (type) {
    case INT2:
    case INT4:
    case OID:
      return Number(text);
    case INT8:
    case NUMERIC:
      return exact(text, column);
    case FLOAT4:
    case FLOAT8: {
      const number = Number(text);
      if (!Number.isFinite(number)) {
        throw new UnsafeNumberError(column);
      }
      return number;
    }
    case BOOL:
      return text === 't';
    case JSON_TYPE:
    case JSONB:
      return JSON.parse(text) as unknown;
    case TIMESTAMP:
      return /^\d{4,}-\d\d-\d\d \d/.test(text) && !text.endsWith(' BC') ? text.replace(' ', 'T') : text;
    case TIMESTAMPTZ:
      return timestamptz(text);
    case BYTEA:
      return text.startsWith('\\x') ? Buffer.from(text.slice(2), 'hex').toString('base64') : text;
    default:
      return text;
  }
}

/**
 * A column's value as a step stores it, from the text Postgres sent and the
 * number of its type.
 *
 * @throws UnsafeNumberError for a number that can't be given exactly.
 */
export function fromPostgres(type: number, text: string, column: string): unknown {
  const element = ARRAYS[type];
  if (element !== undefined) {
    return parseArray(text, (item) => scalar(element, item, column));
  }
  return scalar(type, text, column);
}

/**
 * A parameter's value as it is sent, for the type Postgres inferred for it,
 * such as `integer` or `jsonb`. A `json` or `jsonb` parameter is sent as the
 * JSON of its value, so that a list stays a JSON list; anything else as it
 * is, which the driver sends as text, a list as an array.
 */
export function toPostgres(value: unknown, type: string | undefined): unknown {
  if (value === null) {
    return null;
  }
  if (type === 'json' || type === 'jsonb') {
    return JSON.stringify(value);
  }
  return value;
}
