import { ValueError } from './Errors';
import type { MessageType } from './Values';
import { loadProtos } from './Protos';

const PROTO = `
syntax = "proto3";
package test.v1;

import "google/protobuf/timestamp.proto";
import "google/protobuf/duration.proto";
import "google/protobuf/struct.proto";
import "google/protobuf/wrappers.proto";
import "google/protobuf/empty.proto";
import "google/protobuf/field_mask.proto";
import "google/protobuf/any.proto";

enum Color {
  COLOR_UNSPECIFIED = 0;
  COLOR_RED = 1;
  COLOR_GREEN = 2;
}

message Item {
  string sku = 1;
  int32 quantity = 2;
}

message Everything {
  string text = 1;
  bool flag = 2;
  int32 int32_value = 3;
  uint32 uint32_value = 4;
  sint32 sint32_value = 5;
  int64 int64_value = 6;
  uint64 uint64_value = 7;
  fixed64 fixed64_value = 8;
  double double_value = 9;
  float float_value = 10;
  bytes data = 11;
  Color color = 12;
  repeated Item items = 13;
  repeated string tags = 14;
  map<string, int32> counts = 15;
  map<int64, string> names_by_id = 16;
  map<bool, string> by_flag = 17;
  Item first = 18;
  oneof payment {
    string card = 19;
    string iban = 20;
  }
  optional string note = 21;
  string user_name = 22 [json_name = "login"];
  google.protobuf.Timestamp at = 23;
  google.protobuf.Duration wait = 24;
  google.protobuf.Struct extra = 25;
  google.protobuf.Value anything = 26;
  google.protobuf.ListValue list = 27;
  google.protobuf.StringValue maybe_text = 28;
  google.protobuf.Int64Value maybe_count = 29;
  google.protobuf.Empty nothing = 30;
  google.protobuf.FieldMask mask = 31;
  google.protobuf.Any any = 32;
  map<string, Item> items_by_sku = 33;
}

service Test {
  rpc Echo(Everything) returns (Everything);
}
`;

const type: MessageType = loadProtos(PROTO, 'The test').method('test.v1.Test/Echo', 'The test').requestType;

// What reading the empty message gives: every field, at its default.
const DEFAULTS = {
  text: '',
  flag: false,
  int32Value: 0,
  uint32Value: 0,
  sint32Value: 0,
  int64Value: '0',
  uint64Value: '0',
  fixed64Value: '0',
  doubleValue: 0,
  floatValue: 0,
  data: '',
  color: 'COLOR_UNSPECIFIED',
  items: [],
  tags: [],
  counts: {},
  namesById: {},
  byFlag: {},
  first: null,
  login: '',
  at: null,
  wait: null,
  extra: null,
  anything: null,
  list: null,
  maybeText: null,
  maybeCount: null,
  nothing: null,
  mask: null,
  any: null,
  itemsBySku: {},
};

function roundTrip(value: unknown): Record<string, unknown> {
  return type.decode(type.encode(value)) as Record<string, unknown>;
}

function problemsOf(value: unknown): readonly string[] {
  try {
    type.encode(value);
  } catch (error) {
    if (error instanceof ValueError) {
      return error.problems;
    }
    throw error;
  }
  return [];
}

describe('MessageType', () => {
  it('names its type', () => {
    expect(type.name).toBe('test.v1.Everything');
  });

  it('reads the empty message with every field at its default, null for a message, and no oneof or optional', () => {
    expect(roundTrip({})).toEqual(DEFAULTS);
    expect(type.decode(new Uint8Array())).toEqual(DEFAULTS);
  });

  it('writes null and undefined as the empty message', () => {
    expect(type.decode(type.encode(null))).toEqual(DEFAULTS);
    expect(type.decode(type.encode(undefined))).toEqual(DEFAULTS);
  });

  it.each([
    ['text', 'hello', 'hello'],
    ['flag', true, true],
    ['int32Value', -2147483648, -2147483648],
    ['int32Value', '42', 42],
    ['uint32Value', 4294967295, 4294967295],
    ['sint32Value', -7, -7],
    ['int64Value', '-9223372036854775808', '-9223372036854775808'],
    ['int64Value', 9007199254740991, '9007199254740991'],
    ['uint64Value', '18446744073709551615', '18446744073709551615'],
    ['fixed64Value', '9007199254740993', '9007199254740993'],
    ['doubleValue', 1.5, 1.5],
    ['doubleValue', '2.25', 2.25],
    ['doubleValue', 'NaN', 'NaN'],
    ['doubleValue', 'Infinity', 'Infinity'],
    ['doubleValue', '-Infinity', '-Infinity'],
    ['floatValue', 0.1, 0.1],
    ['floatValue', 3.4e38, 3.4e38],
    ['data', Buffer.from('hello').toString('base64'), 'aGVsbG8='],
    ['data', '-_8', '+/8='],
    ['color', 'COLOR_GREEN', 'COLOR_GREEN'],
    ['color', 1, 'COLOR_RED'],
    ['color', 7, 7],
    ['items', [{ sku: 'a', quantity: 2 }], [{ sku: 'a', quantity: 2 }]],
    ['tags', ['a', 'b'], ['a', 'b']],
    ['counts', { a: 1, b: 2 }, { a: 1, b: 2 }],
    ['namesById', { '-5': 'minus', '9007199254740993': 'big' }, { '-5': 'minus', '9007199254740993': 'big' }],
    ['byFlag', { true: 'yes', false: 'no' }, { true: 'yes', false: 'no' }],
    ['first', { sku: 'x' }, { sku: 'x', quantity: 0 }],
    ['itemsBySku', { a: { quantity: 1 } }, { a: { sku: '', quantity: 1 } }],
    ['login', 'ann', 'ann'],
    ['at', '2026-12-02T10:00:00Z', '2026-12-02T10:00:00Z'],
    ['at', '2026-12-02T10:00:00.5Z', '2026-12-02T10:00:00.500Z'],
    ['at', '2026-12-02T10:00:00.000001Z', '2026-12-02T10:00:00.000001Z'],
    ['at', '2026-12-02T10:00:00.123456789Z', '2026-12-02T10:00:00.123456789Z'],
    ['at', '2026-12-02T12:30:00+02:30', '2026-12-02T10:00:00Z'],
    ['at', '0001-01-01T00:00:00Z', '0001-01-01T00:00:00Z'],
    ['at', '9999-12-31T23:59:59Z', '9999-12-31T23:59:59Z'],
    ['wait', '1.5s', '1.500s'],
    ['wait', '-0.000000001s', '-0.000000001s'],
    ['wait', '3s', '3s'],
    ['extra', { a: 1, b: [true, null, 'x'], c: { d: null } }, { a: 1, b: [true, null, 'x'], c: { d: null } }],
    ['anything', 'text', 'text'],
    ['anything', 2.5, 2.5],
    ['anything', [1, { a: null }], [1, { a: null }]],
    ['anything', false, false],
    ['list', [1, 'two', null], [1, 'two', null]],
    ['maybeText', 'hi', 'hi'],
    ['maybeText', '', ''],
    ['maybeCount', '12', '12'],
    ['nothing', {}, {}],
    ['mask', 'userName,items.quantity', 'userName,items.quantity'],
    ['any', { typeUrl: 'type.googleapis.com/x', value: 'AQI=' }, { typeUrl: 'type.googleapis.com/x', value: 'AQI=' }],
  ])('writes and reads %s %j as %j', (field, value, read) => {
    expect(roundTrip({ [field]: value })[field]).toEqual(read);
  });

  it('reads a JSON null in a Value field as null, and a Value field not set as null', () => {
    expect(roundTrip({ anything: null }).anything).toBeNull();
  });

  it('takes a field by its name in the .proto as well as by its JSON name', () => {
    expect(roundTrip({ int32_value: 5, user_name: 'ann' })).toMatchObject({ int32Value: 5, login: 'ann' });
  });

  it('reads the field of a oneof that is set, and the oneof naming it, and takes that name back', () => {
    const read = roundTrip({ card: '4111' });
    expect(read).toMatchObject({ card: '4111', payment: 'card' });
    expect(read).not.toHaveProperty('iban');
    expect(roundTrip(read)).toEqual(read);
  });

  it('reads an optional field only when it is set, even to its default', () => {
    expect(roundTrip({ note: '' })).toMatchObject({ note: '' });
    expect(roundTrip({})).not.toHaveProperty('note');
  });

  it('leaves a field given as null unset', () => {
    expect(roundTrip({ text: null, first: null, note: null })).toEqual(DEFAULTS);
  });

  it.each([
    [{ nope: 1 }, "nope isn't a field of test.v1.Everything"],
    [{ items: [{ sku: 'a', qty: 1 }] }, "items[0].qty isn't a field of test.v1.Item"],
    [{ text: 5 }, 'text must be a text, not a number'],
    [{ flag: 'yes' }, 'flag must be true or false, not a text'],
    [{ int32Value: 2147483648 }, 'int32Value is out of the range of int32, -2147483648 to 2147483647'],
    [{ uint32Value: -1 }, 'uint32Value is out of the range of uint32, 0 to 4294967295'],
    [{ int32Value: 1.5 }, 'int32Value must be a whole number'],
    [{ int64Value: 'twelve' }, 'int64Value must be a whole number, or one in a text, such as "12"'],
    [
      { int64Value: Number.MAX_SAFE_INTEGER + 1 },
      'int64Value is too large for a number to hold exactly: give its digits in a text',
    ],
    [{ uint64Value: '18446744073709551616' }, 'uint64Value is out of the range of uint64, 0 to 18446744073709551615'],
    [{ doubleValue: 'much' }, 'doubleValue must be a number, or one in a text, such as "1.5"'],
    [{ floatValue: 1e39 }, 'floatValue is out of the range of a float'],
    [{ data: 'not base64!' }, 'data must be bytes in Base64, as a text'],
    [{ color: 'PURPLE' }, "color must be one of COLOR_UNSPECIFIED, COLOR_RED, COLOR_GREEN, not 'PURPLE'"],
    [{ color: true }, 'color must be the name of a value of Color, not a boolean'],
    [{ items: { sku: 'a' } }, 'items must be a list, not an object'],
    [{ tags: ['a', null] }, "tags[1] can't be null: a list holds values"],
    [{ counts: [1] }, 'counts must be an object, a map, not a list'],
    [{ counts: { a: null } }, "counts.a can't be null: a map holds values"],
    [{ namesById: { x: 'a' } }, 'namesById.x must be a whole number, or one in a text, such as "12"'],
    [{ byFlag: { yes: 'a' } }, 'byFlag.yes: the keys of this map are true or false'],
    [{ first: 'x' }, 'first must be an object of the fields of test.v1.Item, not a text'],
    [{ card: 'a', iban: 'b' }, 'the message sets card and iban, which are fields of the oneof payment: set one'],
    [{ card: 'a', payment: 'iban' }, 'payment names iban, but card is set'],
    [{ payment: 'text' }, 'payment must name one of the fields of the oneof payment'],
    [{ login: 'a', user_name: 'b' }, 'user_name gives the field user_name again, after login'],
    [{ at: '2026-12-02' }, 'at must be a time in RFC 3339, such as "2026-12-02T10:00:00Z"'],
    [{ at: '2026-02-30T00:00:00Z' }, "at isn't a time that exists"],
    [{ at: '0000-12-31T23:59:59Z' }, 'at is out of the range of a Timestamp, the years 1 to 9999'],
    [{ wait: '5m' }, 'wait must be a duration in seconds, such as "1.5s"'],
    [{ extra: [1] }, 'extra must be an object, not a list'],
    [{ anything: Number.POSITIVE_INFINITY }, 'anything must be a finite number'],
    [{ list: 'x' }, 'list must be a list, not a text'],
    [{ nothing: { a: 1 } }, 'nothing must be {}, the empty message'],
    [{ mask: ['a'] }, 'mask must be a text of paths with commas between them, not a list'],
    [{ maybeCount: 'many' }, 'maybeCount must be a whole number, or one in a text, such as "12"'],
  ])('refuses %j: %s', (value, problem) => {
    expect(problemsOf(value)).toEqual([problem]);
  });

  it('gives every problem of a value, at the path given', () => {
    let caught: unknown;
    try {
      type.encode({ text: 1, items: [{ quantity: 'x' }] }, 'body');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ValueError);
    expect((caught as ValueError).problems).toEqual([
      'body.text must be a text, not a number',
      'body.items[0].quantity must be a whole number, or one in a text, such as "12"',
    ]);
  });

  it('refuses a value that is not an object', () => {
    expect(problemsOf([1])).toEqual(['the message must be an object of the fields of test.v1.Everything, not a list']);
  });

  it("refuses bytes that aren't a message of its type", () => {
    expect(() => type.decode(new Uint8Array([0xff, 0xff, 0xff]))).toThrow(ValueError);
  });

  it('reads a message encoded elsewhere, as another implementation would encode it', () => {
    // text = "hi" (field 1, wire type 2), int64Value = -1 (field 6, varint of ten bytes).
    const bytes = new Uint8Array([0x0a, 0x02, 0x68, 0x69, 0x30, ...Array<number>(9).fill(0xff), 0x01]);
    expect(type.decode(bytes)).toMatchObject({ text: 'hi', int64Value: '-1' });
  });
});

const PROTO2 = `
syntax = "proto2";
package test.v2;

message Line {
  required string sku = 1;
  optional int32 quantity = 2;
}

message Order {
  required string id = 1;
  required Line first = 2;
  repeated Line lines = 3;
  optional string note = 4;
}

service Orders {
  rpc Place(Order) returns (Order);
}
`;

describe('MessageType of proto2', () => {
  const order: MessageType = loadProtos(PROTO2, 'The test').method('test.v2.Orders/Place', 'The test').requestType;

  function problemsOfOrder(value: unknown, path?: string): readonly string[] {
    try {
      order.encode(value, path);
    } catch (error) {
      if (error instanceof ValueError) {
        return error.problems;
      }
      throw error;
    }
    return [];
  }

  it('writes and reads a message with its required fields', () => {
    const value = { id: 'o-1', first: { sku: 'A', quantity: 2 }, lines: [{ sku: 'B' }] };
    expect(order.decode(order.encode(value))).toMatchObject(value);
  });

  it('refuses a required field that is not given, or is null, at its path, nested too', () => {
    expect(problemsOfOrder({ id: null, first: {}, lines: [{ quantity: 1 }], note: 'x' }, 'body')).toEqual([
      'body.first.sku must be given: it is a required field of test.v2.Line',
      'body.lines[0].sku must be given: it is a required field of test.v2.Line',
      'body.id must be given: it is a required field of test.v2.Order',
    ]);
  });

  it('refuses null and undefined as the whole message when it has required fields', () => {
    const problems = [
      'body.id must be given: it is a required field of test.v2.Order',
      'body.first must be given: it is a required field of test.v2.Order',
    ];
    expect(problemsOfOrder(null, 'body')).toEqual(problems);
    expect(problemsOfOrder(undefined, 'body')).toEqual(problems);
    expect(problemsOfOrder(undefined)).toEqual([
      'id must be given: it is a required field of test.v2.Order',
      'first must be given: it is a required field of test.v2.Order',
    ]);
  });

  it('refuses bytes that lack a required field', () => {
    expect(() => order.decode(new Uint8Array([0x0a, 0x01, 0x78]))).toThrow(ValueError);
  });
});
