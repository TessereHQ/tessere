import { describe, expect, it } from '@jest/globals';
import type { Schema } from '@tessere/core';
import { canonical, checkValue, itemPath, keyPath, typeNoun } from './Check';

const order: Schema = {
  type: 'object',
  properties: [
    { name: 'item', schema: { type: 'string', minLength: 2, maxLength: 5 }, required: true },
    { name: 'quantity', schema: { type: 'integer', minimum: 1, maximum: 100 }, default: 1 },
    { name: 'weight', schema: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 50 } },
    { name: 'country', schema: { type: 'string', enum: ['NL', 'DE'] } },
    { name: 'code', schema: { type: 'string', pattern: '[A-Z]{3}' } },
    { name: 'email', schema: { type: 'string', format: 'email' } },
    { name: 'note', schema: { type: 'string', nullable: true } },
  ],
};

function problems(schema: Schema, value: unknown): unknown {
  const checked = checkValue(schema, value);
  return checked.ok ? [] : checked.problems.map(({ message }) => message);
}

describe('checkValue', () => {
  it('gives the value, with the defaults applied to a copy', () => {
    const given = { item: 'cup' };
    expect(checkValue(order, given)).toEqual({ ok: true, value: { item: 'cup', quantity: 1 } });
    expect(given).toEqual({ item: 'cup' });
  });

  it('reports a problem for each value, at its path, without showing the value', () => {
    const checked = checkValue(
      order,
      { item: 'c', quantity: 0, weight: 50, country: 'BE', code: 'ABCD', email: 'x', note: 1, extra: true },
      { what: 'The parameters' },
    );
    expect(checked).toEqual({
      ok: false,
      problems: [
        { path: 'item', code: 'minLength', message: 'item must be at least 2 characters long' },
        { path: 'quantity', code: 'minimum', message: 'quantity must be at least 1' },
        { path: 'weight', code: 'exclusiveMaximum', message: 'weight must be less than 50' },
        { path: 'country', code: 'enum', message: 'country must be one of NL, DE' },
        { path: 'code', code: 'pattern', message: 'code must match the pattern [A-Z]{3}' },
        { path: 'email', code: 'format', message: 'email must be an email address' },
        { path: 'note', code: 'type', message: 'note must be a string or null' },
        { path: 'extra', code: 'unknown', message: expect.stringContaining('extra is not a property') },
      ],
    });
  });

  it('checks the other limits, one problem for each value', () => {
    expect(problems(order, { item: 'longer', quantity: 101, weight: 0 })).toEqual([
      'item must be at most 5 characters long',
      'quantity must be at most 100',
      'weight must be greater than 0',
    ]);
  });

  it('counts the length of a string in code points', () => {
    expect(problems({ type: 'string', maxLength: 2 }, '😀😀')).toEqual([]);
  });

  it('matches a pattern against the whole string', () => {
    expect(problems({ type: 'string', pattern: '[0-9]+' }, 'abc1')).toEqual([
      'The value must match the pattern [0-9]+',
    ]);
    expect(problems({ type: 'string', pattern: '[0-9]+' }, '123')).toEqual([]);
  });

  it('accepts null only where the schema is nullable, or any value', () => {
    expect(problems({ type: 'string' }, null)).toEqual(['The value must be a string']);
    expect(problems({ type: 'string', nullable: true }, null)).toEqual([]);
    expect(problems({ type: 'any' }, null)).toEqual([]);
  });

  it('tells each type apart', () => {
    const cases: [Schema['type'], unknown][] = [
      ['number', 'x'],
      ['number', Number.NaN],
      ['integer', 1.5],
      ['boolean', 'true'],
      ['object', []],
      ['array', {}],
      ['map', 'x'],
    ];
    for (const [type, value] of cases) {
      const schema = { type, ...(type === 'array' ? { items: { type: 'any' } } : {}) } as Schema;
      expect(checkValue(schema, value)).toMatchObject({ ok: false, problems: [{ code: 'type' }] });
    }
  });

  it('says what is missing, as a whole', () => {
    expect(checkValue({ type: 'string' }, undefined, { what: 'The parameters' })).toEqual({
      ok: false,
      problems: [{ path: '', code: 'required', message: 'The parameters must be given' }],
    });
  });

  it('checks the items of a list, and the list as a whole', () => {
    const tags: Schema = { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, uniqueItems: true };
    expect(problems(tags, ['a', 1])).toEqual(['[1] must be a string']);
    expect(problems(tags, [])).toEqual(['The value must have at least 1 item']);
    expect(problems(tags, ['a', 'b', 'c', 'd'])).toEqual(['The value must have at most 3 items']);
    expect(problems(tags, ['a', 'a'])).toEqual(['The value must not have two equal items']);
    expect(problems({ type: 'array', items: { type: 'any' }, minItems: 2 }, [1])).toEqual([
      'The value must have at least 2 items',
    ]);
  });

  it('checks the values of a map, whose keys are data', () => {
    const rates: Schema = { type: 'map', values: { type: 'number' } };
    expect(checkValue(rates, { NL: 1, 'x-y': 2 })).toEqual({ ok: true, value: { NL: 1, 'x-y': 2 } });
    expect(checkValue(rates, { 'x-y': 'high' })).toEqual({
      ok: false,
      problems: [{ path: '["x-y"]', code: 'type', message: '["x-y"] must be a number' }],
    });
  });

  it('applies defaults inside objects that are there, including one a default gives', () => {
    const address: Schema = {
      type: 'object',
      properties: [
        {
          name: 'address',
          schema: {
            type: 'object',
            properties: [{ name: 'country', schema: { type: 'string' }, default: 'NL' }],
          },
          default: {},
        },
        {
          name: 'billing',
          schema: { type: 'object', properties: [{ name: 'country', schema: { type: 'string' }, default: 'NL' }] },
        },
      ],
    };
    expect(checkValue(address, {})).toEqual({ ok: true, value: { address: { country: 'NL' } } });
  });

  it('accepts undeclared keys of an object that allows them, and treats undefined as left out', () => {
    expect(checkValue({ type: 'object', additionalProperties: true }, { a: 1 })).toEqual({ ok: true, value: { a: 1 } });
    expect(checkValue({ type: 'object', properties: [] }, { a: undefined })).toMatchObject({ ok: true });
    expect(problems({ type: 'object' }, { a: 1 })).toEqual(['a is not a property. Available: none']);
  });

  it('checks the formats of the distribution, and accepts a value of an unknown one', () => {
    const formats = { sku: { type: 'string' as const, test: (value: unknown) => value === 'ABC' } };
    expect(checkValue({ type: 'string', format: 'sku' }, 'ABC', { formats })).toMatchObject({ ok: true });
    expect(problems({ type: 'string', format: 'sku' }, 'ABC')).toEqual([]);
    expect(checkValue({ type: 'string', format: 'sku' }, 'XYZ', { formats })).toMatchObject({
      problems: [{ message: "The value must be in the format 'sku'" }],
    });
  });

  it('checks and gives a value with a toJSON method as what it gives, as a date as its ISO text', () => {
    // As a Day.js date is: fields of its own, and a toJSON on its prototype,
    // which a copy made with structuredClone would lose.
    class Stamp {
      readonly $d: Date;
      readonly $y: number;

      constructor(text: string) {
        this.$d = new Date(text);
        this.$y = this.$d.getUTCFullYear();
      }

      toJSON(): string {
        return this.$d.toISOString();
      }
    }
    const at = new Stamp('2026-03-01T10:00:00Z');
    const text = '2026-03-01T10:00:00.000Z';
    expect(checkValue({ type: 'any' }, { at })).toEqual({ ok: true, value: { at: text } });
    const schema: Schema = {
      type: 'object',
      properties: [{ name: 'at', schema: { type: 'string', format: 'date-time' }, required: true }],
    };
    expect(checkValue(schema, { at })).toEqual({ ok: true, value: { at: text } });
    expect(checkValue({ type: 'array', items: { type: 'string' } }, [new Date(text)])).toEqual({
      ok: true,
      value: [text],
    });
  });
});

describe('paths and nouns', () => {
  it('writes paths as expressions read them', () => {
    expect(keyPath('', 'a')).toBe('a');
    expect(keyPath('a', 'b')).toBe('a.b');
    expect(keyPath('a', 'x-y')).toBe('a["x-y"]');
    expect(itemPath('a', 2)).toBe('a[2]');
  });

  it('names every type', () => {
    expect(
      ['string', 'number', 'integer', 'boolean', 'object', 'map', 'array', 'any'].map((type) =>
        typeNoun(type as Schema['type']),
      ),
    ).toEqual(['a string', 'a number', 'an integer', 'true or false', 'an object', 'an object', 'a list', 'a value']);
  });

  it('compares values whatever the order of their keys', () => {
    expect(canonical({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(canonical({ a: [1, { c: 3, d: 2 }], b: 1 }));
    expect(canonical(undefined)).toBe('undefined');
  });
});
