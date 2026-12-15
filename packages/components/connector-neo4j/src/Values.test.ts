import { describe, expect, it } from '@jest/globals';
import { int, types, uuid, vector } from 'neo4j-driver-lite';
import { fromNeo4j, InvalidValueError, toNeo4j, UnsafeNumberError } from './Values';

describe('toNeo4j', () => {
  it('sends a whole number as an integer, and any other as a float', () => {
    expect(toNeo4j(10, 'x')).toBe(10n);
    expect(toNeo4j(-3, 'x')).toBe(-3n);
    expect(toNeo4j(1.5, 'x')).toBe(1.5);
    expect(toNeo4j(2 ** 60, 'x')).toBe(2 ** 60);
  });

  it('sends a list of numbers as one kind: integers when each is whole, floats otherwise', () => {
    expect(toNeo4j([1, 2, 3], 'x')).toEqual([1n, 2n, 3n]);
    expect(toNeo4j([0.5, 0, 1], 'x')).toEqual([0.5, 0, 1]);
    expect(toNeo4j(['a', 1], 'x')).toEqual(['a', 1n]);
  });

  it('sends texts, booleans, null and objects as they are, leaving out what is undefined', () => {
    expect(toNeo4j({ name: 'Ann', vip: true, note: null, gone: undefined, tags: [1] }, 'x')).toEqual({
      name: 'Ann',
      vip: true,
      note: null,
      tags: [1n],
    });
  });

  it.each([
    [Number.NaN, "the parameter 'x' is a number that isn't finite"],
    [Number.POSITIVE_INFINITY, "the parameter 'x' is a number that isn't finite"],
    [[1, undefined], "the parameter 'x' holds no value at 1"],
    [new Date(0), "the parameter 'x' is not JSON data"],
    [() => 1, "the parameter 'x' is not JSON data"],
    [{ nested: new Map() }, "the parameter 'x' is not JSON data"],
    // Bytes aren't JSON data, so a parameter can't give a ByteArray.
    [Int8Array.from([104, 105]), "the parameter 'x' is not JSON data"],
    [Uint8Array.from([104, 105]), "the parameter 'x' is not JSON data"],
  ])('refuses %p', (value, message) => {
    expect(() => toNeo4j(value, "the parameter 'x'")).toThrow(InvalidValueError);
    expect(() => toNeo4j(value, "the parameter 'x'")).toThrow(message);
  });
});

describe('fromNeo4j', () => {
  it('gives an integer as a number when it is exact, and fails otherwise, naming the column', () => {
    expect(fromNeo4j(42n, 'n')).toBe(42);
    expect(fromNeo4j(int(7), 'n')).toBe(7);
    expect(fromNeo4j(1.25, 'n')).toBe(1.25);
    expect(() => fromNeo4j(2n ** 53n, 'serial')).toThrow(UnsafeNumberError);
    expect(() => fromNeo4j(-(2n ** 53n), 'serial')).toThrow("the column 'serial' holds an integer beyond 2^53");
    expect(() => fromNeo4j(int('9007199254740993'), 'serial')).toThrow(UnsafeNumberError);
    expect(() => fromNeo4j(Number.NaN, 'ratio')).toThrow("the column 'ratio' holds a number that isn't finite");
  });

  it('gives texts, booleans, null, lists and maps as they are, with their values converted', () => {
    expect(fromNeo4j({ a: [1n, 'x', true, null], b: { c: 2n } }, 'm')).toEqual({
      a: [1, 'x', true, null],
      b: { c: 2 },
    });
    expect(fromNeo4j(undefined, 'm')).toBeNull();
  });

  it('gives nodes, relationships and paths as plain objects', () => {
    const ann = new types.Node(1n, ['Customer'], { id: 'c1', since: 2020n }, '4:db:1');
    const tea = new types.Node(2n, ['Product'], { sku: 'TEA' }, '4:db:2');
    const bought = new types.Relationship(3n, 1n, 2n, 'BOUGHT', { times: 2n }, '5:db:3', '4:db:1', '4:db:2');
    expect(fromNeo4j(ann, 'c')).toEqual({
      elementId: '4:db:1',
      labels: ['Customer'],
      properties: { id: 'c1', since: 2020 },
    });
    expect(fromNeo4j(bought, 'r')).toEqual({
      elementId: '5:db:3',
      type: 'BOUGHT',
      start: '4:db:1',
      end: '4:db:2',
      properties: { times: 2 },
    });
    const path = new types.Path(ann, tea, [new types.PathSegment(ann, bought, tea)]);
    expect(fromNeo4j(path, 'p')).toEqual({
      nodes: [fromNeo4j(ann, 'p'), fromNeo4j(tea, 'p')],
      relationships: [fromNeo4j(bought, 'p')],
    });
    expect(fromNeo4j(new types.Path(ann, ann, []), 'p')).toEqual({ nodes: [fromNeo4j(ann, 'p')], relationships: [] });
  });

  it('gives times as ISO 8601, never shifted, with only the digits of a fraction that count', () => {
    expect(fromNeo4j(new types.Date(2026n, 12n, 4n), 't')).toBe('2026-12-04');
    expect(fromNeo4j(new types.Date(-20000n, 1n, 2n), 't')).toBe('-020000-01-02');
    expect(fromNeo4j(new types.Date(12345n, 1n, 2n), 't')).toBe('+012345-01-02');
    expect(fromNeo4j(new types.LocalTime(10n, 0n, 0n, 123000000n), 't')).toBe('10:00:00.123');
    expect(fromNeo4j(new types.Time(10n, 0n, 1n, 0n, -18000n), 't')).toBe('10:00:01-05:00');
    expect(fromNeo4j(new types.Time(10n, 0n, 1n, 5n, 19800n + 30n), 't')).toBe('10:00:01.000000005+05:30:30');
    expect(fromNeo4j(new types.LocalDateTime(2026n, 12n, 4n, 10n, 0n, 0n, 0n), 't')).toBe('2026-12-04T10:00:00');
    expect(fromNeo4j(new types.DateTime(2026n, 12n, 4n, 10n, 0n, 0n, 123000000n, 3600n), 't')).toBe(
      '2026-12-04T10:00:00.123+01:00',
    );
    expect(fromNeo4j(new types.DateTime(2026n, 12n, 4n, 10n, 0n, 0n, 0n, 0n), 't')).toBe('2026-12-04T10:00:00Z');
    // A zone's name is left out; its offset stays.
    expect(fromNeo4j(new types.DateTime(2026n, 12n, 4n, 10n, 0n, 0n, 0n, 3600n, 'Europe/Amsterdam'), 't')).toBe(
      '2026-12-04T10:00:00+01:00',
    );
    expect(fromNeo4j(new types.DateTime(2026n, 12n, 4n, 10n, 0n, 0n, 0n, undefined, 'Europe/Amsterdam'), 't')).toBe(
      '2026-12-04T10:00:00',
    );
    expect(fromNeo4j(new types.Duration(1n, 14n, 58320n, 500000000n), 't')).toBe('P1M14DT16H12M0.5S');
    expect(fromNeo4j(new types.Duration(14n, 0n, 0n, 0n), 't')).toBe('P1Y2M');
    expect(fromNeo4j(new types.Duration(0n, 2n, 0n, 0n), 't')).toBe('P2D');
    expect(fromNeo4j(new types.Duration(0n, 0n, 0n, 0n), 't')).toBe('PT0S');
    expect(fromNeo4j(new types.Duration(0n, 0n, -1n, 500000000n), 't')).toBe('PT-0.5S');
    expect(fromNeo4j(new types.Duration(0n, 0n, -3661n, 0n), 't')).toBe('PT-1H-1M-1S');
  });

  it('gives points, bytes, UUIDs and vectors as JSON', () => {
    expect(fromNeo4j(new types.Point(4326n, 4.89, 52.37), 'p')).toEqual({ srid: 4326, x: 4.89, y: 52.37 });
    expect(fromNeo4j(new types.Point(9157n, 1, 2, 3), 'p')).toEqual({ srid: 9157, x: 1, y: 2, z: 3 });
    expect(fromNeo4j(new Uint8Array([104, 105]), 'b')).toBe('aGk=');
    // The driver gives a ByteArray as an Int8Array, whose bytes may be
    // negative, and may be a view of a larger buffer.
    expect(fromNeo4j(Int8Array.from([-1, 104, 105]), 'b')).toBe('/2hp');
    expect(fromNeo4j(Int8Array.from([0, 104, 105, 0]).subarray(1, 3), 'b')).toBe('aGk=');
    expect(fromNeo4j(uuid('1b4e28ba-2fa1-11d2-883f-0016d3cca427'), 'u')).toBe('1b4e28ba-2fa1-11d2-883f-0016d3cca427');
    expect(fromNeo4j(vector(Float32Array.from([0.5, 1])), 'v')).toEqual([0.5, 1]);
    expect(fromNeo4j(vector(BigInt64Array.from([1n, 2n])), 'v')).toEqual([1, 2]);
  });

  it('refuses a value of a type it does not know', () => {
    expect(() => fromNeo4j(new Map(), 'x')).toThrow(InvalidValueError);
    expect(() => fromNeo4j(new Map(), 'x')).toThrow(
      "the column 'x' holds a value of a type the connector doesn't know",
    );
  });
});
