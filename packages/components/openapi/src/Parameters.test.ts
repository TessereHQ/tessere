import { describe, expect, it } from '@jest/globals';
import type { Parameter } from './Operations';
import { convert, cookiesOf, decode, rawValueOf } from './Parameters';

const none = () => undefined;

function parameter(options: Partial<Parameter> & Pick<Parameter, 'in'>): Parameter {
  const style = options.style ?? (options.in === 'query' || options.in === 'cookie' ? 'form' : 'simple');
  return { name: 'id', required: false, style, explode: style === 'form', schema: '/s', ...options };
}

const ARRAY = { type: 'array', items: { type: 'integer' } };
const OBJECT = { type: 'object', properties: { role: { type: 'string' }, size: { type: 'integer' } } };

describe('decoding a parameter', () => {
  it.each([
    // In a path, and in a header, as simple.
    [{ in: 'path' }, ARRAY, '3,4,5', [3, 4, 5]],
    [{ in: 'path' }, OBJECT, 'role,admin,size,2', { role: 'admin', size: 2 }],
    [{ in: 'path', explode: true }, OBJECT, 'role=admin,size=2', { role: 'admin', size: 2 }],
    [{ in: 'header' }, ARRAY, '1,2', [1, 2]],
    // As label and matrix.
    [{ in: 'path', style: 'label' }, { type: 'integer' }, '.5', 5],
    [{ in: 'path', style: 'label' }, ARRAY, '.3,4', [3, 4]],
    [{ in: 'path', style: 'label', explode: true }, ARRAY, '.3.4', [3, 4]],
    [{ in: 'path', style: 'label', explode: true }, OBJECT, '.role=a.size=2', { role: 'a', size: 2 }],
    [{ in: 'path', style: 'matrix' }, { type: 'integer' }, ';id=5', 5],
    [{ in: 'path', style: 'matrix' }, ARRAY, ';id=3,4', [3, 4]],
    [{ in: 'path', style: 'matrix', explode: true }, ARRAY, ';id=3;id=4', [3, 4]],
    [{ in: 'path', style: 'matrix', explode: true }, OBJECT, ';role=a;size=2', { role: 'a', size: 2 }],
    [{ in: 'path', style: 'matrix' }, OBJECT, ';id=role,a,size,2', { role: 'a', size: 2 }],
    // In a query, as form and as delimited lists.
    [{ in: 'query' }, ARRAY, '3', [3]],
    [{ in: 'query' }, ARRAY, ['3', '4'], [3, 4]],
    [{ in: 'query', explode: false }, ARRAY, '3,4', [3, 4]],
    [{ in: 'query', explode: false }, ARRAY, ['3,4', '5'], [3, 4, 5]],
    [{ in: 'query', explode: false }, OBJECT, 'role,a,size,2', { role: 'a', size: 2 }],
    [{ in: 'query', style: 'spaceDelimited', explode: false }, ARRAY, '3 4', [3, 4]],
    [{ in: 'query', style: 'pipeDelimited', explode: false }, ARRAY, '3|4', [3, 4]],
    [{ in: 'query' }, { type: 'integer' }, ['3', '4'], 3],
    [{ in: 'query', explode: false }, ARRAY, '', []],
  ])('%j of %j from %j', (options, schema, raw, value) => {
    expect(decode(parameter(options as Pick<Parameter, 'in'>), raw, schema, none)).toEqual({ ok: true, value });
  });

  it('reads a parameter given with content as JSON when its media type is JSON', () => {
    const json = parameter({ in: 'query', mediaType: 'application/json' });
    expect(decode(json, '{"a":1}', { type: 'object' }, none)).toEqual({ ok: true, value: { a: 1 } });
    expect(decode(json, ['[1]'], {}, none)).toEqual({ ok: true, value: [1] });
    expect(decode(json, '{', {}, none)).toEqual({ ok: false, text: 'must be JSON' });
    expect(decode(parameter({ in: 'query', mediaType: 'text/plain' }), 'hi', {}, none)).toEqual({
      ok: true,
      value: 'hi',
    });
  });
});

describe('the value a request gives for a parameter', () => {
  const request = {
    params: { p0: '7' },
    query: { 'filter[role]': 'a', 'filter[size]': ['2', '3'], role: 'b', size: '4', other: 'x' },
    headers: { 'x-list': ['1', '2'] },
    cookies: { session: 'abc' },
  };
  const object = { $ref: 'o' };
  const resolve = (ref: string) => (ref === 'o' ? OBJECT : undefined);

  it('is found where the parameter is, by the name the route gives a path parameter', () => {
    expect(rawValueOf(parameter({ in: 'path', name: 'order-id' }), {}, none, request, 'p0')).toBe('7');
    expect(rawValueOf(parameter({ in: 'header', name: 'X-List' }), {}, none, request)).toBe('1,2');
    expect(rawValueOf(parameter({ in: 'cookie', name: 'session' }), {}, none, request)).toBe('abc');
    expect(rawValueOf(parameter({ in: 'query', name: 'other' }), {}, none, request)).toBe('x');
    expect(rawValueOf(parameter({ in: 'query', name: 'none' }), {}, none, request)).toBeUndefined();
  });

  it('is an object written over several keys, for a deepObject and an exploded form', () => {
    const deep = parameter({ in: 'query', name: 'filter', style: 'deepObject', explode: true });
    expect(rawValueOf(deep, object, resolve, request)).toEqual({ role: 'a', size: '2' });
    const form = parameter({ in: 'query', name: 'filter' });
    expect(rawValueOf(form, object, resolve, request)).toEqual({ role: 'b', size: '4' });
    expect(rawValueOf(form, object, resolve, { ...request, query: {} })).toBeUndefined();
  });
});

describe('converting a value to the types of its schema', () => {
  it.each([
    [{ type: 'integer' }, '-3', -3],
    [{ type: 'integer' }, '3.5', '3.5'],
    [{ type: 'number' }, '3.5', 3.5],
    [{ type: 'number' }, ' ', ' '],
    [{ type: 'boolean' }, 'true', true],
    [{ type: 'boolean' }, 'no', 'no'],
    [{ type: ['integer', 'null'] }, '', null],
    [{ type: ['string', 'integer'] }, '3', '3'],
    [{}, '3', '3'],
    [{ type: 'array', prefixItems: [{ type: 'boolean' }], items: { type: 'integer' } }, ['true', '2'], [true, 2]],
    [{ type: 'object', additionalProperties: { type: 'integer' } }, { a: '1' }, { a: 1 }],
    [{ type: 'integer' }, 3, 3],
  ])('%j, %j', (schema, value, converted) => {
    expect(convert(schema, value, none, 0)).toEqual(converted);
  });

  it('follows $refs, and stops in a document whose schemas refer to each other in a circle', () => {
    expect(convert({ $ref: 'a' }, '2', () => ({ type: 'integer' }), 0)).toBe(2);
    const circle = { type: 'array', items: { $ref: 'c' } };
    let deep: unknown = '1';
    for (let i = 0; i < 40; i += 1) {
      deep = [deep];
    }
    expect(() => convert(circle, deep, () => circle, 0)).not.toThrow();
  });
});

describe('the cookies of a request', () => {
  it('are read from its Cookie headers, decoded where they can be', () => {
    expect(cookiesOf(['a=1; b=x%20y', 'c=%E0; d'])).toEqual({ a: '1', b: 'x y', c: '%E0' });
    expect(cookiesOf(undefined)).toEqual({});
  });
});
