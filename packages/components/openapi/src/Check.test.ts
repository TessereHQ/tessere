import { describe, expect, it } from '@jest/globals';
import {
  checkBody,
  checkParameter,
  compileOperation,
  contentTypeError,
  defaultOf,
  documentedFor,
  isJson,
  isReadable,
  matchOf,
  mediaKey,
  requiredError,
} from './Check';
import { Compiler } from './Compiler';
import { operationsOf } from './Operations';

const ORDER = {
  type: 'object',
  properties: { item: { type: 'string' }, quantity: { type: 'integer', minimum: 1, default: 1 } },
  required: ['item'],
};

// A document with one operation, and what compiles it.
function operationOf(operation: Record<string, unknown>, schemas: Record<string, unknown> = {}) {
  const data = {
    openapi: '3.1.0',
    info: { title: 'T', version: '1' },
    paths: { '/orders/{id}': { post: { responses: {}, ...operation } } },
    components: { schemas: { Order: ORDER, ...schemas } },
  };
  const [found] = operationsOf(data);
  if (found === undefined) {
    throw new Error('The document has no operation');
  }
  return { operation: found, compiler: new Compiler({ version: '3.1', data }) };
}

describe('media types', () => {
  it('are JSON for application/json and every type that ends in +json', () => {
    expect(['application/json', 'application/problem+json', 'text/plain', 'application/xml'].map(isJson)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('are read as a value when they are JSON or text', () => {
    expect(['application/json', 'text/plain', 'multipart/form-data'].map(isReadable)).toEqual([true, true, false]);
  });

  it('are named without their parameters, in lower case', () => {
    expect(mediaKey('Application/JSON; charset=utf-8')).toBe('application/json');
    expect(mediaKey(undefined)).toBe('');
    expect(mediaKey(['text/plain'])).toBe('');
  });

  it('match a documented type by itself, then a range of it, then any type', () => {
    const content = [{ type: '*/*' }, { type: 'application/*' }, { type: 'application/json' }];
    expect(matchOf(content, 'application/json')).toBe(content[2]);
    expect(matchOf(content, 'application/xml')).toBe(content[1]);
    expect(matchOf(content, 'text/plain')).toBe(content[0]);
    expect(matchOf([{ type: 'application/json' }], 'text/plain')).toBeUndefined();
  });
});

describe('the documented response for a status', () => {
  it('is its own, else its range, else the default', () => {
    const responses = [{ key: 'DEFAULT' }, { key: '4XX' }, { key: '404' }];
    expect(documentedFor(responses, 404)).toBe(responses[2]);
    expect(documentedFor(responses, 400)).toBe(responses[1]);
    expect(documentedFor(responses, 500)).toBe(responses[0]);
    expect(documentedFor([{ key: '200' }], 500)).toBeUndefined();
  });
});

describe('the errors of a check', () => {
  it('say which media types a body may have, or that there is none', () => {
    expect(contentTypeError(['application/json', 'text/plain'], 'The request')).toEqual({
      in: 'header',
      name: 'content-type',
      path: '',
      pointer: '/content-type',
      problems: [
        {
          code: 'contentType',
          message: 'content-type must be one of application/json, text/plain',
          allowed: ['application/json', 'text/plain'],
        },
      ],
    });
    expect(contentTypeError([], 'The response').problems).toEqual([
      { code: 'contentType', message: 'The response has no body in the document', allowed: [] },
    ]);
  });

  it('say that a value is required, at a pointer that escapes its name', () => {
    expect(requiredError({ in: 'body', what: 'The body' })).toEqual({
      in: 'body',
      path: '',
      pointer: '',
      problems: [{ code: 'required', message: 'The body is required' }],
    });
    expect(requiredError({ in: 'query', name: 'a/b~c', what: 'a/b~c' })).toEqual({
      in: 'query',
      name: 'a/b~c',
      path: '',
      pointer: '/a~1b~0c',
      problems: [{ code: 'required', message: 'a/b~c is required' }],
    });
  });
});

describe("the default of a parameter's schema", () => {
  it('is its own, or that of the schema its $refs lead to', () => {
    const schemas: Record<string, unknown> = { '#/a': { $ref: '#/b' }, '#/b': { default: 5 } };
    const resolve = (ref: string) => schemas[ref];
    expect(defaultOf({ default: null }, resolve)).toBeNull();
    expect(defaultOf({ $ref: '#/a' }, resolve)).toBe(5);
    expect(defaultOf({ type: 'integer' }, resolve)).toBeUndefined();
    expect(defaultOf({ $ref: '#/none' }, resolve)).toBeUndefined();
  });
});

describe('compiling an operation', () => {
  it('compiles its parameters and its body, and its responses only when they are asked for', () => {
    const { operation, compiler } = operationOf({
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
        { name: 'note', in: 'query' },
      ],
      requestBody: {
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/Order' } },
          'text/plain': {},
        },
      },
      responses: {
        '201': {
          description: 'created',
          headers: { 'X-Count': { schema: { type: 'integer' } } },
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
        },
        '204': { description: 'none' },
      },
    });
    const compiled = compileOperation(operation, compiler);
    expect(compiled.parameters.map(({ parameter, validate }) => [parameter.name, validate?.('x')])).toEqual([
      ['id', false],
      ['note', undefined],
    ]);
    expect(compiled.body?.content.map(({ type, validate }) => [type, validate?.({ item: 'tea' })])).toEqual([
      ['application/json', true],
      ['text/plain', undefined],
    ]);
    expect(compiled.responses).toEqual([]);

    const [created, none] = compileOperation(operation, compiler, { responses: true }).responses;
    expect(created?.key).toBe('201');
    expect(created?.headers.map(({ header, validate }) => [header.name, validate?.(1)])).toEqual([['X-Count', true]]);
    expect(created?.content?.[0]?.validate?.({})).toBe(false);
    expect(none).toEqual({ key: '204', headers: [], content: undefined });
  });

  it("applies a request's defaults unless it is told not to", () => {
    const { operation, compiler } = operationOf({
      requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } },
    });
    const received: Record<string, unknown> = { item: 'tea' };
    compileOperation(operation, compiler).body?.content[0]?.validate?.(received);
    expect(received).toEqual({ item: 'tea', quantity: 1 });
    const sent: Record<string, unknown> = { item: 'tea' };
    compileOperation(operation, compiler, { defaults: false }).body?.content[0]?.validate?.(sent);
    expect(sent).toEqual({ item: 'tea' });
  });

  it("says where a schema is that can't be compiled", () => {
    const { operation, compiler } = operationOf({
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '(' } }],
    });
    expect(() => compileOperation(operation, compiler)).toThrow(
      /^The schema at \/paths\/~1orders~1\{id\}\/post\/parameters\/0\/schema can't be compiled: /,
    );
  });
});

describe('checking a parameter', () => {
  const { operation, compiler } = operationOf({
    parameters: [
      { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
      { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
      { name: 'note', in: 'query', schema: { type: 'string' } },
      { name: 'filter', in: 'query', content: { 'application/json': { schema: { type: 'object' } } } },
      { name: 'free', in: 'query' },
    ],
  });
  const compiled = compileOperation(operation, compiler);
  const named = (name: string) => {
    const found = compiled.parameters.find(({ parameter }) => parameter.name === name);
    if (found === undefined) {
      throw new Error(`No parameter ${name}`);
    }
    return found;
  };

  it('gives its value, decoded and converted to the type of its schema', () => {
    expect(checkParameter(named('id'), '7', compiler)).toEqual({ errors: [], given: true, value: 7 });
    expect(checkParameter(named('free'), 'x', compiler)).toEqual({ errors: [], given: true, value: 'x' });
  });

  it('gives the default of its schema for one that is left out, and nothing for one without', () => {
    expect(checkParameter(named('page'), undefined, compiler)).toEqual({ errors: [], given: true, value: 1 });
    expect(checkParameter(named('note'), undefined, compiler)).toEqual({ errors: [], given: false });
    expect(checkParameter(named('free'), undefined, compiler)).toEqual({ errors: [], given: false });
  });

  it('says that a required one is missing', () => {
    expect(checkParameter(named('id'), undefined, compiler)).toEqual({
      errors: [
        {
          in: 'path',
          name: 'id',
          path: '',
          pointer: '/id',
          problems: [{ code: 'required', message: 'id is required' }],
        },
      ],
      given: false,
    });
  });

  it("says what is wrong with one that can't be read, or doesn't match its schema", () => {
    expect(checkParameter(named('filter'), '{', compiler).errors).toEqual([
      {
        in: 'query',
        name: 'filter',
        path: '',
        pointer: '/filter',
        problems: [{ code: 'type', message: 'filter must be JSON' }],
      },
    ]);
    expect(checkParameter(named('id'), '0', compiler)).toEqual({
      errors: [
        {
          in: 'path',
          name: 'id',
          path: '',
          pointer: '/id',
          problems: [{ code: 'minimum', message: 'id must be at least 1', limit: 1 }],
        },
      ],
      given: false,
    });
  });
});

describe("checking a request's body", () => {
  const json = { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } };
  const bodyOf = (requestBody?: Record<string, unknown>) => {
    const { operation, compiler } = operationOf(requestBody === undefined ? {} : { requestBody });
    return { body: compileOperation(operation, compiler, { defaults: false }).body, compiler };
  };

  it("accepts a body that matches its media type's schema, and one whose media type has none", () => {
    const { body, compiler } = bodyOf({ content: { ...json, 'text/plain': {} } });
    expect(checkBody(body, { item: 'tea' }, 'application/json; charset=utf-8', compiler)).toEqual({
      errors: [],
      unsupported: false,
    });
    expect(checkBody(body, 'anything', 'text/plain', compiler)).toEqual({ errors: [], unsupported: false });
  });

  it("doesn't check a body of an operation that documents none, nor miss one that isn't required", () => {
    const none = bodyOf();
    expect(checkBody(none.body, { any: 1 }, 'application/json', none.compiler).errors).toEqual([]);
    const optional = bodyOf({ content: json });
    expect(checkBody(optional.body, undefined, undefined, optional.compiler).errors).toEqual([]);
    expect(checkBody(optional.body, null, undefined, optional.compiler).errors).toEqual([]);
  });

  it('says that a required body is missing', () => {
    const { body, compiler } = bodyOf({ required: true, content: json });
    expect(checkBody(body, undefined, undefined, compiler)).toEqual({
      errors: [
        { in: 'body', path: '', pointer: '', problems: [{ code: 'required', message: 'The body is required' }] },
      ],
      unsupported: false,
    });
  });

  it("says which media types the operation takes, for one it doesn't, and for one that can't be read", () => {
    const { body, compiler } = bodyOf({ content: { ...json, 'application/xml': {} } });
    const problemOf = (type: string | undefined, readable?: (type: string) => boolean) => {
      const checked = checkBody(body, '<a/>', type, compiler, readable);
      expect(checked.unsupported).toBe(true);
      return checked.errors.map(({ problems }) => problems);
    };
    for (const type of ['text/csv', undefined]) {
      expect(problemOf(type)).toEqual([
        [
          {
            code: 'contentType',
            message: 'content-type must be one of application/json',
            allowed: ['application/json'],
          },
        ],
      ]);
    }
    expect(problemOf('application/xml')).toEqual([
      [
        {
          code: 'contentType',
          message: "content-type application/xml isn't supported: content-type must be one of application/json",
          allowed: ['application/json'],
        },
      ],
    ]);
    // A caller that can read other media types says which.
    expect(checkBody(body, '<a/>', 'application/xml', compiler, () => true)).toEqual({
      errors: [],
      unsupported: false,
    });
    expect(problemOf('text/csv', (type) => type !== 'application/json')[0]?.[0]?.allowed).toEqual(['application/xml']);
  });

  it('offers only the media types that can be read, and the ranges that cover JSON or text', () => {
    const problemOf = (content: Record<string, unknown>, type: string) => {
      const { body, compiler } = bodyOf({ content });
      return checkBody(body, 'a', type, compiler).errors[0]?.problems[0];
    };
    // The operation documents only the media type that can't be read.
    expect(problemOf({ 'multipart/form-data': {} }, 'multipart/form-data')).toEqual({
      code: 'contentType',
      message:
        "content-type multipart/form-data isn't supported, nor is any other media type the document has for the request",
      allowed: [],
    });
    // It documents one that can be read too.
    expect(problemOf({ ...json, 'multipart/form-data': {} }, 'multipart/form-data')).toEqual({
      code: 'contentType',
      message: "content-type multipart/form-data isn't supported: content-type must be one of application/json",
      allowed: ['application/json'],
    });
    // The media type isn't documented, and none that is can be read.
    expect(problemOf({ 'multipart/form-data': {} }, 'text/csv')).toEqual({
      code: 'contentType',
      message: 'content-type must be a media type the document has for the request, and none of them is supported',
      allowed: [],
    });
    const ranges = { 'image/*': {}, 'application/*': {}, 'text/*': {}, '*/*': {}, 'multipart/form-data': {} };
    expect(problemOf(ranges, 'multipart/form-data')?.allowed).toEqual([
      'application/*',
      'text/*',
      'application/json',
      'text/plain',
    ]);
    // A range that covers the refused media type offers the JSON or text it covers, not itself.
    expect(problemOf({ '*/*': {} }, 'multipart/form-data')).toEqual({
      code: 'contentType',
      message:
        "content-type multipart/form-data isn't supported: content-type must be one of application/json, text/plain",
      allowed: ['application/json', 'text/plain'],
    });
    expect(problemOf({ 'application/*': {}, 'text/plain': {} }, 'application/xml')).toEqual({
      code: 'contentType',
      message: "content-type application/xml isn't supported: content-type must be one of application/json, text/plain",
      allowed: ['application/json', 'text/plain'],
    });
    expect(problemOf({ 'text/plain': {}, '*/*': {} }, 'image/png')?.allowed).toEqual([
      'text/plain',
      'application/json',
    ]);
    expect(problemOf({ 'image/*': {} }, 'image/png')?.allowed).toEqual([]);
  });

  it("says what is wrong with a body that doesn't match the schema, at each place", () => {
    const { body, compiler } = bodyOf({ content: json });
    expect(checkBody(body, { quantity: 0 }, 'application/json', compiler)).toEqual({
      errors: [
        {
          in: 'body',
          path: 'item',
          pointer: '/item',
          problems: [{ code: 'required', message: 'item is required' }],
        },
        {
          in: 'body',
          path: 'quantity',
          pointer: '/quantity',
          problems: [{ code: 'minimum', message: 'quantity must be at least 1', limit: 1 }],
        },
      ],
      unsupported: false,
    });
  });
});
