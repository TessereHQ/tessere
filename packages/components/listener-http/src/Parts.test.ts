import { describe, expect, it } from '@jest/globals';
import type { Schema, SchemaFormats } from '@tessere/core';
import { checkPart, fromText, pointerOf } from './Parts';

const integer: Schema = { type: 'integer' };
const integers: Schema = { type: 'array', items: integer };

describe('a value that arrived as text (fromText)', () => {
  it.each<[string, Schema, unknown, unknown]>([
    ['an integer', integer, '2', 2],
    ['a negative number', { type: 'number' }, '-1.5', -1.5],
    ['a number with an exponent', { type: 'number' }, '2e3', 2000],
    ['true', { type: 'boolean' }, 'true', true],
    ['false', { type: 'boolean' }, 'false', false],
    // Only what JSON writes so is converted (FW-003).
    ['a number with a space', integer, ' 2', ' 2'],
    ['a hexadecimal number', integer, '0x1F', '0x1F'],
    ['a number with a leading zero', integer, '02', '02'],
    ['a word for a boolean', { type: 'boolean' }, 'yes', 'yes'],
    ['a word for a number', { type: 'number' }, 'two', 'two'],
    // Text stays text where the schema asks for it, or for anything.
    ['digits for a string', { type: 'string' }, '2', '2'],
    ['digits for any value', { type: 'any' }, '2', '2'],
    // A list takes one value as a list of one, and converts its items.
    ['one value for a list', integers, '2', [2]],
    ['several values for a list', integers, ['1', '2'], [1, 2]],
    ['one value for a list of anything', { type: 'array' }, 'a', ['a']],
    ['a list for a value that is not one', integer, ['1', '2'], ['1', '2']],
    // A map converts its values.
    ['the values of a map', { type: 'map', values: integer }, { a: '1', b: 'x' }, { a: 1, b: 'x' }],
    ['a map of anything', { type: 'map' }, { a: '1' }, { a: '1' }],
    // What isn't text is left alone.
    ['a number', integer, 2, 2],
    ['null', integer, null, null],
  ])('reads %s as its schema says', (_what, schema, value, expected) => {
    expect(fromText(schema, value)).toEqual(expected);
  });
});

describe('a path as a JSON Pointer (pointerOf)', () => {
  it.each<[string | undefined, string, string]>([
    [undefined, '', ''],
    [undefined, 'until', '/until'],
    [undefined, 'items[0].quantity', '/items/0/quantity'],
    [undefined, 'address["post-code"].digits', '/address/post-code/digits'],
    ['x-request-id', '', '/x-request-id'],
    ['tag', '[1]', '/tag/1'],
    // A key with a slash or a tilde is escaped, as RFC 6901 says.
    [undefined, '["a/b"]["c~d"]', '/a~1b/c~0d'],
    ['a/b', '', '/a~1b'],
  ])('writes %j with the path %j as %j', (name, path, pointer) => {
    expect(pointerOf(name, path)).toBe(pointer);
  });
});

describe('a body', () => {
  const booking: Schema = {
    type: 'object',
    properties: [
      { name: 'from', schema: { type: 'string', format: 'date' }, required: true },
      { name: 'nights', schema: integer, default: 1 },
      {
        name: 'guests',
        schema: {
          type: 'array',
          items: { type: 'object', properties: [{ name: 'name', schema: { type: 'string' }, required: true }] },
        },
      },
    ],
  };

  it('passes as the schema leaves it, with its defaults', () => {
    expect(checkPart('body', booking, { from: '2026-12-01' })).toEqual({
      ok: true,
      value: { from: '2026-12-01', nights: 1 },
    });
  });

  it('reports every problem, one entry for each value, without a name', () => {
    const body = { from: 'tomorrow', nights: '2', guests: [{ name: 'Ada' }, {}], note: 'window seat' };
    expect(checkPart('body', booking, body)).toEqual({
      ok: false,
      errors: [
        {
          in: 'body',
          path: 'from',
          pointer: '/from',
          problems: [{ code: 'format', message: 'from must be a date' }],
        },
        // A body is never converted: JSON has types of its own.
        {
          in: 'body',
          path: 'nights',
          pointer: '/nights',
          problems: [{ code: 'type', message: 'nights must be an integer' }],
        },
        {
          in: 'body',
          path: 'guests[1].name',
          pointer: '/guests/1/name',
          problems: [{ code: 'required', message: 'guests[1].name is required' }],
        },
        {
          in: 'body',
          path: 'note',
          pointer: '/note',
          problems: [{ code: 'unknown', message: 'note is not a property. Available: from, nights, guests' }],
        },
      ],
    });
  });

  it('refuses a request without one, unless the schema takes null', () => {
    expect(checkPart('body', booking, null)).toEqual({
      ok: false,
      errors: [
        { in: 'body', path: '', pointer: '', problems: [{ code: 'type', message: 'The body must be an object' }] },
      ],
    });
    expect(checkPart('body', { ...booking, nullable: true }, null)).toEqual({ ok: true, value: null });
  });

  it('can be a text', () => {
    expect(checkPart('body', { type: 'string', minLength: 1 }, 'hello')).toEqual({ ok: true, value: 'hello' });
  });
});

describe('query parameters', () => {
  const paging: Schema = {
    type: 'object',
    properties: [
      { name: 'page', schema: integer, default: 1 },
      { name: 'size', schema: { type: 'integer', maximum: 100 }, required: true },
      { name: 'tag', schema: integers },
      { name: 'draft', schema: { type: 'boolean' } },
    ],
  };

  it('pass with their texts converted, and the defaults of those left out', () => {
    expect(checkPart('query', paging, { size: '20', tag: ['1', '2'], draft: 'true' })).toEqual({
      ok: true,
      value: { page: 1, size: 20, tag: [1, 2], draft: true },
    });
    expect(checkPart('query', paging, { page: '3', size: '20', tag: '7' })).toEqual({
      ok: true,
      value: { page: 3, size: 20, tag: [7] },
    });
  });

  it('report each parameter that is wrong, by its name', () => {
    expect(checkPart('query', paging, { page: 'two', tag: ['1', 'x'], draft: 'yes', sort: 'name' })).toEqual({
      ok: false,
      errors: [
        {
          in: 'query',
          name: 'page',
          path: '',
          pointer: '/page',
          problems: [{ code: 'type', message: 'page must be an integer' }],
        },
        {
          in: 'query',
          name: 'size',
          path: '',
          pointer: '/size',
          problems: [{ code: 'required', message: 'size is required' }],
        },
        // A value inside a parameter is named with the parameter first.
        {
          in: 'query',
          name: 'tag',
          path: '[1]',
          pointer: '/tag/1',
          problems: [{ code: 'type', message: 'tag[1] must be an integer' }],
        },
        {
          in: 'query',
          name: 'draft',
          path: '',
          pointer: '/draft',
          problems: [{ code: 'type', message: 'draft must be true or false' }],
        },
        {
          in: 'query',
          name: 'sort',
          path: '',
          pointer: '/sort',
          problems: [{ code: 'unknown', message: 'sort is not a parameter. Available: page, size, tag, draft' }],
        },
      ],
    });
  });

  it('refuse a parameter given more than once, unless it is declared as a list', () => {
    expect(checkPart('query', paging, { size: ['20', '30'] })).toEqual({
      ok: false,
      errors: [
        {
          in: 'query',
          name: 'size',
          path: '',
          pointer: '/size',
          problems: [{ code: 'type', message: 'size must be an integer' }],
        },
      ],
    });
  });

  it('take parameters the schema does not declare when it is open, as they came', () => {
    const open: Schema = { ...paging, additionalProperties: true };
    expect(checkPart('query', open, { size: '20', sort: 'name' })).toEqual({
      ok: true,
      value: { page: 1, size: 20, sort: 'name' },
    });
  });

  it('name none as available when the schema declares none', () => {
    expect(checkPart('query', { type: 'object' }, { sort: 'name' })).toEqual({
      ok: false,
      errors: [
        {
          in: 'query',
          name: 'sort',
          path: '',
          pointer: '/sort',
          problems: [{ code: 'unknown', message: 'sort is not a parameter. Available: none' }],
        },
      ],
    });
  });

  it('are checked as a whole by a schema that is not an object, such as a map', () => {
    const numbers: Schema = { type: 'map', values: integer };
    expect(checkPart('query', numbers, { a: '1', b: '2' })).toEqual({ ok: true, value: { a: 1, b: 2 } });
    expect(checkPart('query', numbers, { a: '1', b: 'x' })).toEqual({
      ok: false,
      errors: [
        { in: 'query', path: 'b', pointer: '/b', problems: [{ code: 'type', message: 'b must be an integer' }] },
      ],
    });
    expect(checkPart('query', { type: 'string' }, {})).toEqual({
      ok: false,
      errors: [
        { in: 'query', path: '', pointer: '', problems: [{ code: 'type', message: 'The query must be a string' }] },
      ],
    });
  });
});

describe('headers', () => {
  const headers: Schema = {
    type: 'object',
    properties: [
      { name: 'x-request-id', schema: { type: 'string', format: 'uuid' }, required: true },
      { name: 'x-retries', schema: integer, default: 0 },
    ],
  };
  const id = '3f2c1a9e-8b7d-4c6a-9e5f-1a2b3c4d5e6f';

  it('pass with those the schema does not declare, which every client sends', () => {
    expect(checkPart('header', headers, { host: 'localhost', 'x-request-id': id, 'x-retries': '2' })).toEqual({
      ok: true,
      value: { host: 'localhost', 'x-request-id': id, 'x-retries': 2 },
    });
  });

  it('report a header by its name, as the client wrote it', () => {
    expect(checkPart('header', headers, { host: 'localhost', 'x-request-id': 'abc' })).toEqual({
      ok: false,
      errors: [
        {
          in: 'header',
          name: 'x-request-id',
          path: '',
          pointer: '/x-request-id',
          problems: [{ code: 'format', message: 'x-request-id must be a UUID' }],
        },
      ],
    });
    expect(checkPart('header', headers, { host: 'localhost' })).toMatchObject({
      errors: [{ name: 'x-request-id', problems: [{ code: 'required', message: 'x-request-id is required' }] }],
    });
  });

  it('refuse a header given more than once, which is a list', () => {
    expect(checkPart('header', headers, { 'x-request-id': [id, id] })).toMatchObject({
      errors: [{ name: 'x-request-id', problems: [{ code: 'type', message: 'x-request-id must be a string' }] }],
    });
  });
});

describe('path parameters', () => {
  const path: Schema = {
    type: 'object',
    properties: [{ name: 'year', schema: { type: 'integer', minimum: 2000 }, required: true }],
  };

  it('pass with their texts converted', () => {
    expect(checkPart('path', path, { year: '2026' })).toEqual({ ok: true, value: { year: 2026 } });
  });

  it('report one that is wrong, and one the schema does not declare', () => {
    expect(checkPart('path', path, { year: '1999', month: '12' })).toEqual({
      ok: false,
      errors: [
        {
          in: 'path',
          name: 'year',
          path: '',
          pointer: '/year',
          problems: [{ code: 'minimum', message: 'year must be at least 2000' }],
        },
        {
          in: 'path',
          name: 'month',
          path: '',
          pointer: '/month',
          problems: [{ code: 'unknown', message: 'month is not a parameter. Available: year' }],
        },
      ],
    });
  });
});

describe('the formats of a distribution', () => {
  const formats: SchemaFormats = {
    'order-number': { type: 'string', test: (value) => typeof value === 'string' && /^ORD-\d+$/.test(value) },
  };
  const schema: Schema = {
    type: 'object',
    properties: [{ name: 'order', schema: { type: 'string', format: 'order-number' }, required: true }],
  };

  it('are checked in a body and in a parameter', () => {
    expect(checkPart('body', schema, { order: 'ORD-1' }, formats)).toEqual({ ok: true, value: { order: 'ORD-1' } });
    expect(checkPart('body', schema, { order: '1' }, formats)).toMatchObject({
      errors: [{ in: 'body', path: 'order', problems: [{ code: 'format' }] }],
    });
    expect(checkPart('query', schema, { order: '1' }, formats)).toMatchObject({
      errors: [{ in: 'query', name: 'order', problems: [{ code: 'format' }] }],
    });
  });
});
