import { describe, expect, it } from '@jest/globals';
import { outputInstruction, parseJson, toStrict, toStructuredOutput, withoutKeys } from './Schemas';

const order = {
  type: 'object',
  properties: { customerId: { type: 'string' }, status: { enum: ['open', 'shipped'] } },
  required: ['customerId'],
};

describe('withoutKeys', () => {
  it('leaves out the properties a script binds, and their requirement', () => {
    expect(withoutKeys(order, ['customerId'])).toEqual({
      type: 'object',
      properties: { status: { enum: ['open', 'shipped'] } },
      required: [],
    });
  });

  it('gives a schema as it is when there is nothing to leave out, or it is not of an object', () => {
    expect(withoutKeys(order, [])).toBe(order);
    const text = { type: 'string' };
    expect(withoutKeys(text, ['a'])).toBe(text);
    expect(withoutKeys({ type: 'object', properties: { a: {} } }, ['a'])).toEqual({ type: 'object', properties: {} });
  });
});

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
  ])('reads %j', (text, value) => {
    expect(parseJson(text)).toEqual(value);
  });
});

describe('outputInstruction', () => {
  it('asks for JSON of the shape of the schema', () => {
    expect(outputInstruction({ type: 'object' })).toBe(
      'Give your final answer as JSON only, with no other text, matching this JSON Schema: {"type":"object"}',
    );
  });
});
