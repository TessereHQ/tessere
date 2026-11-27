import { describe, expect, it } from '@jest/globals';
import { Compiler } from './Compiler';
import { errorsOf } from './Explain';

// The errors a value gets against a schema of a document's components, as
// the body of a request.
function errorsFor(schemas: Record<string, unknown>, name: string, value: unknown) {
  const compiler = new Compiler({
    version: '3.1',
    data: { openapi: '3.1.0', info: { title: 'T', version: '1' }, paths: {}, components: { schemas } },
  });
  const schema = compiler.schemaAt('request', `/components/schemas/${name}`);
  return errorsOf(compiler.explainer.explain(schema, value), { in: 'body', what: 'The body' });
}

// The errors as `path code message` lines, which are easier to read.
function linesFor(schema: unknown, value: unknown, others: Record<string, unknown> = {}): string[] {
  return errorsFor({ ...others, Value: schema }, 'Value', value).flatMap(({ path, problems }) =>
    problems.map(({ code, message }) => `${path || '-'} ${code}: ${message}`),
  );
}

describe('the problems of a value', () => {
  it.each([
    [{ type: 'string' }, 4, '- type: The body must be a string'],
    [{ type: ['string', 'null'] }, 4, '- type: The body must be a string or null'],
    [{ type: 'string', enum: ['a', 'b'] }, 4, '- type: The body must be a string'],
    [{ enum: ['a', 'b'] }, 'c', '- enum: The body must be one of a, b'],
    [{ const: 3 }, 4, '- const: The body must be 3'],
    [{ type: 'string', format: 'email' }, 'x', '- format: The body must be an email address'],
    [{ type: 'string', format: 'json-pointer' }, 'a', "- format: The body must be in the format 'json-pointer'"],
    [{ type: 'string', pattern: '^a' }, 'b', '- pattern: The body must match the pattern ^a'],
    [{ type: 'string', maxLength: 1 }, 'ab', '- maxLength: The body must be at most 1 character long'],
    [{ type: 'number', maximum: 1 }, 2, '- maximum: The body must be at most 1'],
    [{ type: 'number', exclusiveMinimum: 1 }, 1, '- exclusiveMinimum: The body must be greater than 1'],
    [{ type: 'number', exclusiveMaximum: 1 }, 1, '- exclusiveMaximum: The body must be less than 1'],
    [{ type: 'number', multipleOf: 5 }, 7, '- multipleOf: The body must be a multiple of 5'],
    [{ type: 'array', maxItems: 1 }, [1, 2], '- maxItems: The body must have at most 1 item'],
    [{ type: 'array', uniqueItems: true }, [1, 1], '- uniqueItems: The body must not have two equal items'],
    [{ type: 'object', minProperties: 2 }, { a: 1 }, '- minProperties: The body must have at least 2 properties'],
    [{ type: 'object', maxProperties: 1 }, { a: 1, b: 2 }, '- maxProperties: The body must have at most 1 property'],
    [
      { type: 'array', contains: { const: 1 } },
      [2],
      '- contains: The body must have at least 1 item of the form the document asks for',
    ],
    [
      { type: 'array', contains: { const: 1 }, maxContains: 1 },
      [1, 1],
      '- contains: The body must have at most 1 item of the form the document asks for',
    ],
    [{ type: 'integer', format: 'int32' }, 2 ** 31, "- format: The body must be in the format 'int32'"],
    [false, 1, '- not: The body is not allowed'],
    [{ not: { type: 'string' } }, 'a', "- not: The body has a form the document doesn't allow"],
  ])('%j for %j', (schema, value, line) => {
    expect(linesFor(schema, value)).toEqual([line]);
  });

  it('are all told, one entry for each value, each with its problems', () => {
    const schema = { type: 'string', minLength: 5, pattern: '^[a-z]+$' };
    expect(errorsFor({ Value: schema }, 'Value', 'AB')).toEqual([
      {
        in: 'body',
        path: '',
        pointer: '',
        problems: [
          { code: 'minLength', message: 'The body must be at least 5 characters long', limit: 5 },
          { code: 'pattern', message: 'The body must match the pattern ^[a-z]+$', pattern: '^[a-z]+$' },
        ],
      },
    ]);
  });

  it('are told at their own places, missing and unknown properties included, in the order of the schema', () => {
    const schema = {
      type: 'object',
      required: ['b', 'a', 'extra'],
      additionalProperties: false,
      dependentRequired: { a: ['c'] },
      properties: { a: { type: 'integer' }, b: { type: 'string' }, c: { type: 'string' }, 'x-y': { type: 'string' } },
    };
    expect(linesFor(schema, { a: 'one', d: 1, 'x-y': 2 })).toEqual([
      'c dependentRequired: c is required when a is given',
      'a type: a must be an integer',
      'b required: b is required',
      '["x-y"] type: ["x-y"] must be a string',
      'extra required: extra is required',
      'd unknown: d is not a property. Available: a, b, c, x-y',
    ]);
  });

  it('go into lists, their prefixes, and the schemas of properties and names', () => {
    expect(
      linesFor(
        {
          type: 'object',
          properties: { list: { type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'integer' } } },
          patternProperties: { '^n_': { type: 'number' } },
          additionalProperties: { type: 'boolean' },
          propertyNames: { maxLength: 4 },
        },
        { list: [1, 2, 'x'], n_a: 'no', flag: 1, toolong: true },
      ),
    ).toEqual([
      'toolong propertyNames: toolong is not a name the document allows',
      'list[0] type: list[0] must be a string',
      'list[2] type: list[2] must be an integer',
      'n_a type: n_a must be a number',
      'flag type: flag must be true or false',
    ]);
  });

  it('follow $refs, allOf, if and dependent schemas', () => {
    const others = { Base: { type: 'object', required: ['id'] } };
    const schema = {
      allOf: [{ $ref: 'openapi-request.json#/components/schemas/Base' }, { required: ['name'] }],
      if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
      then: { required: ['a'] },
      else: { required: ['b'] },
      dependentSchemas: { name: { required: ['label'] } },
    };
    expect(linesFor(schema, { kind: 'a', name: 'n' }, others)).toEqual([
      'label required: label is required',
      'id required: id is required',
      'a required: a is required',
    ]);
    expect(linesFor(schema, { id: 1, name: 'n', label: 'l' }, others)).toEqual(['b required: b is required']);
  });

  it("are told by Ajv where the explanation doesn't know the keyword", () => {
    expect(linesFor({ type: 'object', unevaluatedProperties: false }, { a: 1 })).toEqual([
      'a unknown: a is not a property the document allows',
    ]);
  });
});

describe('a value that matches none of the alternatives of a oneOf or an anyOf', () => {
  const others = {
    Pickup: {
      type: 'object',
      required: ['method', 'store'],
      additionalProperties: false,
      properties: { method: { const: 'pickup' }, store: { type: 'string' } },
    },
    Courier: {
      type: 'object',
      required: ['method', 'address'],
      additionalProperties: false,
      properties: { method: { const: 'courier' }, address: { type: 'string' } },
    },
  };
  const ref = (name: string) => ({ $ref: `openapi-request.json#/components/schemas/${name}` });

  it('has the problems of the alternative its discriminator names, by its mapping or by its name', () => {
    const mapped = {
      oneOf: [ref('Pickup'), ref('Courier')],
      discriminator: { propertyName: 'method', mapping: { courier: '#/components/schemas/Courier' } },
    };
    expect(linesFor(mapped, { method: 'courier' }, others)).toEqual(['address required: address is required']);
    const named = { anyOf: [ref('Pickup'), ref('Courier')], discriminator: { propertyName: 'method' } };
    expect(linesFor(named, { method: 'Pickup' }, others)).toEqual([
      'method const: method must be pickup',
      'store required: store is required',
    ]);
  });

  it('has a problem of its discriminating property when it is missing, or names no alternative', () => {
    const schema = { oneOf: [ref('Pickup'), ref('Courier')], discriminator: { propertyName: 'method' } };
    expect(linesFor(schema, {}, others)).toEqual(['method required: method is required']);
    expect(errorsFor({ ...others, Value: schema }, 'Value', { method: 'drone' })).toEqual([
      {
        in: 'body',
        path: 'method',
        pointer: '/method',
        problems: [{ code: 'enum', message: 'method must be one of Pickup, Courier', allowed: ['Pickup', 'Courier'] }],
      },
    ]);
  });

  it('has the problems of the alternative that comes closest, without a discriminator', () => {
    const schema = { oneOf: [ref('Pickup'), ref('Courier'), { type: 'string' }] };
    expect(linesFor(schema, { method: 'courier', adress: 'x' }, others)).toEqual([
      'address required: address is required',
      'adress unknown: adress is not a property. Available: method, address',
    ]);
  });

  it('has a problem of its own when no alternative comes closest', () => {
    const oneOf = {
      oneOf: [
        { type: 'object', required: ['a'] },
        { type: 'object', required: ['b'] },
      ],
    };
    expect(errorsFor({ Value: oneOf }, 'Value', {})).toEqual([
      {
        in: 'body',
        path: '',
        pointer: '',
        problems: [
          { code: 'oneOf', message: 'The body must match one of the 2 forms the document allows', alternatives: 2 },
        ],
      },
    ]);
    const anyOf = { anyOf: [{ type: 'string' }, { type: 'integer' }] };
    expect(linesFor(anyOf, true)).toEqual([
      '- anyOf: The body must match at least one of the 2 forms the document allows',
    ]);
  });

  it('has a problem of its own when it matches several alternatives of a oneOf', () => {
    expect(errorsFor({ Value: { oneOf: [{ type: 'integer' }, { minimum: 0 }] } }, 'Value', 3)).toEqual([
      {
        in: 'body',
        path: '',
        pointer: '',
        problems: [
          {
            code: 'oneOf',
            message: 'The body must match only one of the 2 forms the document allows, and matches 2',
            matches: [0, 1],
          },
        ],
      },
    ]);
  });
});

describe('the errors of a parameter', () => {
  it('name the parameter, with the path inside its value after it', () => {
    const compiler = new Compiler({ version: '3.1', data: { openapi: '3.1.0', info: { title: 'T', version: '1' } } });
    const schema = {
      type: 'object',
      properties: { size: { type: 'integer' }, list: { type: 'array', items: { type: 'integer' } } },
    };
    const found = compiler.explainer.explain(schema, { size: 'x', list: ['a'] });
    expect(errorsOf(found, { in: 'query', name: 'filter', what: 'filter' })).toEqual([
      {
        in: 'query',
        name: 'filter',
        path: 'size',
        pointer: '/filter/size',
        problems: [{ code: 'type', message: 'filter.size must be an integer', expected: 'integer' }],
      },
      {
        in: 'query',
        name: 'filter',
        path: 'list[0]',
        pointer: '/filter/list/0',
        problems: [{ code: 'type', message: 'filter.list[0] must be an integer', expected: 'integer' }],
      },
    ]);
    expect(
      errorsOf(compiler.explainer.explain({ type: 'array', items: { type: 'string' } }, [1]), {
        in: 'body',
        what: 'The body',
      })[0]?.problems[0]?.message,
    ).toBe('[0] must be a string');
  });
});
