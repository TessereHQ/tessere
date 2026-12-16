import { describe, expect, it } from '@jest/globals';
import type { Parameter } from './Operations';
import { cookiesOf, decode } from './Parameters';
import { cookieHeader, encode, encodeForm, expandPath, pathNames, queryPairs } from './Serialize';

const none = () => undefined;

function parameter(options: Partial<Parameter> & Pick<Parameter, 'in'>): Parameter {
  const style = options.style ?? (options.in === 'query' || options.in === 'cookie' ? 'form' : 'simple');
  return { name: 'id', required: false, style, explode: style === 'form', schema: '/s', ...options };
}

const INTEGER = { type: 'integer' };
const TEXT = { type: 'string' };
const ARRAY = { type: 'array', items: { type: 'integer' } };
const OBJECT = { type: 'object', properties: { role: { type: 'string' }, size: { type: 'integer' } } };

describe('writing a parameter', () => {
  it.each([
    // In a path, and in a header, as simple.
    [{ in: 'path' }, INTEGER, 5, '5'],
    [{ in: 'path' }, ARRAY, [3, 4, 5], '3,4,5'],
    [{ in: 'path' }, OBJECT, { role: 'admin', size: 2 }, 'role,admin,size,2'],
    [{ in: 'path', explode: true }, OBJECT, { role: 'admin', size: 2 }, 'role=admin,size=2'],
    [{ in: 'header' }, ARRAY, [1, 2], '1,2'],
    [{ in: 'header' }, { type: 'boolean' }, true, 'true'],
    // As label and matrix.
    [{ in: 'path', style: 'label' }, INTEGER, 5, '.5'],
    [{ in: 'path', style: 'label' }, ARRAY, [3, 4], '.3,4'],
    [{ in: 'path', style: 'label', explode: true }, ARRAY, [3, 4], '.3.4'],
    [{ in: 'path', style: 'label' }, OBJECT, { role: 'a', size: 2 }, '.role,a,size,2'],
    [{ in: 'path', style: 'label', explode: true }, OBJECT, { role: 'a', size: 2 }, '.role=a.size=2'],
    [{ in: 'path', style: 'matrix' }, INTEGER, 5, ';id=5'],
    [{ in: 'path', style: 'matrix' }, ARRAY, [3, 4], ';id=3,4'],
    [{ in: 'path', style: 'matrix', explode: true }, ARRAY, [3, 4], ';id=3;id=4'],
    [{ in: 'path', style: 'matrix' }, OBJECT, { role: 'a', size: 2 }, ';id=role,a,size,2'],
    [{ in: 'path', style: 'matrix', explode: true }, OBJECT, { role: 'a', size: 2 }, ';role=a;size=2'],
    // In a query, as form and as delimited lists.
    [{ in: 'query' }, INTEGER, 3, '3'],
    [{ in: 'query' }, ARRAY, [3, 4], ['3', '4']],
    [{ in: 'query', explode: false }, ARRAY, [3, 4], '3,4'],
    [{ in: 'query', explode: false }, ARRAY, [], ''],
    [{ in: 'query', explode: false }, OBJECT, { role: 'a', size: 2 }, 'role,a,size,2'],
    [{ in: 'query' }, OBJECT, { role: 'a', size: 2 }, { role: 'a', size: '2' }],
    [{ in: 'query', style: 'deepObject', explode: true }, OBJECT, { role: 'a', size: 2 }, { role: 'a', size: '2' }],
    [{ in: 'query', style: 'spaceDelimited', explode: false }, ARRAY, [3, 4], '3 4'],
    [{ in: 'query', style: 'pipeDelimited', explode: false }, ARRAY, [3, 4], '3|4'],
    // In a cookie, whose lists are always one text.
    [{ in: 'cookie' }, ARRAY, [3, 4], '3,4'],
    [{ in: 'cookie' }, OBJECT, { role: 'a', size: 2 }, 'role=a,size=2'],
  ])('%j of %j writes %j as %j, which is read back as it was', (options, schema, value, raw) => {
    const described = parameter(options as Pick<Parameter, 'in'>);
    expect(encode(described, value, schema, none)).toEqual({ ok: true, raw });
    expect(decode(described, raw, schema, none)).toEqual({ ok: true, value });
  });

  it('writes nothing for a value that is left out, and for a list or an object with nothing under its keys', () => {
    expect(encode(parameter({ in: 'query' }), undefined, INTEGER, none)).toEqual({ ok: true });
    expect(encode(parameter({ in: 'query' }), [], ARRAY, none)).toEqual({ ok: true });
    expect(encode(parameter({ in: 'query' }), {}, OBJECT, none)).toEqual({ ok: true });
    expect(encode(parameter({ in: 'query' }), { role: undefined }, OBJECT, none)).toEqual({ ok: true });
    expect(encode(parameter({ in: 'query', style: 'deepObject' }), {}, OBJECT, none)).toEqual({ ok: true });
  });

  it('writes null as the empty text, which is null again where the schema allows it', () => {
    const nullable = { type: ['integer', 'null'] };
    const query = parameter({ in: 'query' });
    expect(encode(query, null, nullable, none)).toEqual({ ok: true, raw: '' });
    expect(decode(query, '', nullable, none)).toEqual({ ok: true, value: null });
  });

  it.each([
    [{ in: 'query' }, { type: ['string', 'null'] }, null, ''],
    [{ in: 'header' }, { anyOf: [TEXT, { type: 'null' }] }, null, ''],
    [{ in: 'query' }, { enum: ['a', null] }, null, ''],
    [{ in: 'query' }, { const: null }, null, ''],
    [{ in: 'query' }, {}, null, ''],
    [{ in: 'query', explode: false }, { type: 'array', items: { type: ['string', 'null'] } }, ['a', null], 'a,'],
    [{ in: 'query', explode: false }, { type: 'array' }, [null], ''],
    [{ in: 'header' }, { type: 'object', additionalProperties: { type: ['string', 'null'] } }, { a: null }, 'a,'],
    [{ in: 'query', style: 'deepObject' }, { type: 'object' }, { a: null }, { a: '' }],
  ])('writes for %j of %j, which allows null, the value %j as %j', (options, schema, value, raw) => {
    expect(encode(parameter(options as Pick<Parameter, 'in'>), value, schema, none)).toEqual({ ok: true, raw });
  });

  it.each([
    [{ in: 'query' }, TEXT, null, 'must be a string'],
    [{ in: 'header' }, TEXT, null, 'must be a string'],
    [{ in: 'path' }, TEXT, null, 'must be a string'],
    [{ in: 'query' }, { type: ['string', 'integer'] }, null, 'must be a string or an integer'],
    [{ in: 'query' }, { $ref: '#/text' }, null, 'must be a string'],
    [{ in: 'query' }, { anyOf: [TEXT, INTEGER] }, null, 'must not be null'],
    [{ in: 'query' }, { oneOf: [TEXT, { enum: ['a'] }] }, null, 'must not be null'],
    [{ in: 'query' }, { allOf: [{}, TEXT] }, null, 'must not be null'],
    [{ in: 'query' }, { enum: ['a', 'b'] }, null, 'must not be null'],
    [{ in: 'query' }, { const: 'a' }, null, 'must not be null'],
    [{ in: 'query' }, { type: ['string', 'null'], enum: ['a'] }, null, 'must not be null'],
    [{ in: 'query' }, { type: ['string', 'null'], anyOf: [TEXT] }, null, 'must not be null'],
    [{ in: 'query' }, { type: 'array', items: TEXT }, ['a', null], 'has a null item, which must be a string'],
    [
      { in: 'query', explode: false },
      { type: 'array', prefixItems: [{ type: 'null' }, TEXT] },
      [null, null],
      'has a null item, which must be a string',
    ],
    [{ in: 'query' }, OBJECT, { role: null }, "has null for 'role', which must be a string"],
    [
      { in: 'header' },
      { type: 'object', additionalProperties: { enum: ['a'] } },
      { a: null },
      "has null for 'a', which must not be null",
    ],
  ])("refuses for %j of %j the value %j, which it doesn't allow: %s", (options, schema, value, text) => {
    const resolve = (ref: string) => (ref === '#/text' ? TEXT : undefined);
    expect(encode(parameter(options as Pick<Parameter, 'in'>), value, schema, resolve)).toEqual({
      ok: false,
      code: 'type',
      text,
    });
  });

  it('writes a value of any shape for a schema that gives no type', () => {
    const query = parameter({ in: 'query', explode: false });
    expect(encode(query, [1, 'a'], {}, none)).toEqual({ ok: true, raw: '1,a' });
    expect(encode(query, { a: 1 }, {}, none)).toEqual({ ok: true, raw: 'a,1' });
    expect(encode(query, 10n, {}, none)).toEqual({ ok: true, raw: '10' });
  });

  it('writes a parameter given with content as JSON when its media type is JSON, and as text otherwise', () => {
    const json = parameter({ in: 'query', mediaType: 'application/json' });
    expect(encode(json, { a: [1] }, { type: 'object' }, none)).toEqual({ ok: true, raw: '{"a":[1]}' });
    const text = parameter({ in: 'header', mediaType: 'text/plain' });
    expect(encode(text, 'hi', {}, none)).toEqual({ ok: true, raw: 'hi' });
    expect(encode(text, 1, {}, none)).toEqual({ ok: false, code: 'type', text: 'must be a string' });
  });

  it.each([
    [{ in: 'query' }, ARRAY, 3, 'must be a list'],
    [{ in: 'query' }, ARRAY, { a: 1 }, 'must be a list'],
    [{ in: 'query' }, OBJECT, [1], 'must be an object'],
    [{ in: 'query' }, OBJECT, 'a', 'must be an object'],
    [{ in: 'query' }, INTEGER, [1], 'must be an integer'],
    [{ in: 'query' }, { type: ['string', 'null'] }, { a: 1 }, 'must be a string or null'],
    [{ in: 'query' }, ARRAY, [[1]], 'must be a list of single values'],
    [{ in: 'query' }, OBJECT, { role: { a: 1 } }, 'must be an object of single values'],
  ])('refuses for %j of %j the value %j, whose shape is another: %s', (options, schema, value, text) => {
    expect(encode(parameter(options as Pick<Parameter, 'in'>), value, schema, none)).toEqual({
      ok: false,
      code: 'type',
      text,
    });
  });

  it("refuses a value that isn't data, for a schema that gives no type", () => {
    expect(encode(parameter({ in: 'query' }), () => 1, {}, none)).toEqual({
      ok: false,
      code: 'type',
      text: 'must be a single value, a list or an object',
    });
  });

  it.each([
    [{ in: 'path' }, ARRAY, ['a,b'], ','],
    [{ in: 'path', style: 'label', explode: true }, ARRAY, ['a.b'], '.'],
    [{ in: 'path', style: 'matrix', explode: true }, ARRAY, ['a;b'], ';'],
    [{ in: 'path', style: 'matrix', explode: true }, OBJECT, { role: 'a=b' }, '='],
    [{ in: 'query', style: 'spaceDelimited', explode: false }, ARRAY, ['a b'], ' '],
    [{ in: 'query', style: 'pipeDelimited', explode: false }, ARRAY, ['a|b'], '|'],
    [{ in: 'header', explode: true }, OBJECT, { role: 'a=b' }, '='],
    [{ in: 'header' }, OBJECT, { 'ro,le': 'a' }, ','],
  ])("refuses for %j of %j the value %j, which its style can't separate at '%s'", (options, schema, value, mark) => {
    expect(encode(parameter(options as Pick<Parameter, 'in'>), value, schema, none)).toEqual({
      ok: false,
      code: 'style',
      text: `has a value with '${mark}' in it, which its style separates values with`,
    });
  });

  it("refuses a property that an object written as its own keys doesn't declare", () => {
    expect(encode(parameter({ in: 'query' }), { role: 'a', other: 1 }, OBJECT, none)).toEqual({
      ok: false,
      code: 'style',
      text: "has the property 'other', which its schema doesn't declare and its style can't carry",
    });
    // With the parameter's name before each key, any property can be carried.
    expect(encode(parameter({ in: 'query', style: 'deepObject' }), { other: 1 }, OBJECT, none)).toEqual({
      ok: true,
      raw: { other: '1' },
    });
  });

  it('refuses a path parameter that would change the path, and a header with a line break', () => {
    const path = parameter({ in: 'path' });
    expect(encode(path, '', TEXT, none)).toEqual({ ok: false, code: 'style', text: 'must not be empty' });
    expect(encode(path, [], ARRAY, none)).toEqual({ ok: false, code: 'style', text: 'must not be empty' });
    for (const step of ['.', '..']) {
      expect(encode(path, step, TEXT, none)).toEqual({ ok: false, code: 'style', text: "must not be '.' or '..'" });
    }
    expect(encode(path, '...', TEXT, none)).toEqual({ ok: true, raw: '...' });
    expect(encode(parameter({ in: 'header' }), 'a\r\nb: c', TEXT, none)).toEqual({
      ok: false,
      code: 'style',
      text: 'must not have a line break in it',
    });
    // Elsewhere, an empty text is a value.
    expect(encode(parameter({ in: 'query' }), '', TEXT, none)).toEqual({ ok: true, raw: '' });
  });
});

describe('the keys and texts of a query parameter', () => {
  it('are its name and text, its name for each item, or a key for each property', () => {
    expect(queryPairs(parameter({ in: 'query' }), '3')).toEqual([['id', '3']]);
    expect(queryPairs(parameter({ in: 'query' }), ['3', '4'])).toEqual([
      ['id', '3'],
      ['id', '4'],
    ]);
    expect(queryPairs(parameter({ in: 'query' }), { role: 'a', size: '2' })).toEqual([
      ['role', 'a'],
      ['size', '2'],
    ]);
    expect(queryPairs(parameter({ in: 'query', style: 'deepObject' }), { role: 'a' })).toEqual([['id[role]', 'a']]);
  });
});

describe('a path with its parameters', () => {
  it('has each name replaced by its text, percent-encoded as a whole', () => {
    expect(expandPath('/orders/{id}/items/{item-id}', { id: '7', 'item-id': 'a/b c' })).toBe(
      '/orders/7/items/a%2Fb%20c',
    );
    expect(expandPath('/files/{name}.{ext}', { name: '../x', ext: 'y?z#' })).toBe('/files/..%2Fx.y%3Fz%23');
    expect(expandPath('/orders/{id}', { id: '%2e%2e' })).toBe('/orders/%252e%252e');
  });

  it('keeps a name without a text as it is written', () => {
    expect(expandPath('/orders/{id}', {})).toBe('/orders/{id}');
    expect(expandPath('/orders/{toString}', {})).toBe('/orders/{toString}');
  });

  it('names its parameters in the order it writes them', () => {
    expect(pathNames('/orders/{id}/items/{item-id}')).toEqual(['id', 'item-id']);
    expect(pathNames('/orders')).toEqual([]);
  });
});

describe('writing a form', () => {
  const FORM = {
    type: 'object',
    properties: {
      name: TEXT,
      tags: { type: 'array', items: TEXT },
      address: { type: 'object', properties: { city: TEXT } },
      note: { type: ['string', 'null'] },
    },
    additionalProperties: { $ref: '#/integer' },
  };
  const resolve = (ref: string) => (ref === '#/integer' ? INTEGER : undefined);

  // The pairs a server reads back from a form's text.
  const pairsOf = (value: unknown, encoding?: Parameters<typeof encodeForm>[2]): [string, string][] => {
    const form = encodeForm(value, FORM, encoding, resolve);
    if (!form.ok) {
      throw new Error(JSON.stringify(form.found));
    }
    return [...new URLSearchParams(form.text)];
  };

  it('writes each property as a query parameter, by default as an exploded form', () => {
    expect(
      pairsOf({ name: 'Ada & co', tags: ['a', 'b c'], address: { city: 'Leiden' }, note: null, count: 2 }),
    ).toEqual([
      ['name', 'Ada & co'],
      ['tags', 'a'],
      ['tags', 'b c'],
      ['city', 'Leiden'],
      ['note', ''],
      ['count', '2'],
    ]);
    expect(encodeForm({ name: 'a+b=c', tags: [] }, FORM, undefined, resolve)).toEqual({
      ok: true,
      text: 'name=a%2Bb%3Dc',
    });
  });

  it('writes a property as its own encoding says: its style and explode, or as JSON for a JSON contentType', () => {
    expect(
      pairsOf(
        { tags: ['a', 'b'], address: { city: 'Leiden' }, name: 'x' },
        {
          tags: { style: 'spaceDelimited', explode: false },
          address: { style: 'deepObject' },
          name: { contentType: 'text/plain' },
        },
      ),
    ).toEqual([
      ['tags', 'a b'],
      ['address[city]', 'Leiden'],
      ['name', 'x'],
    ]);
    expect(pairsOf({ address: { city: 'Leiden' } }, { address: { contentType: 'application/json' } })).toEqual([
      ['address', '{"city":"Leiden"}'],
    ]);
    // A style given beside it decides.
    expect(pairsOf({ tags: ['a', 'b'] }, { tags: { contentType: 'application/json', explode: false } })).toEqual([
      ['tags', 'a,b'],
    ]);
  });

  it("refuses a list or an object inside a property, and what a property's style can't carry", () => {
    expect(
      encodeForm(
        { tags: [['a']], address: { city: { name: 'Leiden' } }, name: 'x', extra: { size: 1 } },
        FORM,
        { name: { style: 'form' }, extra: { style: 'form', explode: true } },
        resolve,
      ),
    ).toEqual({
      ok: false,
      found: [
        {
          keys: ['tags'],
          code: 'style',
          text: 'has a list or an object inside it, which a form only carries as JSON, where its encoding gives it the contentType application/json',
        },
        {
          keys: ['address'],
          code: 'style',
          text: 'has a list or an object inside it, which a form only carries as JSON, where its encoding gives it the contentType application/json',
        },
        {
          keys: ['extra'],
          code: 'type',
          text: 'must be an integer',
        },
      ],
    });
    expect(encodeForm({ tags: ['a,b'] }, FORM, { tags: { explode: false } }, resolve)).toEqual({
      ok: false,
      found: [
        { keys: ['tags'], code: 'style', text: "has a value with ',' in it, which its style separates values with" },
      ],
    });
  });

  it('takes the properties that its allOf, anyOf and oneOf declare, also those of a property', () => {
    const schemas: Record<string, unknown> = {
      '#/base': { type: 'object', properties: { name: TEXT } },
      '#/city': { type: 'object', properties: { city: TEXT } },
    };
    const composed = {
      allOf: [
        { $ref: '#/base' },
        {
          properties: {
            address: { allOf: [{ $ref: '#/city' }, { properties: { zip: TEXT } }] },
            filter: { oneOf: [{ properties: { min: INTEGER } }, { properties: { max: INTEGER } }] },
          },
        },
      ],
      anyOf: [{ additionalProperties: INTEGER }],
    };
    const form = encodeForm(
      { name: 'Ada', address: { city: 'Leiden', zip: '2311' }, filter: { max: 3 }, count: 2 },
      composed,
      undefined,
      (ref) => schemas[ref],
    );
    expect(form.ok && [...new URLSearchParams(form.text)]).toEqual([
      ['name', 'Ada'],
      ['city', 'Leiden'],
      ['zip', '2311'],
      ['max', '3'],
      ['count', '2'],
    ]);
  });

  it('refuses a key that two properties write, which a server would read as one', () => {
    expect(encodeForm({ city: 'Delft', address: { city: 'Leiden' } }, FORM, undefined, resolve)).toEqual({
      ok: false,
      found: [
        {
          keys: ['address'],
          code: 'style',
          text: "writes the key 'city', which 'city' writes too, so a server would read them as one",
        },
      ],
    });
    // A list writes its own key once for each item.
    expect(pairsOf({ tags: ['a', 'b'] })).toEqual([
      ['tags', 'a'],
      ['tags', 'b'],
    ]);
  });

  it('refuses null for a list or an object, which no style writes, even where the schema allows it', () => {
    const nullable = {
      type: 'object',
      properties: {
        tags: { type: ['array', 'null'], items: TEXT },
        address: { type: ['object', 'null'], properties: { city: TEXT } },
      },
    };
    expect(encodeForm({ tags: null, address: null }, nullable, undefined, none)).toEqual({
      ok: false,
      found: [
        { keys: ['tags'], code: 'style', text: "is null, which can't be written for a list: leave it out instead" },
        {
          keys: ['address'],
          code: 'style',
          text: "is null, which can't be written for an object: leave it out instead",
        },
      ],
    });
  });

  it('refuses a body that is not an object', () => {
    expect(encodeForm(['a'], FORM, undefined, resolve)).toEqual({
      ok: false,
      found: [
        { keys: [], code: 'type', text: 'must be an object, for the media type application/x-www-form-urlencoded' },
      ],
    });
  });
});

describe('a Cookie header', () => {
  it('holds each cookie, percent-encoded, as a server reads them back', () => {
    const header = cookieHeader([
      ['session', 'a b;c'],
      ['theme', 'dark'],
    ]);
    expect(header).toBe('session=a%20b%3Bc; theme=dark');
    expect(cookiesOf(header)).toEqual({ session: 'a b;c', theme: 'dark' });
    expect(cookieHeader([])).toBe('');
  });
});
