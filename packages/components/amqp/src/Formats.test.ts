import { describe, expect, it } from '@jest/globals';
import { CONTENT_TYPES, FormatError, isBytes, readBody, scriptValue, writeBody, writeSimpleValues } from './Formats';
import type { AmqpBody } from './Formats';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const data = (text: string): AmqpBody => ({ kind: 'data', bytes: bytes(text) });

describe('readBody', () => {
  it('reads data sections as JSON, text or Base64', () => {
    expect(readBody(data('{"orderId":"o-1"}'), 'json')).toEqual({ orderId: 'o-1' });
    expect(readBody(data('héllo'), 'text')).toBe('héllo');
    expect(readBody({ kind: 'data', bytes: new Uint8Array([0, 1, 254, 255]) }, 'base64')).toBe('AAH+/w==');
    expect(readBody(data(''), 'json')).toBeNull();
    expect(readBody(data(''), 'text')).toBe('');
  });

  it('reads no body as null, whatever the format', () => {
    for (const format of ['json', 'text', 'base64'] as const) {
      expect(readBody({ kind: 'none' }, format)).toBeNull();
    }
  });

  it("reads an AMQP value that is a text, as a JMS text message's, in every format", () => {
    const value: AmqpBody = { kind: 'value', value: '{"orderId":"o-1"}' };
    expect(readBody(value, 'json')).toEqual({ orderId: 'o-1' });
    expect(readBody(value, 'text')).toBe('{"orderId":"o-1"}');
    expect(readBody(value, 'base64')).toBe(Buffer.from('{"orderId":"o-1"}').toString('base64'));
  });

  it('reads an AMQP value that is binary as data, and any other as JSON reads it', () => {
    expect(readBody({ kind: 'value', value: Buffer.from('{"a":1}') }, 'json')).toEqual({ a: 1 });
    expect(readBody({ kind: 'value', value: Buffer.from([1, 2]) }, 'base64')).toBe('AQI=');
    expect(
      readBody(
        {
          kind: 'value',
          value: new Map<unknown, unknown>([
            ['when', new Date(0)],
            [7, null],
          ]),
        },
        'json',
      ),
    ).toEqual({ when: '1970-01-01T00:00:00.000Z', 7: null });
    expect(readBody({ kind: 'value', value: null }, 'json')).toBeNull();
    expect(readBody({ kind: 'sequence', values: [[1, 2], ['a']] }, 'json')).toEqual([[1, 2], ['a']]);
  });

  it.each<[AmqpBody, string, string]>([
    [data('{nope'), 'json', 'its body is not JSON'],
    [{ kind: 'data', bytes: new Uint8Array([0xff, 0xfe]) }, 'text', 'its body is not UTF-8 text'],
    [{ kind: 'data', bytes: new Uint8Array([0xff]) }, 'json', 'its body is not UTF-8 text'],
    [{ kind: 'value', value: 'not json' }, 'json', 'its body is not JSON'],
    [
      { kind: 'value', value: { a: 1 } },
      'text',
      "its body is an AMQP value that is an object, which text doesn't read",
    ],
    [{ kind: 'value', value: 7 }, 'base64', "its body is an AMQP value that is a number, which base64 doesn't read"],
    [{ kind: 'sequence', values: [[1]] }, 'text', "its body is a sequence of AMQP values, which text doesn't read"],
  ])('refuses %j in %s', (body, format, message) => {
    expect(() => readBody(body, format as never)).toThrow(new FormatError(message));
  });
});

describe('writeBody', () => {
  it('writes JSON, text and the bytes of Base64, with their content types', () => {
    expect(writeBody({ orderId: 'o-1', skip: undefined }, 'json', 'value')).toEqual({
      bytes: bytes('{"orderId":"o-1"}'),
      contentType: 'application/json',
    });
    expect(writeBody(null, 'json', 'value')).toEqual({ bytes: bytes('null'), contentType: CONTENT_TYPES.json });
    expect(writeBody('héllo', 'text', 'value')).toEqual({
      bytes: bytes('héllo'),
      contentType: 'text/plain; charset=utf-8',
    });
    expect(writeBody('AAH+/w==', 'base64', 'value')).toEqual({
      bytes: new Uint8Array([0, 1, 254, 255]),
      contentType: 'application/octet-stream',
    });
  });

  it.each([
    [undefined, 'json', 'value is undefined, which JSON has no form for'],
    [{ total: Infinity }, 'json', 'value.total is a number that is not finite, which JSON has no form for'],
    [[1, undefined], 'json', 'value.1 is undefined, which JSON has no form for'],
    [{ when: 10n }, 'json', 'value.when is a bigint, which JSON has no form for'],
    [{ a: 1 }, 'text', 'value must be a text for the format text, not an object'],
    [[1], 'base64', 'value must be a text for the format base64, not a list'],
    ['!', 'base64', 'value is not Base64'],
  ])('refuses %j in %s', (value, format, message) => {
    expect(() => writeBody(value, format as never, 'value')).toThrow(new FormatError(message));
  });
});

describe('writeSimpleValues', () => {
  it('gives the names and values, leaving out null and undefined', () => {
    expect(
      writeSimpleValues({ type: 'OrderPlaced', count: 2, rush: false, none: null, skip: undefined }, 'properties'),
    ).toEqual([
      ['type', 'OrderPlaced'],
      ['count', 2],
      ['rush', false],
    ]);
    expect(writeSimpleValues(undefined, 'properties')).toEqual([]);
    expect(writeSimpleValues({ 'x-opt-delivery-delay': 500 }, 'annotations', 'x-')).toEqual([
      ['x-opt-delivery-delay', 500],
    ]);
  });

  it.each([
    ['text', 'properties must be an object of names and values, not a string'],
    [[1], 'properties must be an object of names and values, not a list'],
    [{ meta: { a: 1 } }, 'properties.meta must be a text, a number or a boolean, not an object'],
    [{ total: NaN }, 'properties.total is a number that is not finite'],
  ])('refuses %j', (values, message) => {
    expect(() => writeSimpleValues(values, 'properties')).toThrow(new FormatError(message));
  });

  it('refuses an annotation that is not named x-', () => {
    expect(() => writeSimpleValues({ delay: 5 }, 'annotations', 'x-')).toThrow('annotations.delay must be named x-…');
  });
});

describe('scriptValue and isBytes', () => {
  it("gives AMQP's values as a script reads them", () => {
    expect(scriptValue(undefined)).toBeNull();
    expect(scriptValue(Number.NaN)).toBeNull();
    expect(scriptValue(12n)).toBe(12);
    expect(scriptValue(2n ** 64n)).toBe('18446744073709551616');
    expect(scriptValue(new Date(Number.NaN))).toBeNull();
    expect(scriptValue({ list: [Buffer.from('a')], flag: true })).toEqual({ list: ['YQ=='], flag: true });
  });

  it('knows bytes of any realm', () => {
    expect(isBytes(Buffer.from('a'))).toBe(true);
    expect(isBytes(new Uint8Array(1))).toBe(true);
    expect(isBytes('a')).toBe(false);
    expect(isBytes(new Uint16Array(1))).toBe(false);
  });
});
