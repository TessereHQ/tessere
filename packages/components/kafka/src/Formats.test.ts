import { describe, expect, it } from '@jest/globals';
import { FormatError, readBytes, readHeaders, writeBytes, writeHeaders } from './Formats';
import type { KafkaFormat } from './Formats';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const NOT_UTF8 = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);

describe('readBytes', () => {
  it.each<[string, Uint8Array | null | undefined, KafkaFormat, unknown]>([
    ['an object, as JSON', bytes('{"orderId":"o-1","items":[1,2]}'), 'json', { orderId: 'o-1', items: [1, 2] }],
    ['a text, as JSON', bytes('"o-1"'), 'json', 'o-1'],
    ['a number, as JSON', bytes('42'), 'json', 42],
    ['an empty value, as JSON', new Uint8Array(0), 'json', null],
    ['no value, as JSON', null, 'json', null],
    ['no value, as text', undefined, 'text', null],
    ['no value, as Base64', null, 'base64', null],
    ['a text', bytes('not an order'), 'text', 'not an order'],
    ['an empty text', new Uint8Array(0), 'text', ''],
    ['text in UTF-8', bytes('café ☕'), 'text', 'café ☕'],
    ['bytes, as Base64', new Uint8Array([0, 1, 254, 255]), 'base64', 'AAH+/w=='],
    ['bytes of a larger buffer, as Base64', new Uint8Array([9, 0, 1, 9]).subarray(1, 3), 'base64', 'AAE='],
  ])('reads %s', (_case, input, format, expected) => {
    expect(readBytes(input, format)).toEqual(expected);
  });

  it.each<[string, Uint8Array, KafkaFormat, string]>([
    ['a text that is not JSON', bytes('not an order'), 'json', 'it is not JSON'],
    ['bytes that are not UTF-8, as JSON', NOT_UTF8, 'json', 'it is not UTF-8 text'],
    ['bytes that are not UTF-8, as text', NOT_UTF8, 'text', 'it is not UTF-8 text'],
  ])('refuses %s', (_case, input, format, message) => {
    expect(() => readBytes(input, format)).toThrow(new FormatError(message));
  });
});

describe('writeBytes', () => {
  it.each<[string, unknown, KafkaFormat, string | null]>([
    [
      'an object as its JSON',
      { orderId: 'o-1', items: [{ sku: 'tea' }] },
      'json',
      '{"orderId":"o-1","items":[{"sku":"tea"}]}',
    ],
    ['a text as its JSON', 'o-1', 'json', '"o-1"'],
    ['a number as its JSON', 3.5, 'json', '3.5'],
    ['false as its JSON', false, 'json', 'false'],
    ['null as no value: a tombstone', null, 'json', null],
    ['null as no value, as text', null, 'text', null],
    ['an object without its undefined properties, as JSON does', { a: 1, b: undefined }, 'json', '{"a":1}'],
    ['a text as itself', 'not an order', 'text', 'not an order'],
  ])('writes %s', (_case, value, format, expected) => {
    const written = writeBytes(value, format, 'value');
    expect(written === null ? null : new TextDecoder().decode(written)).toBe(expected);
  });

  it('writes the bytes of a text in Base64', () => {
    expect(writeBytes('AAH+/w==', 'base64', 'value')).toEqual(new Uint8Array([0, 1, 254, 255]));
  });

  it.each<[string, unknown, KafkaFormat, string]>([
    ['undefined as JSON', undefined, 'json', 'value is undefined, which JSON has no form for'],
    [
      'a number that is not finite',
      { total: Number.NaN },
      'json',
      'value.total is a number that is not finite, which JSON has no form for',
    ],
    ['infinity in a list', [1, Infinity], 'json', 'value.1 is a number that is not finite, which JSON has no form for'],
    ['undefined in a list', [1, undefined], 'json', 'value.1 is undefined, which JSON has no form for'],
    ['a bigint', { id: 1n }, 'json', 'value.id is a bigint, which JSON has no form for'],
    ['a function', { f: () => 1 }, 'json', 'value.f is a function, which JSON has no form for'],
    ['an object as text', { a: 1 }, 'text', 'value must be a text for the format text, not an object'],
    ['a number as text', 7, 'text', 'value must be a text for the format text, not a number'],
    ['a list as Base64', [1], 'base64', 'value must be a text for the format base64, not a list'],
    ['a text that is not Base64', 'not base64!', 'base64', 'value is not Base64'],
    ['Base64 without its padding', 'AAH+/w', 'base64', 'value is not Base64'],
  ])('refuses %s', (_case, value, format, message) => {
    expect(() => writeBytes(value, format, 'value')).toThrow(new FormatError(message));
  });

  it('names what it writes in its errors, never the value', () => {
    expect(() => writeBytes({ secret: 's3cret', n: Number.NaN }, 'json', 'messages.2.value')).toThrow(
      'messages.2.value.n is a number that is not finite, which JSON has no form for',
    );
  });
});

describe('readHeaders', () => {
  it('reads bytes and texts as texts, and a header that comes more than once as a list', () => {
    expect(
      readHeaders({
        type: bytes('OrderPlaced'),
        'Correlation-Id': 'c-1',
        tag: [bytes('a'), 'b'],
        empty: new Uint8Array(0),
        missing: undefined,
        none: null,
      }),
    ).toEqual({ type: 'OrderPlaced', 'Correlation-Id': 'c-1', tag: ['a', 'b'], empty: '' });
  });

  it('replaces bytes that are not UTF-8, so that a header never stops a message', () => {
    expect(readHeaders({ odd: NOT_UTF8 })).toEqual({ odd: '{��}' });
  });

  it('reads no headers as none', () => {
    expect(readHeaders(undefined)).toEqual({});
  });
});

describe('writeHeaders', () => {
  it('writes texts, numbers and booleans as texts, a list as the name once for each value, and leaves out none', () => {
    expect(
      writeHeaders(
        { type: 'OrderPlaced', version: 2, test: false, tag: ['a', 3], gone: null, unset: undefined },
        'headers',
      ),
    ).toEqual([
      ['type', 'OrderPlaced'],
      ['version', '2'],
      ['test', 'false'],
      ['tag', 'a'],
      ['tag', '3'],
    ]);
  });

  it('writes no headers for none', () => {
    expect(writeHeaders(undefined, 'headers')).toEqual([]);
    expect(writeHeaders(null, 'headers')).toEqual([]);
  });

  it.each<[string, unknown, string]>([
    ['a text', 'type=x', 'headers must be an object of names and texts, not a string'],
    ['a list', [['type', 'x']], 'headers must be an object of names and texts, not a list'],
    ['an object as a value', { meta: { a: 1 } }, 'headers.meta must be a text, a number or a boolean, not an object'],
    [
      'an object in a list',
      { tag: ['a', { b: 1 }] },
      'headers.tag must be a text, a number or a boolean, not an object',
    ],
  ])('refuses %s', (_case, headers, message) => {
    expect(() => writeHeaders(headers, 'headers')).toThrow(new FormatError(message));
  });
});
