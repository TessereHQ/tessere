import { BSON, Decimal128, Double, Int32, Long, ObjectId, Timestamp, UUID } from 'mongodb';
import { child, dataOf, fromBson, typedOf, UnsafeNumberError, ValueError } from './Values';

describe('child', () => {
  it('names a key after a dot, an index in brackets, and any other key quoted', () => {
    expect(child('params', 'order')).toBe('params.order');
    expect(child('params.items', 0)).toBe('params.items[0]');
    expect(child('params', 'first name')).toBe('params["first name"]');
  });
});

describe('dataOf', () => {
  it('copies JSON data, so that what the driver adds to it changes nothing of the caller', () => {
    const order = { customer: 1, items: [{ sku: 'a', qty: 2 }], note: null, gift: false };
    const copy = dataOf(order, 'params.order') as typeof order;
    expect(copy).toEqual(order);
    expect(copy).not.toBe(order);
    expect(copy.items[0]).not.toBe(order.items[0]);
  });

  it('refuses a key that starts with $ at any depth, so that a value is never an operator', () => {
    expect(() => dataOf({ $ne: null }, 'params.email')).toThrow(
      "params.email holds the key '$ne': a value can't hold an operator",
    );
    expect(() => dataOf({ items: [{ price: { $gt: 0 } }] }, 'params.order')).toThrow(
      "params.order.items[0].price holds the key '$gt'",
    );
  });

  it('keeps a key __proto__ as a key of its own', () => {
    const value = dataOf(JSON.parse('{"__proto__": {"admin": true}}'), 'params.x') as Record<string, unknown>;
    expect(Object.keys(value)).toEqual(['__proto__']);
    expect((value as { admin?: unknown }).admin).toBeUndefined();
  });

  it('refuses what is not JSON data', () => {
    expect(() => dataOf(undefined, 'params.a')).toThrow('params.a is undefined: give null for none');
    expect(() => dataOf({ b: undefined }, 'params.a')).toThrow('params.a.b is undefined');
    expect(() => dataOf(Number.NaN, 'params.a')).toThrow("params.a is NaN, which JSON can't hold");
    expect(() => dataOf(new Date(0), 'params.a')).toThrow(
      "params.a is a Date, which isn't JSON data: give its ISO 8601 text",
    );
    expect(() => dataOf(1n, 'params.a')).toThrow("params.a is a bigint, which isn't JSON data");
    expect(() => dataOf(new Map(), 'params.a')).toThrow("params.a is a map, which isn't JSON data");
    expect(() => dataOf(new ObjectId(), 'params.a')).toThrow(ValueError);
  });
});

describe('typedOf', () => {
  it('gives an ObjectId of its 24 hexadecimal digits', () => {
    const id = typedOf('$oid', '6B02BD200000000000000001', 'params.id');
    expect(id).toBeInstanceOf(ObjectId);
    expect((id as ObjectId).toHexString()).toBe('6b02bd200000000000000001');
    expect(() => typedOf('$oid', 'abc', 'params.id')).toThrow('params.id must be an ObjectId: 24 hexadecimal digits');
    expect(() => typedOf('$oid', 7, 'params.id')).toThrow(ValueError);
  });

  it('gives a date of ISO 8601 text with its offset, of a day, or of milliseconds', () => {
    expect((typedOf('$date', '2026-11-23T10:00:00+01:00', 'p') as Date).toISOString()).toBe('2026-11-23T09:00:00.000Z');
    expect((typedOf('$date', '2026-11-23T10:00:00.123Z', 'p') as Date).toISOString()).toBe('2026-11-23T10:00:00.123Z');
    expect((typedOf('$date', '2026-11-23', 'p') as Date).toISOString()).toBe('2026-11-23T00:00:00.000Z');
    expect((typedOf('$date', 0, 'p') as Date).toISOString()).toBe('1970-01-01T00:00:00.000Z');
  });

  it("refuses a time without its offset, which would be read in the host's time zone", () => {
    expect(() => typedOf('$date', '2026-11-23T10:00:00', 'params.at')).toThrow(
      'params.at must be a date: ISO 8601 text with its offset from UTC',
    );
    expect(() => typedOf('$date', '2026-13-45', 'params.at')).toThrow(ValueError);
    expect(() => typedOf('$date', 1.5, 'params.at')).toThrow(ValueError);
    expect(() => typedOf('$date', 9e15, 'params.at')).toThrow(ValueError);
  });

  it('gives a 64-bit integer of its digits, or of a safe number', () => {
    expect((typedOf('$numberLong', '9223372036854775807', 'p') as Long).toString()).toBe('9223372036854775807');
    expect((typedOf('$numberLong', -42, 'p') as Long).toString()).toBe('-42');
    expect(() => typedOf('$numberLong', '9223372036854775808', 'params.n')).toThrow(
      'params.n must be a 64-bit integer',
    );
    expect(() => typedOf('$numberLong', 1.5, 'params.n')).toThrow(ValueError);
    expect(() => typedOf('$numberLong', '1e3', 'params.n')).toThrow(ValueError);
  });

  it('gives a decimal of a number or its digits, exactly', () => {
    expect((typedOf('$numberDecimal', '12.50', 'p') as Decimal128).toString()).toBe('12.50');
    expect((typedOf('$numberDecimal', 19.99, 'p') as Decimal128).toString()).toBe('19.99');
    expect(() => typedOf('$numberDecimal', '1.2.3', 'params.total')).toThrow('params.total must be a decimal');
    expect(() => typedOf('$numberDecimal', '1'.repeat(40), 'params.total')).toThrow(ValueError);
    expect(() => typedOf('$numberDecimal', ' ', 'params.total')).toThrow(ValueError);
    expect(() => typedOf('$numberDecimal', Number.POSITIVE_INFINITY, 'params.total')).toThrow(ValueError);
  });

  it('gives a UUID of its text', () => {
    const uuid = typedOf('$uuid', '0F8FAD5B-D9CB-469F-A165-70867728950E', 'p');
    expect(uuid).toBeInstanceOf(UUID);
    expect((uuid as UUID).toHexString()).toBe('0f8fad5b-d9cb-469f-a165-70867728950e');
    expect(() => typedOf('$uuid', 'not-a-uuid', 'params.key')).toThrow('params.key must be a UUID');
  });
});

describe('fromBson', () => {
  it('gives a document as JSON data, each value by its type', () => {
    const document = {
      _id: ObjectId.createFromHexString('6b02bd200000000000000001'),
      n: 1,
      big: 9007199254740991n,
      total: Decimal128.fromString('12.50'),
      at: new Date('2026-11-23T10:00:00.123Z'),
      key: new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
      bytes: new BSON.Binary(Buffer.from('hi')),
      tags: ['a', null],
      nested: { ok: true, missing: undefined },
    };
    expect(fromBson(document, '')).toEqual({
      _id: '6b02bd200000000000000001',
      n: 1,
      big: 9007199254740991,
      total: 12.5,
      at: '2026-11-23T10:00:00.123Z',
      key: '0f8fad5b-d9cb-469f-a165-70867728950e',
      bytes: 'aGk=',
      tags: ['a', null],
      nested: { ok: true, missing: null },
    });
  });

  it("gives the driver's own numbers as numbers", () => {
    expect(fromBson(new Int32(5), 'n')).toBe(5);
    expect(fromBson(new Double(2.5), 'n')).toBe(2.5);
    expect(fromBson(Long.fromNumber(7), 'n')).toBe(7);
  });

  it("fails for a number a JavaScript number can't hold exactly, naming its field", () => {
    expect(() => fromBson({ a: { b: 9007199254740993n } }, '')).toThrow(UnsafeNumberError);
    expect(() => fromBson({ a: { b: 9007199254740993n } }, '')).toThrow("the field 'a.b' holds a 64-bit integer");
    expect(() => fromBson(Long.fromString('-9007199254740993'), 'n')).toThrow(UnsafeNumberError);
    expect(() => fromBson(Decimal128.fromString('12345678901234567.89'), 'total')).toThrow(
      "the field 'total' holds a decimal that a JavaScript number can't hold exactly",
    );
    expect(() => fromBson(Decimal128.fromString('NaN'), 'total')).toThrow(UnsafeNumberError);
    expect(() => fromBson({ list: [1, Number.POSITIVE_INFINITY] }, '')).toThrow("the field 'list.1' holds Infinity");
    expect(() => fromBson(new Date(Number.NaN), 'at')).toThrow("the field 'at' holds a date");
  });

  it('gives a decimal that is exact as a number, whatever its notation', () => {
    expect(fromBson(Decimal128.fromString('1.25E+1'), 'n')).toBe(12.5);
    expect(fromBson(Decimal128.fromString('-0.000'), 'n')).toBe(-0);
    expect(fromBson(Decimal128.fromString('100'), 'n')).toBe(100);
  });

  it('gives a type JSON has no equivalent for as Extended JSON', () => {
    expect(fromBson(new Timestamp({ t: 5, i: 1 }), 'ts')).toEqual({ $timestamp: { t: 5, i: 1 } });
    expect(fromBson(new BSON.BSONRegExp('^a', 'i'), 're')).toEqual({
      $regularExpression: { pattern: '^a', options: 'i' },
    });
    expect(fromBson(new BSON.MaxKey(), 'k')).toEqual({ $maxKey: 1 });
  });
});
