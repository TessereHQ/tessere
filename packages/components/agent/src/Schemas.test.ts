import { describe, expect, it } from '@jest/globals';
import { isOpen, outputInstruction, parseJson, toStrict, toStructuredOutput } from './Schemas';

const order = {
  type: 'object',
  properties: { customerId: { type: 'string' }, status: { enum: ['open', 'shipped'] } },
  required: ['customerId'],
};

describe('toStructuredOutput', () => {
  it('drops the constraints providers leave out, and closes every object, at any depth', () => {
    expect(
      toStructuredOutput({
        type: 'object',
        properties: {
          cost: { type: 'number', minimum: 0 },
          lines: { type: 'array', minItems: 1, items: { type: 'object', properties: { sku: { maxLength: 3 } } } },
          kind: { enum: ['a'], default: 'a' },
        },
        required: ['cost'],
      }),
    ).toEqual({
      type: 'object',
      properties: {
        cost: { type: 'number' },
        lines: { type: 'array', items: { type: 'object', properties: { sku: {} }, additionalProperties: false } },
        kind: { enum: ['a'] },
      },
      required: ['cost'],
      additionalProperties: false,
    });
  });

  it('leaves a map and an object with additionalProperties open, with their values converted', () => {
    // A map(number) and an object with additionalProperties = true, as toJsonSchema exports them.
    const stock = { type: 'object', properties: {}, additionalProperties: { type: 'number', minimum: 0 } };
    const extra = { type: 'object', properties: { sku: { type: 'string' } }, additionalProperties: true };
    expect(
      toStructuredOutput({
        type: 'object',
        properties: { stock, extra },
        required: ['stock', 'extra'],
        additionalProperties: false,
      }),
    ).toEqual({
      type: 'object',
      properties: {
        stock: { type: 'object', properties: {}, additionalProperties: { type: 'number' } },
        extra,
      },
      required: ['stock', 'extra'],
      additionalProperties: false,
    });
  });
});

describe('isOpen', () => {
  it('finds an object, at any depth, that allows properties it does not declare', () => {
    expect(isOpen({ type: 'object', additionalProperties: true })).toBe(true);
    expect(
      isOpen({ type: 'object', properties: { lines: { type: 'array', items: { additionalProperties: {} } } } }),
    ).toBe(true);
    expect(isOpen({ anyOf: [{ type: 'string' }, { type: 'object', additionalProperties: { type: 'number' } }] })).toBe(
      true,
    );
  });

  it('takes closed objects, property names and data for what they are', () => {
    expect(isOpen(order)).toBe(false);
    expect(isOpen({ type: 'object', additionalProperties: false })).toBe(false);
    expect(
      isOpen({
        type: 'object',
        properties: { additionalProperties: { type: 'boolean' } },
        default: { additionalProperties: true },
        examples: [{ additionalProperties: true }],
        additionalProperties: false,
      }),
    ).toBe(false);
    expect(isOpen({ enum: [{ additionalProperties: true }] })).toBe(false);
  });
});

describe('toStrict', () => {
  it('gives a schema for strict mode when every property is required and no other is allowed', () => {
    expect(toStrict({ type: 'object', properties: { a: { type: 'string', minLength: 1 } }, required: ['a'] })).toEqual({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a'],
      additionalProperties: false,
    });
  });

  it('gives undefined where strict mode would change what the schema accepts', () => {
    expect(toStrict(order)).toBeUndefined();
    expect(toStrict({ type: 'object', properties: { a: {} }, required: ['a'], additionalProperties: true })).toBe(
      undefined,
    );
    expect(toStrict({ type: 'object' })).toBeUndefined();
    expect(toStrict({ type: 'array', items: [{ type: 'object' }] })).toBeUndefined();
  });

  it('accepts schemas without objects, and closed objects without properties', () => {
    expect(toStrict({ type: 'string', enum: ['a'] })).toEqual({ type: 'string', enum: ['a'] });
    expect(toStrict({ type: 'object', additionalProperties: false })).toEqual({
      type: 'object',
      additionalProperties: false,
      required: [],
    });
  });
});

describe('parseJson', () => {
  it.each([
    ['{"a":1}', { a: 1 }],
    ['  [1, 2] ', [1, 2]],
    ['Here it is:\n```json\n{"a":1}\n```', { a: 1 }],
    ['The answer is {"a":1}.', { a: 1 }],
    ['not json', undefined],
    ['{ broken', undefined],
    ['```\nnot json\n```', undefined],
    ['```json{"a":1}```', { a: 1 }],
    ['```\n{"a":1}\n``` and ```\n{"b":2}\n```', { a: 1 }],
    ['```json\n{"a":1}', { a: 1 }],
  ])('reads %j', (text, value) => {
    expect(parseJson(text)).toEqual(value);
  });

  it('reads a long text with a fence it never closes in time linear in its length', () => {
    const started = performance.now();
    expect(parseJson(`\`\`\`${' '.repeat(200_000)}x`)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('outputInstruction', () => {
  it('asks for JSON of the shape of the schema', () => {
    expect(outputInstruction({ type: 'object' })).toBe(
      'Give your final answer as JSON only, with no other text, matching this JSON Schema: {"type":"object"}',
    );
  });
});
