import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IEventEmitter } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import { HttpConnector, HttpConnectorRequestError } from '@tessere/connector-http';
import { OpenApiConnectorConfigError, OpenApiConnectorError } from './Errors';
import { OpenApiConnector } from './OpenApiConnector';
import type { OpenApiConnectorConfig } from './OpenApiConnector';

const ok = { '200': { description: 'ok' } };

// The document of the API the test's own server stands in for.
const spec = {
  openapi: '3.1.0',
  info: { title: 'Warehouse', version: '1' },
  paths: {
    '/stock/{item}': {
      get: {
        operationId: 'getStock',
        parameters: [
          { name: 'item', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'tags', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'session', in: 'cookie', schema: { type: 'string' } },
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'note', in: 'query', schema: { type: ['string', 'null'] } },
          { name: 'X-Filter', in: 'header', schema: { type: 'string' } },
          { name: 'X-Note', in: 'header', schema: { type: ['string', 'null'] } },
        ],
        responses: ok,
      },
    },
    '/stock/{item}/reservations': {
      post: {
        parameters: [{ name: 'item', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { quantity: { type: 'integer', minimum: 1 } },
                required: ['quantity'],
              },
            },
          },
        },
        responses: ok,
      },
    },
    '/upload': {
      post: { operationId: 'upload', requestBody: { content: { 'multipart/form-data': {} } }, responses: ok },
    },
    '/orders': {
      post: {
        operationId: 'placeOrder',
        requestBody: {
          content: {
            'application/x-www-form-urlencoded': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  tags: { type: 'array', items: { type: 'string' } },
                  sizes: { type: 'array', items: { type: 'integer' } },
                  address: { type: 'object', properties: { city: { type: 'string' }, zip: { type: 'string' } } },
                  filter: { type: 'object', properties: { min: { type: 'integer' } } },
                  extra: { type: 'object' },
                  meta: { type: 'object' },
                },
              },
              encoding: {
                sizes: { style: 'pipeDelimited', explode: false },
                filter: { style: 'deepObject' },
                extra: { contentType: 'application/json' },
              },
            },
          },
        },
        responses: ok,
      },
    },
  },
};

type Emitted = { name: string; data: unknown };

class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data });
  }
}

type Received = { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: string };

// A port that nothing listens on: that of a server that has closed.
async function closedUrl(): Promise<string> {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
  await new Promise((resolve) => closed.close(resolve));
  return url;
}

describe('OpenApiConnector', () => {
  // What the server got, and what it does with the next requests: it
  // answers each with what it got, unless it is told to drop some first.
  const received: Received[] = [];
  let drop = 0;
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        received.push({
          method: request.method,
          url: request.url,
          headers: request.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (drop > 0) {
          drop -= 1;
          request.socket.destroy();
          return;
        }
        const missing = request.url?.startsWith('/stock/none') === true;
        response.statusCode = missing ? 404 : 200;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(missing ? { message: 'No such item' } : { quantity: 12 }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    received.length = 0;
    drop = 0;
  });

  const connect = (
    overrides: Partial<OpenApiConnectorConfig> = {},
  ): { connector: OpenApiConnector; events: Events } => {
    const events = new Events();
    const config: OpenApiConnectorConfig = { spec, baseUrl, ...overrides };
    return { connector: new OpenApiConnector('warehouse', 'The warehouse', config, events), events };
  };

  // The error a call fails with.
  const failureOf = async (call: Promise<unknown>): Promise<OpenApiConnectorError> => {
    try {
      await call;
    } catch (error) {
      if (error instanceof OpenApiConnectorError) {
        return error;
      }
      throw error;
    }
    throw new Error('The call did not fail');
  };

  it('is a connector with its id, description, type and config', () => {
    const { connector } = connect({ timeout: 5 });
    expect(connector.getId()).toBe('warehouse');
    expect(connector.getDescription()).toBe('The warehouse');
    expect(connector.getType()).toBe('OpenApiConnector');
    expect(connector.getConfig()).toEqual({ spec, baseUrl, timeout: 5 });
  });

  describe('when the service starts', () => {
    it('reads its document, and reports it', async () => {
      const { connector, events } = connect();
      await connector.checkDocument();
      expect(events.emitted).toEqual([{ name: 'document.checked', data: { version: '3.1', operations: 4 } }]);
    });

    it("refuses a document it can't use, with the reason", async () => {
      const { connector, events } = connect({ spec: { swagger: '2.0' } });
      const failure = connector.checkDocument();
      await expect(failure).rejects.toThrow(OpenApiConnectorConfigError);
      await expect(failure).rejects.toMatchObject({
        id: 'warehouse',
        message:
          "The OpenAPI connector 'warehouse' can't read its document: Swagger 2.0 isn't supported: convert the document to OpenAPI 3.0 or 3.1",
        problems: ["Swagger 2.0 isn't supported: convert the document to OpenAPI 3.0 or 3.1"],
      });
      expect(events.emitted).toEqual([]);
    });

    it('refuses a document with every reason, such as operationIds that name two operations', async () => {
      const twice = { get: { operationId: 'a', responses: ok }, post: { operationId: 'a', responses: ok } };
      const other = { get: { operationId: 'b', responses: ok }, put: { operationId: 'b', responses: ok } };
      const { connector } = connect({ spec: { ...spec, paths: { '/x': twice, '/y': other } } });
      await expect(connector.checkDocument()).rejects.toMatchObject({
        message: [
          "The OpenAPI connector 'warehouse' can't read its document:",
          "- The document gives the operationId 'a' to more than one operation: GET /x, POST /x",
          "- The document gives the operationId 'b' to more than one operation: GET /y, PUT /y",
        ].join('\n'),
      });
    });

    it("doesn't hide an error that isn't the document's", async () => {
      // A document whose paths can't be read at all.
      const broken = { openapi: '3.1.0', info: spec.info };
      Object.defineProperty(broken, 'paths', {
        enumerable: true,
        get: () => {
          throw new TypeError('unreadable');
        },
      });
      const { connector } = connect({ spec: broken });
      await expect(connector.checkDocument()).rejects.toThrow(TypeError);
    });
  });

  describe('a call', () => {
    it('sends the request as the document says, and gives the response', async () => {
      const { connector, events } = connect({ headers: { Authorization: 'Bearer token' } });
      await connector.checkDocument();

      const response = await connector.do({
        operationId: 'getStock',
        params: { item: 'green tea/2' },
        query: { tags: ['a b', 'c'], limit: 5 },
        headers: { 'X-Trace': 'abc' },
        cookies: { session: 's 1' },
      });

      expect(response).toMatchObject({ status: 200, statusText: 'OK', data: { quantity: 12 } });
      expect(response.headers['content-type']).toBe('application/json');
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        method: 'GET',
        url: '/stock/green%20tea%2F2?tags=a+b&tags=c&limit=5',
        headers: { authorization: 'Bearer token', 'x-trace': 'abc', cookie: 'session=s%201' },
        body: '',
      });
      // The events name the operation, and the path without its values.
      expect(events.emitted.slice(1)).toEqual([
        {
          name: 'call.completed',
          data: {
            operationId: 'getStock',
            method: 'GET',
            url: `${baseUrl}/stock/{item}`,
            statusCode: 200,
            duration: expect.any(Number),
          },
        },
      ]);
    });

    it('sends a body as JSON, for an operation named by its method and path', async () => {
      const { connector } = connect();

      const response = await connector.do({
        method: 'POST',
        path: '/stock/{item}/reservations',
        params: { item: 'tea' },
        body: { quantity: 2 },
      });

      expect(response.status).toBe(200);
      expect(received[0]).toMatchObject({
        method: 'POST',
        url: '/stock/tea/reservations',
        headers: { 'content-type': 'application/json' },
        body: '{"quantity":2}',
      });
    });

    it('sends a form as its encoding says: a list, an object, and properties with an encoding of their own', async () => {
      const { connector } = connect();

      const response = await connector.do({
        operationId: 'placeOrder',
        body: {
          name: 'Ada & co',
          tags: ['green', 'black tea'],
          sizes: [1, 2],
          address: { city: 'Leiden', zip: '2311 AB' },
          filter: { min: 3 },
          extra: { gift: true, notes: ['a', 'b'] },
        },
      });

      expect(response.status).toBe(200);
      expect(received[0]?.headers['content-type']).toBe('application/x-www-form-urlencoded');
      // The server reads back what the script gave.
      const form = new URLSearchParams(received[0]?.body);
      expect([...form]).toEqual([
        ['name', 'Ada & co'],
        ['tags', 'green'],
        ['tags', 'black tea'],
        ['sizes', '1|2'],
        ['city', 'Leiden'],
        ['zip', '2311 AB'],
        ['filter[min]', '3'],
        ['extra', '{"gift":true,"notes":["a","b"]}'],
      ]);
    });

    it("doesn't send a form with a list or an object inside a property that its style can't write", async () => {
      const { connector } = connect();

      const failure = await failureOf(
        connector.do({
          operationId: 'placeOrder',
          body: { tags: ['green'], filter: { min: 3 }, meta: { size: { value: 1 } } },
        }),
      );

      expect(received).toEqual([]);
      expect(failure).toMatchObject({
        code: 'OPENAPI_INVALID_REQUEST',
        errors: [
          {
            in: 'body',
            path: 'meta',
            pointer: '/meta',
            problems: [
              {
                code: 'style',
                message:
                  'meta has a list or an object inside it, which a form only carries as JSON, where its encoding gives it the contentType application/json',
              },
            ],
          },
        ],
      });
    });

    it('gives a response with an error status as an answer', async () => {
      const { connector } = connect();
      const response = await connector.do({ operationId: 'getStock', params: { item: 'none' } });
      expect(response).toMatchObject({ status: 404, data: { message: 'No such item' } });
    });

    it('reads the document on its first call, once, when the service did not', async () => {
      const { connector, events } = connect();
      await Promise.all([
        connector.do({ operationId: 'getStock', params: { item: 'tea' } }),
        connector.do({ operationId: 'getStock', params: { item: 'mint' } }),
      ]);
      expect(events.emitted.map(({ name }) => name)).toEqual(['document.checked', 'call.completed', 'call.completed']);
    });

    it("doesn't send a request that doesn't match the document, and says what is wrong with it", async () => {
      const { connector, events } = connect({ retryCount: 2 });
      await connector.checkDocument();

      const failure = await failureOf(
        connector.do({
          method: 'POST',
          path: '/stock/{item}/reservations',
          params: { item: '..' },
          body: { quantity: 0 },
        }),
      );

      expect(received).toEqual([]);
      expect(failure).toMatchObject({
        code: 'OPENAPI_INVALID_REQUEST',
        id: 'warehouse',
        operation: 'POST /stock/{item}/reservations',
        attempts: 0,
        message:
          "OpenApiConnector 'warehouse': the request for POST /stock/{item}/reservations doesn't match the document, and wasn't sent: item must not be '.' or '..'; quantity must be at least 1",
        errors: [
          {
            in: 'path',
            name: 'item',
            path: '',
            pointer: '/item',
            problems: [{ code: 'style', message: "item must not be '.' or '..'" }],
          },
          {
            in: 'body',
            path: 'quantity',
            pointer: '/quantity',
            problems: [{ code: 'minimum', message: 'quantity must be at least 1', limit: 1 }],
          },
        ],
      });
      expect(events.emitted.slice(1)).toEqual([
        {
          name: 'call.rejected',
          data: {
            method: 'POST',
            url: `${baseUrl}/stock/{item}/reservations`,
            problems: [
              { in: 'path', name: 'item', path: '', code: 'style', message: "item must not be '.' or '..'" },
              { in: 'body', path: 'quantity', code: 'minimum', message: 'quantity must be at least 1' },
            ],
          },
        },
      ]);
    });

    it('names the operation of a request it refuses, by its operationId', async () => {
      const { connector, events } = connect();
      const failure = await failureOf(connector.do({ operationId: 'getStock', query: { limit: 0 } }));
      expect(failure.operation).toBe('getStock');
      expect(failure.message).toMatch(/the request for getStock doesn't match the document/);
      expect(events.emitted.at(-1)).toMatchObject({
        name: 'call.rejected',
        data: { operationId: 'getStock', method: 'GET', url: `${baseUrl}/stock/{item}` },
      });
      expect(received).toEqual([]);
    });

    it("doesn't send a null for a parameter whose schema doesn't allow it, as an empty text", async () => {
      const { connector } = connect();
      const failure = await failureOf(
        connector.do({
          operationId: 'getStock',
          params: { item: 'tea' },
          query: { q: null },
          headers: { 'X-Filter': null },
        }),
      );
      expect(received).toEqual([]);
      expect(failure).toMatchObject({
        code: 'OPENAPI_INVALID_REQUEST',
        errors: [
          { in: 'query', name: 'q', problems: [{ code: 'type', message: 'q must be a string' }] },
          { in: 'header', name: 'X-Filter', problems: [{ code: 'type', message: 'X-Filter must be a string' }] },
        ],
      });
    });

    it('sends a null as an empty text for a parameter whose schema allows it, also as 3.0 writes it', async () => {
      const { connector } = connect();
      await connector.do({
        operationId: 'getStock',
        params: { item: 'tea' },
        query: { note: null },
        headers: { 'X-Note': null },
      });
      expect(received[0]).toMatchObject({ url: '/stock/tea?note=', headers: { 'x-note': '' } });

      const nullable = { type: 'string', nullable: true };
      const parameters = [
        { name: 'item', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'q', in: 'query', schema: nullable },
        { name: 'X-Filter', in: 'header', schema: nullable },
      ];
      const { connector: older } = connect({
        spec: {
          openapi: '3.0.3',
          info: spec.info,
          paths: { '/stock/{item}': { get: { operationId: 'getStock', parameters, responses: ok } } },
        },
      });
      await older.do({
        operationId: 'getStock',
        params: { item: 'tea' },
        query: { q: null },
        headers: { 'X-Filter': null },
      });
      expect(received[1]).toMatchObject({ url: '/stock/tea?q=', headers: { 'x-filter': '' } });
    });

    it("fails for an operation the document doesn't have, or the request doesn't name, or it can't call", async () => {
      const { connector, events } = connect();
      await connector.checkDocument();

      expect(await failureOf(connector.do({ operationId: 'getStok' }))).toMatchObject({
        code: 'OPENAPI_UNKNOWN_OPERATION',
        operation: 'getStok',
        message:
          "OpenApiConnector 'warehouse': The document has no operation 'getStok'. Available: getStock, upload, placeOrder",
      });
      expect(await failureOf(connector.do({ params: { item: 'tea' } }))).toMatchObject({
        code: 'OPENAPI_INVALID_REQUEST',
        operation: undefined,
        errors: [],
      });
      expect(await failureOf(connector.do({ operationId: 'upload', body: { file: 'x' } }))).toMatchObject({
        code: 'OPENAPI_UNSUPPORTED_OPERATION',
        operation: 'upload',
      });
      expect(received).toEqual([]);
      expect(events.emitted.map(({ name }) => name)).toEqual(['document.checked']);
    });

    it('tries a call that gets no answer again, as the HTTP connector does', async () => {
      const { connector, events } = connect({ retryCount: 1 });
      drop = 1;

      const response = await connector.do({ operationId: 'getStock', params: { item: 'tea' } });

      expect(response.status).toBe(200);
      expect(received).toHaveLength(2);
      expect(events.emitted.map(({ name }) => name)).toEqual(['document.checked', 'call.retried', 'call.completed']);
      expect(events.emitted[1]?.data).toMatchObject({ operationId: 'getStock', attempt: 1 });
    });

    it('fails for a call that gets no answer, with how often it was tried', async () => {
      const { connector, events } = connect({ baseUrl: await closedUrl(), retryCount: 1 });

      const failure = await failureOf(connector.do({ operationId: 'getStock', params: { item: 'tea' } }));

      expect(failure).toMatchObject({
        code: 'OPENAPI_CALL_FAILED',
        operation: 'getStock',
        attempts: 2,
        message: "OpenApiConnector 'warehouse': the call of getStock failed",
      });
      expect(failure.cause).toBeInstanceOf(HttpConnectorRequestError);
      expect(events.emitted.map(({ name }) => name)).toEqual(['document.checked', 'call.retried', 'call.failed']);
      expect(events.emitted.at(-1)?.data).toMatchObject({ operationId: 'getStock', method: 'GET' });
    });
  });

  describe('telemetry (OBS-003, OBS-011)', () => {
    const traced = (telemetry: RecordingTelemetry, overrides: Partial<OpenApiConnectorConfig> = {}): OpenApiConnector =>
      new OpenApiConnector(
        'warehouse',
        undefined,
        { spec, baseUrl, ...overrides },
        new Events(),
        telemetry.handle('OpenApiConnector', 'warehouse'),
        { source: { file: 'shop.tess', importChain: [], line: 41, column: 2 } },
      );

    it('makes each attempt a client span named for the connector as the script reaches it, with the operation', async () => {
      const telemetry = new RecordingTelemetry();
      await telemetry
        .handle('ConnectorStep', 'stock')
        .span('ConnectorStep(stock)', {}, () =>
          traced(telemetry).do({ operationId: 'getStock', params: { item: 'tea' } }),
        );

      const [step, call] = telemetry.spans;
      expect(call).toEqual(
        expect.objectContaining({
          name: 'OpenApiConnector(@warehouse)',
          kind: 'client',
          parentSpanId: step?.spanId,
          attributes: expect.objectContaining({
            'tessere.component.type': 'OpenApiConnector',
            'tessere.component.id': 'warehouse',
            'tessere.block.type': 'OpenApiConnector',
            'tessere.block.id': 'warehouse',
            'code.file.path': 'shop.tess',
            'code.line.number': 42,
            'http.request.method': 'GET',
            'url.template': '/stock/{item}',
            'tessere.operation.id': 'getStock',
            'http.response.status_code': 200,
          }) as unknown,
        }),
      );
      expect(received[0]?.headers.traceparent).toBe(`00-${call?.traceId ?? ''}-${call?.spanId ?? ''}-01`);
    });

    it('makes a span for each attempt, with the same name', async () => {
      const telemetry = new RecordingTelemetry();
      drop = 1;
      await traced(telemetry, { retryCount: 1 }).do({ operationId: 'getStock', params: { item: 'tea' } });
      expect(telemetry.spans.map(({ name, attributes }) => [name, attributes['http.request.resend_count']])).toEqual([
        ['OpenApiConnector(@warehouse)', undefined],
        ['OpenApiConnector(@warehouse)', 1],
      ]);
    });

    it('captures what each attempt sent and got back, with its values, while the operator captures calls (OBS-014)', async () => {
      const telemetry = new RecordingTelemetry(true, {
        capture: ['calls'],
        when: 'always',
        headers: ['x-filter', 'content-type', 'cookie'],
      });
      await traced(telemetry).do({
        operationId: 'getStock',
        params: { item: 'tea' },
        query: { q: 'green' },
        headers: { 'X-Filter': 'loose' },
        cookies: { session: 's3cr3t' },
      });
      await traced(telemetry).do({
        method: 'POST',
        path: '/stock/{item}/reservations',
        params: { item: 'tea' },
        body: { quantity: 2 },
      });

      const [stock, reservation] = telemetry.spans;
      expect(stock?.attributes).toEqual(
        expect.objectContaining({
          'url.template': '/stock/{item}',
          'url.full': `${baseUrl}/stock/tea?q=green`,
          'http.request.header.x-filter': ['loose'],
          'http.response.header.content-type': ['application/json'],
          'http.response.body.content': '{"quantity":12}',
        }),
      );
      expect(JSON.stringify(stock?.attributes)).not.toContain('s3cr3t');
      expect(reservation?.attributes).toEqual(
        expect.objectContaining({
          'url.full': `${baseUrl}/stock/tea/reservations`,
          'http.request.header.content-type': ['application/json'],
          'http.request.body.content': '{"quantity":2}',
        }),
      );
    });

    it("captures under 'failed' only on an attempt answered with a status of 400 or above", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
      await traced(telemetry).do({ operationId: 'getStock', params: { item: 'tea' } });
      await traced(telemetry).do({ operationId: 'getStock', params: { item: 'none' } });

      const [found, missing] = telemetry.spans;
      expect(found?.attributes).not.toHaveProperty(['http.response.body.content']);
      expect(missing?.attributes['http.response.body.content']).toBe('{"message":"No such item"}');
      expect(telemetry.capturesBuilt).toBe(1);

      const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
      await traced(other).do({ operationId: 'getStock', params: { item: 'tea' } });
      expect(other.captureCalls).toBe(0);
    });

    it('records nothing while telemetry is off', async () => {
      const telemetry = new RecordingTelemetry(false);
      await traced(telemetry).do({ operationId: 'getStock', params: { item: 'tea' } });
      expect(telemetry.spans).toEqual([]);
      expect(telemetry.measurements).toEqual([]);
    });

    it('builds no span attributes while telemetry is off, and gives them while it is on (OBS-006)', async () => {
      const send = jest.spyOn(HttpConnector.prototype, 'do');
      try {
        await traced(new RecordingTelemetry(false)).do({ operationId: 'getStock', params: { item: 'tea' } });
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]?.[1]).not.toHaveProperty('spanAttributes');

        await traced(new RecordingTelemetry()).do({ operationId: 'getStock', params: { item: 'tea' } });
        expect(send.mock.calls[1]?.[1]).toHaveProperty('spanAttributes', { 'tessere.operation.id': 'getStock' });
      } finally {
        send.mockRestore();
      }
    });
  });
});
