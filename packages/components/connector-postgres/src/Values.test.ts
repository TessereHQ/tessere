import { describe, expect, it } from '@jest/globals';
import { fromPostgres, toPostgres, UnsafeNumberError } from './Values';

// The numbers of Postgres's built-in types.
const types = {
  bool: 16,
  bytea: 17,
  int8: 20,
  int2: 21,
  int4: 23,
  text: 25,
  json: 114,
  float8: 701,
  date: 1082,
  timestamp: 1114,
  timestamptz: 1184,
  numeric: 1700,
  uuid: 2950,
  jsonb: 3802,
  int4Array: 1007,
  textArray: 1009,
  numericArray: 1231,
  timestamptzArray: 1185,
};

describe('fromPostgres', () => {
  it('gives numbers, and bigints and numerics only when they are exact', () => {
    expect(fromPostgres(types.int4, '42', 'n')).toBe(42);
    expect(fromPostgres(types.int2, '-7', 'n')).toBe(-7);
    expect(fromPostgres(types.int8, '9007199254740991', 'n')).toBe(9007199254740991);
    expect(fromPostgres(types.numeric, '12.50', 'n')).toBe(12.5);
    expect(fromPostgres(types.numeric, '0.1', 'n')).toBe(0.1);
    expect(fromPostgres(types.numeric, '-0.000', 'n')).toBe(-0);
    expect(fromPostgres(types.numeric, '1e21', 'n')).toBe(1e21);
    expect(fromPostgres(types.float8, '1.5e-7', 'n')).toBe(1.5e-7);
  });

  it('refuses a number it would change, naming the column', () => {
    for (const [type, text] of [
      [types.int8, '9007199254740993'],
      [types.numeric, '12345678901234567.89'],
      [types.numeric, 'NaN'],
      [types.float8, 'Infinity'],
    ] as const) {
      expect(() => fromPostgres(type, text, 'total')).toThrow(UnsafeNumberError);
    }
    expect(() => fromPostgres(types.numeric, 'NaN', 'total')).toThrow('cast it to text in the SQL, as total::text');
  });

  it('gives booleans, JSON data and Base64', () => {
    expect([fromPostgres(types.bool, 't', 'b'), fromPostgres(types.bool, 'f', 'b')]).toEqual([true, false]);
    expect(fromPostgres(types.jsonb, '{"a": [1, null]}', 'j')).toEqual({ a: [1, null] });
    expect(fromPostgres(types.json, '"text"', 'j')).toBe('text');
    expect(fromPostgres(types.bytea, '\\x68656c6c6f', 'data')).toBe('aGVsbG8=');
  });

  it('gives dates and times as ISO 8601, a timestamp with a time zone in UTC', () => {
    expect(fromPostgres(types.date, '2026-11-23', 'd')).toBe('2026-11-23');
    expect(fromPostgres(types.timestamp, '2026-11-23 10:00:00.123', 't')).toBe('2026-11-23T10:00:00.123');
    expect(fromPostgres(types.timestamptz, '2026-11-23 10:00:00.123456+00', 't')).toBe('2026-11-23T10:00:00.123456Z');
    expect(fromPostgres(types.timestamptz, '2026-11-23 10:00:00+05:30', 't')).toBe('2026-11-23T10:00:00+05:30');
    expect(fromPostgres(types.timestamptz, '1900-01-01 00:00:00+00:19:32', 't')).toBe('1900-01-01T00:00:00+00:19:32');
    expect(fromPostgres(types.timestamptz, 'infinity', 't')).toBe('infinity');
    expect(fromPostgres(types.timestamp, '0044-03-15 12:00:00 BC', 't')).toBe('0044-03-15 12:00:00 BC');
  });

  it('gives arrays of their elements, and anything else as its text', () => {
    expect(fromPostgres(types.int4Array, '{1,2,NULL}', 'a')).toEqual([1, 2, null]);
    expect(fromPostgres(types.textArray, '{a,"b c",{d}}', 'a')).toEqual(['a', 'b c', ['d']]);
    expect(fromPostgres(types.numericArray, '{1.50}', 'a')).toEqual([1.5]);
    expect(fromPostgres(types.timestamptzArray, '{"2026-11-23 10:00:00+00"}', 'a')).toEqual(['2026-11-23T10:00:00Z']);
    expect(fromPostgres(types.uuid, '6f1d0c2e-0000-4000-8000-000000000000', 'u')).toBe(
      '6f1d0c2e-0000-4000-8000-000000000000',
    );
    expect(fromPostgres(types.text, 'plain', 't')).toBe('plain');
  });
});

describe('toPostgres', () => {
  it('sends JSON for a json or jsonb parameter, a list included, and anything else as it is', () => {
    expect(toPostgres([1, 2], 'jsonb')).toBe('[1,2]');
    expect(toPostgres('text', 'json')).toBe('"text"');
    expect(toPostgres(null, 'jsonb')).toBeNull();
    expect(toPostgres([1, 2], 'integer[]')).toEqual([1, 2]);
    expect(toPostgres(7, undefined)).toBe(7);
  });
});
