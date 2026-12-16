import { describe, expect, it } from '@jest/globals';
import type { CheckError } from '@tessere/openapi';
import { Problem } from './Errors';
import { Operations } from './Request';
import type { OpenApiConnectorRequest, PreparedCall } from './Request';

const ok = { '200': { description: 'ok' } };

// The document of a warehouse's API, with an operation for each thing a
// request can hold.
const data = {
  openapi: '3.1.0',
  info: { title: 'Warehouse', version: '1' },
  paths: {
    '/stock/{item}': {
      parameters: [{ name: 'item', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-z0-9 /-]+$' } }],
      get: {
        operationId: 'getStock',
        parameters: [
          { name: 'warehouse', in: 'query', schema: { type: 'string', enum: ['north', 'south'] } },
          { name: 'tags', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
          { name: 'sizes', in: 'query', explode: false, schema: { type: 'array', items: { type: 'integer' } } },
          {
            name: 'filter',
            in: 'query',
            style: 'deepObject',
            schema: { type: 'object', properties: { min: { type: 'integer' } } },
          },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, default: 10 } },
          { name: 'X-Trace', in: 'header', schema: { type: 'string', minLength: 3 } },
          { name: 'session', in: 'cookie', schema: { type: 'string' } },
        ],
        responses: ok,
      },
      delete: { operationId: 'removeStock', responses: ok },
    },
    '/stock/{item}/reservations': {
      post: {
        parameters: [{ name: 'item', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/xml': {},
            'application/json': { schema: { $ref: '#/components/schemas/Reservation' } },
          },
        },
        responses: ok,
      },
    },
    '/notes': {
      post: {
        operationId: 'addNote',
        requestBody: { content: { 'text/plain': { schema: { type: 'string', maxLength: 5 } } } },
        responses: ok,
      },
    },
    '/forms': {
      post: {
        operationId: 'sendForm',
        requestBody: {
          content: {
            'application/x-www-form-urlencoded': {
              schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
            },
          },
        },
        responses: ok,
      },
    },
    '/any': {
      post: { operationId: 'sendAny', requestBody: { content: { 'application/*': {} } }, responses: ok },
    },
    '/upload': {
      post: { operationId: 'upload', requestBody: { content: { 'multipart/form-data': {} } }, responses: ok },
    },
    '/bad': {
      get: {
        operationId: 'bad',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string', pattern: '(' } }],
        responses: ok,
      },
    },
    '/ping/{id}': { get: { responses: ok } },
  },
  components: {
    schemas: {
      Reservation: {
        type: 'object',
        properties: {
          id: { type: 'string', readOnly: true },
          quantity: { type: 'integer', minimum: 1 },
          priority: { type: 'string', default: 'normal' },
          until: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'quantity'],
        additionalProperties: false,
      },
    },
    securitySchemes: {
      key: { type: 'apiKey', in: 'query', name: 'api_key' },
      session: { $ref: '#/components/securitySchemes/sid' },
      sid: { type: 'apiKey', in: 'cookie', name: 'sid' },
      bearer: { type: 'http', scheme: 'bearer' },
    },
  },
};

const operations = new Operations({ version: '3.1', data });

function prepared(request: OpenApiConnectorRequest, defaults: Record<string, string> = {}): PreparedCall {
  const call = operations.prepare(operations.find(request), request, defaults);
  if ('errors' in call) {
    throw new Error(`Refused: ${JSON.stringify(call.errors)}`);
  }
  return call;
}

// What is wrong with a request, as `in name code: message` lines.
function refused(request: OpenApiConnectorRequest): string[] {
  const call = operations.prepare(operations.find(request), request);
  if (!('errors' in call)) {
    throw new Error('Accepted');
  }
  return call.errors.flatMap((error: CheckError) =>
    error.problems.map(({ code, message }) => `${error.in} ${error.name ?? '-'} ${code}: ${message}`),
  );
}

function problemOf(run: () => unknown): Pick<Problem, 'code' | 'message'> {
  try {
    run();
  } catch (error) {
    if (error instanceof Problem) {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error('No problem');
}

describe('the operation a request names', () => {
  it('is found by its operationId, or by its method and its path as the document writes it', () => {
    expect(operations.count).toBe(9);
    expect(operations.find({ operationId: 'getStock' })).toMatchObject({ method: 'GET', path: '/stock/{item}' });
    expect(operations.find({ method: 'post', path: '/stock/{item}/reservations' })).toMatchObject({
      method: 'POST',
      path: '/stock/{item}/reservations',
    });
    expect(operations.find({ method: 'DELETE', path: '/stock/{item}' })).toMatchObject({ id: 'removeStock' });
  });

  it("isn't found for an operationId the document doesn't have, which lists those it has", () => {
    expect(problemOf(() => operations.find({ operationId: 'getStok' }))).toEqual({
      code: 'OPENAPI_UNKNOWN_OPERATION',
      message:
        "The document has no operation 'getStok'. Available: getStock, removeStock, addNote, sendForm, sendAny, upload, bad",
    });
  });

  it("isn't found for a method and path the document doesn't have, with a hint to what may be meant", () => {
    expect(problemOf(() => operations.find({ method: 'GET', path: '/stock/tea' }))).toEqual({
      code: 'OPENAPI_UNKNOWN_OPERATION',
      message:
        'The document has no operation GET /stock/tea. Write the path as the document does, /stock/{item}, with its parameters in params',
    });
    expect(problemOf(() => operations.find({ method: 'PUT', path: '/stock/{item}' }))).toEqual({
      code: 'OPENAPI_UNKNOWN_OPERATION',
      message: 'The document has no operation PUT /stock/{item}. It has GET, DELETE for that path',
    });
    expect(problemOf(() => operations.find({ method: 'GET', path: '/nowhere' }))).toEqual({
      code: 'OPENAPI_UNKNOWN_OPERATION',
      message: 'The document has no operation GET /nowhere',
    });
  });

  it.each([
    [{}],
    [{ method: 'GET' }],
    [{ path: '/notes' }],
    [{ operationId: 'addNote', path: '/notes' }],
    [{ operationId: 'addNote', method: 'POST' }],
    [{ operationId: 7 }],
  ])('must be named one way, which %j is not', (request) => {
    expect(problemOf(() => operations.find(request as OpenApiConnectorRequest))).toEqual({
      code: 'OPENAPI_INVALID_REQUEST',
      message: 'A request names its operation with operationId, or else with method and path',
    });
  });

  it('lists only so many names', () => {
    const paths = Object.fromEntries(
      Array.from({ length: 25 }, (_, index) => [`/p${index}`, { get: { operationId: `op${index}`, responses: ok } }]),
    );
    const many = new Operations({ version: '3.1', data: { ...data, paths } });
    expect(problemOf(() => many.find({ operationId: 'none' })).message).toMatch(/op18, op19 and 5 more$/);
    const none = new Operations({ version: '3.1', data: { ...data, paths: {} } });
    expect(problemOf(() => none.find({ operationId: 'none' })).message).toMatch(/Available: none$/);
  });
});

describe('a request that matches the document', () => {
  it('has its path, query, headers and cookies written as the document says', () => {
    const call = prepared(
      {
        operationId: 'getStock',
        params: { item: 'green tea/2' },
        query: {
          warehouse: 'north',
          tags: ['a b', 'c'],
          sizes: [1, 2],
          filter: { min: 3 },
          api_key: 'secret',
        },
        headers: { 'X-Trace': 'abc', 'X-Other': 'kept', Accept: ['text/plain', 'application/json'], 'X-Count': 3 },
        cookies: { session: 's 1', sid: 7 },
      },
      { Authorization: 'Bearer token' },
    );
    expect(call).toEqual({
      request: {
        method: 'GET',
        path: '/stock/green%20tea%2F2',
        headers: {
          'x-trace': 'abc',
          'x-other': 'kept',
          accept: ['text/plain', 'application/json'],
          'x-count': '3',
          cookie: 'session=s%201; sid=7',
        },
      },
      options: {
        query: [
          ['warehouse', 'north'],
          ['tags', 'a b'],
          ['tags', 'c'],
          ['sizes', '1,2'],
          ['filter[min]', '3'],
          ['api_key', 'secret'],
        ],
        eventPath: '/stock/{item}',
        eventFields: { operationId: 'getStock' },
        spanAttributes: { 'tessere.operation.id': 'getStock' },
      },
    });
  });

  it("doesn't get the defaults of the document's schemas: it is sent as it is written", () => {
    const call = prepared({ operationId: 'getStock', params: { item: 'tea' } });
    expect(call.options.query).toEqual([]);
    const reserved = prepared({
      method: 'POST',
      path: '/stock/{item}/reservations',
      params: { item: 'tea' },
      body: { quantity: 2 },
    });
    expect(reserved.request.body).toEqual({ quantity: 2 });
  });

  it('has its body as the JSON it is sent as, of the first JSON media type the operation documents', () => {
    const call = prepared({
      method: 'POST',
      path: '/stock/{item}/reservations',
      params: { item: 'tea' },
      body: { quantity: 2, until: new Date('2026-12-01T10:00:00Z'), priority: undefined },
    });
    expect(call.request).toEqual({
      method: 'POST',
      path: '/stock/tea/reservations',
      headers: { 'content-type': 'application/json' },
      body: { quantity: 2, until: '2026-12-01T10:00:00.000Z' },
    });
    // An operation without an operationId reports none.
    expect(call.options).toEqual({ query: [], eventPath: '/stock/{item}/reservations', eventFields: {} });
  });

  it('keeps the media type a request gives, when the operation documents it', () => {
    const call = prepared({
      method: 'POST',
      path: '/stock/{item}/reservations',
      params: { item: 'tea' },
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: { quantity: 1 },
    });
    expect(call.request.headers).toEqual({ 'content-type': 'application/json; charset=utf-8' });
  });

  it('sends text, a form, and JSON for a range that takes it', () => {
    expect(prepared({ operationId: 'addNote', body: 'hello' }).request).toMatchObject({
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(prepared({ operationId: 'sendForm', body: { name: 'Ada' } }).request).toMatchObject({
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: { name: 'Ada' },
    });
    expect(prepared({ operationId: 'sendAny', body: [1] }).request).toMatchObject({
      headers: { 'content-type': 'application/json' },
      body: [1],
    });
  });

  it('sends no body, and no media type, for a request without one', () => {
    const call = prepared({ operationId: 'addNote', body: null });
    expect(call.request).toEqual({ method: 'POST', path: '/notes', headers: {} });
  });

  it("takes a header parameter from the connector's own headers", () => {
    const call = prepared({ operationId: 'getStock', params: { item: 'tea' } }, { 'x-trace': 'from-config' });
    expect(call.request.headers).toEqual({ 'x-trace': 'from-config' });
  });

  it("adds its cookies to a Cookie header the request gives, and doesn't send a header that is null", () => {
    const call = prepared({
      operationId: 'getStock',
      params: { item: 'tea' },
      headers: { Cookie: 'a=1', 'X-None': null },
      cookies: { session: 's' },
    });
    expect(call.request.headers).toEqual({ cookie: 'a=1; session=s' });
  });

  it("writes a parameter that its path names and the document doesn't declare, as text", () => {
    expect(prepared({ method: 'GET', path: '/ping/{id}', params: { id: 7 } }).request.path).toBe('/ping/7');
    expect(refused({ method: 'GET', path: '/ping/{id}' })).toEqual(['path id required: id is required']);
  });
});

describe("a request that doesn't match the document", () => {
  it('has every problem, in the order path, query, headers, cookies, body', () => {
    expect(
      refused({
        method: 'POST',
        path: '/stock/{item}/reservations',
        params: { item: 'tea', other: 1 },
        query: { page: 2 },
        cookies: { theme: 'dark' },
        body: { quantity: 0, extra: true },
      }),
    ).toEqual([
      'path other unknown: other is not a path parameter of the operation. Available: item',
      'query page unknown: page is not a query parameter of the operation. Available: none',
      'cookie theme unknown: theme is not a cookie parameter of the operation. Available: none',
      'body - minimum: quantity must be at least 1',
      'body - unknown: extra is not a property. Available: id, quantity, priority, until',
    ]);
  });

  it('says what is wrong with each parameter', () => {
    expect(
      refused({
        operationId: 'getStock',
        params: { item: 'TEA' },
        query: { warehouse: 'east', tags: 'one', sizes: ['x'], filter: { min: 'low' }, limit: 0 },
        headers: { 'x-trace': 'ab' },
        cookies: { session: ['a'] },
      }),
    ).toEqual([
      'path item pattern: item must match the pattern ^[a-z0-9 /-]+$',
      'query warehouse enum: warehouse must be one of north, south',
      'query tags type: tags must be a list',
      'query sizes type: sizes[0] must be an integer',
      'query filter type: filter.min must be an integer',
      'query limit minimum: limit must be at least 1',
      'header X-Trace minLength: X-Trace must be at least 3 characters long',
      'cookie session type: session must be a string',
    ]);
  });

  it('misses a path parameter, and refuses one that would change the path', () => {
    expect(refused({ operationId: 'getStock' })).toEqual(['path item required: item is required']);
    expect(refused({ operationId: 'removeStock', params: { item: '..' } })).toEqual([
      "path item style: item must not be '.' or '..'",
    ]);
    expect(refused({ operationId: 'removeStock', params: { item: '' } })).toEqual([
      'path item style: item must not be empty',
    ]);
  });

  it('misses a required body, and refuses one for an operation that has none', () => {
    expect(refused({ method: 'POST', path: '/stock/{item}/reservations', params: { item: 'tea' } })).toEqual([
      'body - required: The body is required',
    ]);
    expect(refused({ operationId: 'removeStock', params: { item: 'tea' }, body: {} })).toEqual([
      'body - unknown: The body is not allowed: the operation has none in the document',
    ]);
  });

  it("refuses a media type the operation doesn't document, or the connector can't send", () => {
    const reserve = (type: string) =>
      refused({
        method: 'POST',
        path: '/stock/{item}/reservations',
        params: { item: 'tea' },
        headers: { 'content-type': type },
        body: '<a/>',
      });
    expect(reserve('text/csv')).toEqual([
      'header content-type contentType: content-type must be one of application/json',
    ]);
    expect(reserve('application/xml')).toEqual([
      "header content-type contentType: content-type application/xml isn't supported: content-type must be one of application/json",
    ]);
  });

  it("names, for a media type it can't send, only the documented ones it can", () => {
    const uploads = new Operations({
      version: '3.1',
      data: {
        openapi: '3.1.0',
        info: { title: 'Uploads', version: '1' },
        paths: {
          '/files': {
            post: {
              operationId: 'onlyMultipart',
              requestBody: { content: { 'multipart/form-data': {} } },
              responses: ok,
            },
            put: {
              operationId: 'jsonOrMultipart',
              requestBody: { content: { 'application/json': {}, 'multipart/form-data': {} } },
              responses: ok,
            },
          },
        },
      },
    });
    const messagesOf = (operationId: string, type: string) => {
      const request = { operationId, headers: { 'content-type': type }, body: { file: 'x' } };
      const call = uploads.prepare(uploads.find(request), request);
      return 'errors' in call ? call.errors.flatMap(({ problems }) => problems) : [];
    };
    expect(messagesOf('onlyMultipart', 'multipart/form-data')).toEqual([
      {
        code: 'contentType',
        message:
          "content-type multipart/form-data isn't supported, nor is any other media type the document has for the request",
        allowed: [],
      },
    ]);
    expect(messagesOf('jsonOrMultipart', 'multipart/form-data')).toEqual([
      {
        code: 'contentType',
        message: "content-type multipart/form-data isn't supported: content-type must be one of application/json",
        allowed: ['application/json'],
      },
    ]);
    expect(messagesOf('onlyMultipart', 'text/csv')).toEqual([
      {
        code: 'contentType',
        message: 'content-type must be a media type the document has for the request, and none of them is supported',
        allowed: [],
      },
    ]);
  });

  it('refuses a body that its media type or JSON can not hold', () => {
    expect(refused({ operationId: 'addNote', body: { text: 'hi' } })).toEqual([
      'body - type: The body must be a string, for the media type text/plain',
    ]);
    expect(refused({ operationId: 'addNote', body: 'too long' })).toEqual([
      'body - maxLength: The body must be at most 5 characters long',
    ]);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(refused({ operationId: 'sendAny', body: circular })).toEqual([
      'body - type: The body must be a value that JSON can hold',
    ]);
    expect(refused({ operationId: 'sendAny', body: () => 1 })).toEqual([
      'body - type: The body must be a value that JSON can hold',
    ]);
    expect(refused({ operationId: 'sendForm', body: {} })).toEqual(['body - required: name is required']);
  });

  it("refuses a place that isn't an object, and a header or a key that isn't text", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(
      refused({
        operationId: 'getStock',
        params: 'tea' as unknown as Record<string, unknown>,
        query: circular,
        headers: [] as unknown as Record<string, unknown>,
        cookies: 1 as unknown as Record<string, unknown>,
      }),
    ).toEqual([
      'path - type: params must be an object of values that JSON can hold',
      'path item required: item is required',
      'query - type: query must be an object of values that JSON can hold',
      'header - type: headers must be an object of values that JSON can hold',
      'cookie - type: cookies must be an object of values that JSON can hold',
    ]);
    expect(
      refused({
        operationId: 'getStock',
        params: { item: 'tea' },
        query: { api_key: { a: 1 } },
        headers: { 'x-meta': { a: 1 } },
        cookies: { sid: true },
      }),
    ).toEqual([
      'query api_key type: api_key must be a string',
      'header x-meta type: x-meta must be a string',
      'cookie sid type: sid must be a string',
    ]);
  });
});

describe("an operation the connector can't call", () => {
  it('is one whose body it has no way to send', () => {
    expect(problemOf(() => prepared({ operationId: 'upload', body: { file: 'x' } }))).toEqual({
      code: 'OPENAPI_UNSUPPORTED_OPERATION',
      message:
        "The operation 'upload' takes a body of multipart/form-data, which the connector can't send: it sends JSON, text and form bodies",
    });
    // Without a body, there is nothing it can't send.
    expect(prepared({ operationId: 'upload' }).request).toEqual({ method: 'POST', path: '/upload', headers: {} });
  });

  it("is one with a schema that can't be compiled, which other operations are not held up by", () => {
    const { code, message } = problemOf(() => prepared({ operationId: 'bad' }));
    expect(code).toBe('OPENAPI_UNSUPPORTED_OPERATION');
    expect(message).toMatch(
      /^The operation 'bad' can't be called: The schema at \/paths\/~1bad\/get\/parameters\/0\/schema can't be compiled: /,
    );
    expect(prepared({ operationId: 'addNote' }).request.path).toBe('/notes');
  });
});
