import { describe, expect, it } from '@jest/globals';
import type { Schema } from '@tessere/core';
import { toJsonSchema } from './Export';
import { formatOf } from './Formats';

describe('toJsonSchema', () => {
  it('writes out what Tessere implies: types, required properties, closed objects and whole-string patterns', () => {
    const params: Schema = {
      type: 'object',
      description: 'An order',
      properties: [
        {
          name: 'weight',
          schema: { type: 'number', exclusiveMinimum: 0, description: 'In kilograms' },
          required: true,
        },
        { name: 'country', schema: { type: 'string', enum: ['NL', 'DE'] }, required: true },
        { name: 'code', schema: { type: 'string', pattern: '[A-Z]{3}', minLength: 3, maxLength: 3 } },
        { name: 'quantity', schema: { type: 'integer', minimum: 1, maximum: 9 }, required: true, default: 1 },
        {
          name: 'tags',
          schema: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, uniqueItems: true },
        },
        { name: 'rates', schema: { type: 'map', values: { type: 'number' } } },
        { name: '@type', schema: { type: 'any' } },
        { name: 'password', schema: { type: 'string', sensitive: true } },
      ],
    };
    expect(toJsonSchema(params)).toEqual({
      type: 'object',
      description: 'An order',
      properties: {
        weight: { type: 'number', exclusiveMinimum: 0, description: 'In kilograms' },
        country: { type: 'string', enum: ['NL', 'DE'] },
        code: { type: 'string', pattern: '^(?:[A-Z]{3})$', minLength: 3, maxLength: 3 },
        quantity: { type: 'integer', minimum: 1, maximum: 9, default: 1 },
        tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, uniqueItems: true },
        rates: { type: 'object', additionalProperties: { type: 'number' } },
        '@type': {},
        password: { type: 'string' },
      },
      // A property with a default may be left out.
      required: ['weight', 'country'],
      additionalProperties: false,
    });
  });

  it('adds null to the type and to an enum, for a nullable schema', () => {
    expect(toJsonSchema({ type: 'string', nullable: true })).toEqual({ type: ['string', 'null'] });
    expect(toJsonSchema({ type: 'string', enum: ['a'], nullable: true })).toEqual({
      type: ['string', 'null'],
      enum: ['a', null],
    });
  });

  it('keeps documentation, and an open object open', () => {
    expect(toJsonSchema({ type: 'object', additionalProperties: true, title: 'T', examples: [{ a: 1 }] })).toEqual({
      type: 'object',
      title: 'T',
      properties: {},
      additionalProperties: true,
      examples: [{ a: 1 }],
    });
  });

  it('gives a format its name, and the pattern of a pattern-based one of the distribution', () => {
    const formats = {
      sku: formatOf('sku', { type: 'string', pattern: '[A-Z]{3}' }),
      iban: formatOf('iban', { type: 'string', export: 'isIban' }, { isIban: () => true }),
    };
    expect(toJsonSchema({ type: 'string', format: 'email' }, formats)).toEqual({ type: 'string', format: 'email' });
    expect(toJsonSchema({ type: 'string', format: 'iban' }, formats)).toEqual({ type: 'string', format: 'iban' });
    expect(toJsonSchema({ type: 'string', format: 'sku' }, formats)).toEqual({
      type: 'string',
      format: 'sku',
      pattern: '^(?:[A-Z]{3})$',
    });
    expect(toJsonSchema({ type: 'string', format: 'sku', pattern: 'A.*' }, formats)).toEqual({
      type: 'string',
      format: 'sku',
      pattern: '^(?:A.*)$',
      allOf: [{ pattern: '^(?:[A-Z]{3})$' }],
    });
  });
});
