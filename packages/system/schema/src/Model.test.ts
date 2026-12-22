import { describe, expect, it } from '@jest/globals';
import type { Schema } from '@tessere/core';
import { hasSensitive, readsSensitive, redact, validateSchema, withoutProperties } from './Model';

describe('validateSchema', () => {
  it('accepts a schema that is valid', () => {
    expect(
      validateSchema({
        type: 'object',
        properties: [
          { name: 'a', schema: { type: 'string', minLength: 1, format: 'email' }, required: true },
          { name: 'p', schema: { type: 'string', pattern: '[a-z]+' } },
          { name: 'b', schema: { type: 'integer', enum: [1, 2], minimum: 0 }, default: 1 },
          { name: 'c', schema: { type: 'array', items: { type: 'map', values: { type: 'any' } } } },
        ],
        examples: [{ a: 'x@y.z' }],
      }),
    ).toEqual([]);
  });

  it('names every problem, where it is', () => {
    expect(validateSchema('nope' as unknown as Schema)).toEqual(['A schema must be an object']);
    expect(validateSchema({ type: 'nope' } as unknown as Schema)).toEqual([
      "'nope' is not a type. Types: string, number, integer, boolean, object, array, map, any",
    ]);
    expect(
      validateSchema({
        type: 'object',
        maxLength: 3,
        properties: [
          { name: 'a', schema: { type: 'string', minLength: -1, minimum: 1, pattern: '(' } },
          { name: 'a', schema: { type: 'number', maximum: Number.NaN, format: 'email' } },
          { name: 'b', schema: { type: 'string', format: 'nope', enum: [] } },
          { name: 'c', schema: { type: 'integer', enum: ['x'] }, required: true, default: 'x' },
          { name: 'd', schema: { type: 'array' } },
          { name: 'e', schema: { type: 'map' } },
        ],
        examples: [1],
      }),
    ).toEqual([
      "'maxLength' doesn't apply to the type object",
      "a: 'minimum' doesn't apply to the type string",
      "a: 'minLength' must be an integer, 0 or more",
      expect.stringContaining("a: 'pattern' is not a valid regular expression"),
      "the property 'a' is declared twice",
      "a: 'maximum' must be a number",
      "a: the format 'email' is for the type string, not number",
      expect.stringContaining("b: 'nope' is not a format. Formats: date"),
      "b: 'enum' must list strings, at least one",
      "c: 'enum' must list integers, at least one",
      "c: a property with a default can't be required",
      'c: The default must be an integer',
      'd: a list needs the schema of its items',
      'e: a map needs the schema of its values',
      'Example 1 must be an object',
    ]);
  });

  it('checks the schemas of items and values', () => {
    expect(validateSchema({ type: 'array', items: { type: 'string', minimum: 1 } })).toEqual([
      "[]: 'minimum' doesn't apply to the type string",
    ]);
    expect(validateSchema({ type: 'map', values: { type: 'string', minimum: 1 } })).toEqual([
      "{}: 'minimum' doesn't apply to the type string",
    ]);
  });
});

describe('withoutProperties', () => {
  const order: Schema = {
    type: 'object',
    properties: [
      { name: 'customerId', schema: { type: 'string' }, required: true },
      { name: 'status', schema: { type: 'string' } },
    ],
  };

  it('leaves out the properties a script binds', () => {
    expect(withoutProperties(order, ['customerId'])).toEqual({
      type: 'object',
      properties: [{ name: 'status', schema: { type: 'string' } }],
    });
    expect(withoutProperties({ type: 'object' }, ['a'])).toEqual({ type: 'object', properties: [] });
  });

  it('gives a schema as it is when there is nothing to leave out, or it is not of an object', () => {
    expect(withoutProperties(order, [])).toBe(order);
    const text: Schema = { type: 'string' };
    expect(withoutProperties(text, ['a'])).toBe(text);
  });
});

describe('redact', () => {
  const login: Schema = {
    type: 'object',
    properties: [
      { name: 'user', schema: { type: 'string' } },
      { name: 'password', schema: { type: 'string', sensitive: true } },
      {
        name: 'cards',
        schema: {
          type: 'array',
          items: { type: 'object', properties: [{ name: 'number', schema: { type: 'string', sensitive: true } }] },
        },
      },
      { name: 'tokens', schema: { type: 'array', items: { type: 'string', sensitive: true } } },
      { name: 'keys', schema: { type: 'map', values: { type: 'string', sensitive: true } } },
    ],
    additionalProperties: true,
  };

  it('leaves out the values a schema marks sensitive, at any depth', () => {
    expect(
      redact(login, {
        user: 'ada',
        password: 'hunter2',
        cards: [{ number: '4111' }],
        tokens: ['t1'],
        keys: { a: 'k1' },
        other: 1,
      }),
    ).toEqual({ user: 'ada', cards: [{}], keys: {}, other: 1 });
  });

  it('masks the values a schema marks sensitive, at any depth, when given a mask', () => {
    const mask = { mask: '‹sensitive›' };
    expect(
      redact(
        login,
        { user: 'ada', password: 'hunter2', cards: [{ number: '4111' }], tokens: ['t1', 't2'], keys: { a: 'k1' } },
        mask,
      ),
    ).toEqual({
      user: 'ada',
      password: '‹sensitive›',
      cards: [{ number: '‹sensitive›' }],
      tokens: ['‹sensitive›', '‹sensitive›'],
      keys: { a: '‹sensitive›' },
    });
    expect(redact({ type: 'string', sensitive: true }, 'secret', mask)).toBe('‹sensitive›');
    // A value that isn't there isn't masked.
    expect(redact({ type: 'string', sensitive: true }, undefined, mask)).toBeUndefined();
    expect(redact(login, { user: 'ada' }, mask)).toEqual({ user: 'ada' });
  });

  it('masks a value of another kind than its schema expects whole, when strict and the schema holds a sensitive value', () => {
    const strict = { mask: '‹sensitive›', strict: true };
    const params: Schema = {
      type: 'object',
      properties: [
        { name: 'user', schema: { type: 'string' } },
        { name: 'login', schema: login },
        { name: 'shown', schema: { type: 'object', properties: [{ name: 'a', schema: { type: 'string' } }] } },
      ],
    };
    // Without strict, a value of the wrong shape is given as it is.
    expect(redact(params, { login: 'ada:hunter2' }, { mask: '‹sensitive›' })).toEqual({ login: 'ada:hunter2' });
    expect(redact(params, { user: 'ada', login: 'ada:hunter2', shown: 'plain' }, strict)).toEqual({
      user: 'ada',
      login: '‹sensitive›',
      // Its schema marks nothing sensitive.
      shown: 'plain',
    });
    expect(redact(params, 'ada:hunter2', strict)).toBe('‹sensitive›');
    expect(redact(login, { cards: 'all of them', tokens: { a: 't1' }, keys: ['k1'] }, strict)).toEqual({
      cards: '‹sensitive›',
      tokens: '‹sensitive›',
      keys: '‹sensitive›',
    });
    expect(redact(login, { cards: ['4111'] }, strict)).toEqual({ cards: ['‹sensitive›'] });
    // Without a mask, it is left out.
    expect(redact(params, { user: 'ada', login: 'ada:hunter2' }, { strict: true })).toEqual({ user: 'ada' });
    // A value that fits is masked as without strict, and null is shown.
    expect(redact(params, { login: { user: 'ada', password: 'hunter2' } }, strict)).toEqual({
      login: { user: 'ada', password: '‹sensitive›' },
    });
    expect(redact(params, { login: null }, strict)).toEqual({ login: null });
  });

  it('gives undefined for a value that is sensitive as a whole, and the value without a schema', () => {
    expect(redact({ type: 'string', sensitive: true }, 'secret')).toBeUndefined();
    expect(redact(undefined, { a: 1 })).toEqual({ a: 1 });
    expect(redact({ type: 'string' }, 'shown')).toBe('shown');
  });

  it('tells whether a schema marks anything sensitive', () => {
    expect(hasSensitive(login)).toBe(true);
    expect(hasSensitive({ type: 'array', items: { type: 'string' } })).toBe(false);
    expect(hasSensitive({ type: 'map', values: { type: 'string', sensitive: true } })).toBe(true);
  });

  it('tells whether what a path reads may be or hold a sensitive value', () => {
    // The value at the path is sensitive, or inside one.
    expect(readsSensitive(login, ['password'])).toBe(true);
    expect(readsSensitive(login, ['password', 'length'])).toBe(true);
    expect(readsSensitive(login, ['cards', '0', 'number'])).toBe(true);
    // It holds one.
    expect(readsSensitive(login, [])).toBe(true);
    expect(readsSensitive(login, ['cards'])).toBe(true);
    // A part the schema doesn't describe reads the value reached before it.
    expect(readsSensitive(login, ['cards', 'map'])).toBe(true);
    expect(readsSensitive(login, ['tokens', 'length'])).toBe(true);
    // Neither.
    expect(readsSensitive(login, ['user'])).toBe(false);
    expect(readsSensitive(login, ['user', 'length'])).toBe(false);
    expect(readsSensitive(login, ['unknown'])).toBe(true);
    expect(readsSensitive({ type: 'map', values: { type: 'string' } }, ['any'])).toBe(false);
    expect(readsSensitive({ type: 'map', values: { type: 'string', sensitive: true } }, ['any'])).toBe(true);
    expect(readsSensitive(undefined, ['password'])).toBe(false);
  });

  it('counts a part that is any as sensitive, with any, for a value that may hold a copy', () => {
    const order: Schema = {
      type: 'object',
      properties: [
        { name: 'id', schema: { type: 'integer' } },
        { name: 'details', schema: { type: 'any' } },
        { name: 'notes', schema: { type: 'array', items: { type: 'any' } } },
      ],
    };
    const any = { any: true };
    expect(readsSensitive(order, ['details'])).toBe(false);
    expect(readsSensitive(order, ['details'], any)).toBe(true);
    expect(readsSensitive(order, ['details', 'card'], any)).toBe(true);
    expect(readsSensitive(order, ['notes', '0'], any)).toBe(true);
    // The value holds one.
    expect(readsSensitive(order, [], any)).toBe(true);
    expect(readsSensitive({ type: 'any' }, [], any)).toBe(true);
    expect(readsSensitive({ type: 'any' }, ['card'], any)).toBe(true);
    // Neither.
    expect(readsSensitive(order, ['id'], any)).toBe(false);
    expect(readsSensitive({ type: 'string' }, ['length'], any)).toBe(false);
  });
});
