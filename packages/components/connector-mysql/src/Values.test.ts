import { describe, expect, it } from '@jest/globals';
import { fromMysql, toMysql, UnsafeNumberError } from './Values';

// MySQL's numbers for the types of columns.
const types = {
  decimal: 246,
  tiny: 1,
  long: 3,
  float: 4,
  double: 5,
  timestamp: 7,
  longlong: 8,
  date: 10,
  time: 11,
  datetime: 12,
  year: 13,
  bit: 16,
  json: 245,
  blob: 252,
  varString: 253,
};

describe('fromMysql', () => {
  it('gives numbers, and bigints and decimals only when they are exact', () => {
    expect(fromMysql(types.long, 42, 'n')).toBe(42);
    expect(fromMysql(types.tiny, 1, 'n')).toBe(1);
    expect(fromMysql(types.year, 2026, 'n')).toBe(2026);
    expect(fromMysql(types.longlong, '9007199254740991', 'n')).toBe(9007199254740991);
    expect(fromMysql(types.decimal, '12.50', 'n')).toBe(12.5);
    expect(fromMysql(types.decimal, '-0.000', 'n')).toBe(-0);
    expect(fromMysql(types.double, 1.5e-7, 'n')).toBe(1.5e-7);
  });

  it('gives a FLOAT as the shortest decimal that is it', () => {
    expect(fromMysql(types.float, Math.fround(0.1), 'f')).toBe(0.1);
    expect(fromMysql(types.float, Math.fround(123.456), 'f')).toBe(123.456);
    expect(fromMysql(types.float, 'odd', 'f')).toBe('odd');
  });

  it('refuses a number it would change, naming the column', () => {
    expect(() => fromMysql(types.longlong, '9007199254740993', 'total')).toThrow(UnsafeNumberError);
    expect(() => fromMysql(types.decimal, '12345678901234567.89', 'total')).toThrow(
      'cast it to text in the SQL, as CAST(total AS CHAR)',
    );
    expect(() => fromMysql(types.double, Infinity, 'total')).toThrow(UnsafeNumberError);
    expect(() => fromMysql(types.bit, new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255]), 'flags')).toThrow(
      UnsafeNumberError,
    );
  });

  it('gives dates and times as ISO 8601, a TIMESTAMP in UTC', () => {
    expect(fromMysql(types.date, '2026-11-23', 'd')).toBe('2026-11-23');
    expect(fromMysql(types.datetime, '2026-11-23 10:00:00.123', 't')).toBe('2026-11-23T10:00:00.123');
    expect(fromMysql(types.timestamp, '2026-11-23 10:00:00', 't')).toBe('2026-11-23T10:00:00Z');
    expect(fromMysql(types.datetime, '0000-00-00 00:00:00', 't')).toBe('0000-00-00 00:00:00');
    expect(fromMysql(types.time, '-838:59:59', 't')).toBe('-838:59:59');
  });

  it('gives JSON data, bits as their number, bytes as Base64, and text as it is', () => {
    expect(fromMysql(types.json, '{"a": [1, null]}', 'j')).toEqual({ a: [1, null] });
    expect(fromMysql(types.json, { already: true }, 'j')).toEqual({ already: true });
    expect(fromMysql(types.bit, new Uint8Array([1, 2]), 'b')).toBe(258);
    expect(fromMysql(types.blob, new Uint8Array([104, 105]), 'data')).toBe('aGk=');
    expect(fromMysql(types.blob, 'a text column', 'notes')).toBe('a text column');
    expect(fromMysql(types.varString, 'plain', 's')).toBe('plain');
    expect(fromMysql(types.varString, null, 's')).toBeNull();
  });
});

describe('toMysql', () => {
  it('sends a list or an object as JSON text, and anything else as it is', () => {
    expect(toMysql([1, 2])).toBe('[1,2]');
    expect(toMysql({ a: 1 })).toBe('{"a":1}');
    expect(toMysql(null)).toBeNull();
    expect(toMysql('text')).toBe('text');
    expect(toMysql(true)).toBe(true);
  });
});
