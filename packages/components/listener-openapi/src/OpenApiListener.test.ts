import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  ExpressionContext,
  IDebugger,
  IEventEmitter,
  ILogger,
  IResolver,
  ITelemetry,
  ListenerContext,
  Session,
  SourceLocation,
  WorkflowRequest,
} from '@tessere/core';
import { Handler, HttpResponder, WorkflowCall } from '@tessere/listener-http';
import { RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import type { CheckError } from '@tessere/listener-http';
import { OpenApiListener } from './OpenApiListener';
import type { OpenApiListenerConfig } from './OpenApiListener';
import { OpenApiRoute } from './OpenApiRoute';

type LogEntry = { level: string; message: string; event: unknown };

class Logs implements ILogger {
  readonly entries: LogEntry[] = [];
  trace = this.at('trace');
  debug = this.at('debug');
  info = this.at('info');
  warn = this.at('warn');
  error = this.at('error');
  fatal = this.at('fatal');

  private at(level: string) {
    return (message: string, event?: unknown): void => {
      this.entries.push({ level, message, event });
    };
  }
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: unknown }[] = [];

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data });
  }

  named(name: string): unknown[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

// Executions as the runtime starts them, each with the values the
// listener sets on it.
class Executions {
  private readonly storage = new AsyncLocalStorage<{ values: ExecutionValues }>();
  private started = 0;

  readonly execute: ExecutionStarter = (input, fn) => {
    this.started += 1;
    const id = `s${this.started}`;
    const frame = {
      values: { config: {}, ...input.values, session: { id }, workflow: undefined, vars: {} } as ExecutionValues,
    };
    return this.storage.run(frame, async () => {
      const session: Session = { id, ...((await input.session?.resolve(frame.values)) as object | undefined) };
      frame.values = { ...frame.values, session };
      return fn({
        session,
        values: () => frame.values,
        set: (name, value) => {
          frame.values = { ...frame.values, [name]: value };
        },
      });
    });
  };
}

type Read = (context: ExpressionContext) => unknown;

function resolver(read: Read): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

// A resolver that says what it reads, as the builder's do, for a Telemetry value,
// whose mask records one that doesn't say as REDACTED.
function reading(reads: readonly string[], read: Read): IResolver {
  return { ...resolver(read), reads, readsComplete: true };
}

function responder(
  options: { id?: string; statusCode?: number; condition?: Read; headers?: Read; body?: Read } = {},
): HttpResponder {
  const optional = (read: Read | undefined) => (read === undefined ? undefined : resolver(read));
  return new HttpResponder({
    id: options.id,
    condition: optional(options.condition),
    statusCode: options.statusCode,
    headers: optional(options.headers),
    body: optional(options.body),
  });
}

function handler(options: { id?: string; workflow?: string; params?: Read; responders?: HttpResponder[] } = {}) {
  const call =
    options.workflow === undefined
      ? undefined
      : new WorkflowCall(options.workflow, {
          params: options.params === undefined ? undefined : resolver(options.params),
        });
  return new Handler({ id: options.id, workflow: call, responders: options.responders ?? [] });
}

// The document of section 2 of the proposal.
function ordersSpec(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: { title: 'Orders', version: '1.0.0' },
    paths: {
      '/orders': {
        post: {
          operationId: 'createOrder',
          parameters: [
            { name: 'dryRun', in: 'query', schema: { type: 'boolean', default: false } },
            { name: 'x-request-id', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/NewOrder' } } },
          },
          responses: {
            '201': {
              description: 'The order',
              headers: { Location: { required: true, schema: { type: 'string' } } },
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
            },
            '400': {
              description: 'Not valid',
              content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } },
            },
            '401': {
              description: 'No token',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Message' } } },
            },
          },
        },
      },
      '/orders/{order-id}': {
        get: {
          operationId: 'orders.get',
          parameters: [{ name: 'order-id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
          responses: {
            '200': {
              description: 'The order',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
            },
            '404': {
              description: 'None',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Message' } } },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        NewOrder: {
          type: 'object',
          required: ['items', 'delivery'],
          properties: {
            items: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                required: ['sku', 'quantity'],
                properties: { sku: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } },
              },
            },
            delivery: {
              oneOf: [{ $ref: '#/components/schemas/Pickup' }, { $ref: '#/components/schemas/Courier' }],
              discriminator: {
                propertyName: 'method',
                mapping: { pickup: '#/components/schemas/Pickup', courier: '#/components/schemas/Courier' },
              },
            },
          },
        },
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
          properties: { method: { const: 'courier' }, address: { type: 'string', minLength: 5 } },
        },
        Order: {
          type: 'object',
          required: ['id', 'status'],
          properties: { id: { type: 'integer', readOnly: true }, status: { type: 'string' } },
        },
        Problem: {
          type: 'object',
          required: ['title'],
          properties: { title: { type: 'string' }, errors: { type: 'array' } },
        },
        Message: { type: 'object', required: ['message'], properties: { message: { type: 'string' } } },
      },
    },
  };
}

// The routes of section 2: createOrder with its workflow, which gives the
// order, and orders.get, which answers from the request.
function ordersRoutes(): OpenApiRoute[] {
  return [
    new OpenApiRoute('createOrder', undefined, [
      handler({
        id: 'check-token',
        responders: [
          responder({
            condition: ({ request }) =>
              (request as { headers: Record<string, unknown> }).headers.authorization === undefined,
            statusCode: 401,
            body: () => ({ message: 'Unauthorized' }),
          }),
        ],
      }),
      handler({
        workflow: 'create-order',
        params: ({ request }) => {
          const { body, query } = request as { body: unknown; query: Record<string, unknown> };
          return { body, dryRun: query.dryRun };
        },
        responders: [
          responder({
            id: 'created',
            statusCode: 201,
            headers: () => ({ location: '/orders/1' }),
            body: ({ workflow }) => workflow,
          }),
        ],
      }),
    ]),
    new OpenApiRoute('get-order', 'orders.get', [
      handler({
        responders: [
          responder({
            condition: ({ request }) => (request as { params: Record<string, unknown> }).params['order-id'] === 7,
            body: () => ({ id: 7, status: 'open' }),
          }),
          responder({ statusCode: 404, body: () => ({ message: 'No such order' }) }),
        ],
      }),
    ]),
  ];
}

// A part of a document the test changes, which must be there.
function partOf(spec: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  let part: unknown = spec;
  for (const key of keys) {
    part = (part as Record<string, unknown> | undefined)?.[key];
  }
  if (typeof part !== 'object' || part === null) {
    throw new Error(`The document has nothing at ${keys.join('.')}`);
  }
  return part as Record<string, unknown>;
}

const running: OpenApiListener[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((listener) => listener.stop()));
});

type Served = {
  url: string;
  events: Events;
  logs: Logs;
  calls: { id: string; params: WorkflowRequest }[];
  listener: OpenApiListener;
};

function listenerOf(
  spec: unknown,
  routes: OpenApiRoute[],
  options: {
    config?: Partial<OpenApiListenerConfig>;
    responders?: HttpResponder[];
    handlers?: Handler[];
    session?: IResolver;
    traced?: Readonly<Record<string, IResolver>>;
    telemetry?: ITelemetry;
    debug?: IDebugger;
    source?: SourceLocation;
  } = {},
) {
  const logs = new Logs();
  const events = new Events();
  const listener = new OpenApiListener(
    'orders-api',
    { port: 0, host: '127.0.0.1', spec: spec as Record<string, unknown>, ...options.config },
    logs,
    events,
    undefined,
    {
      description: 'The orders API',
      session: options.session,
      traced: options.traced,
      telemetry: options.telemetry,
      debug: options.debug,
      source: options.source,
    },
  );
  listener.setRoutes(routes);
  listener.setHandlers(options.handlers);
  listener.setResponders(options.responders);
  return { listener, logs, events };
}

async function serve(
  spec: unknown,
  routes: OpenApiRoute[],
  options: {
    config?: Partial<OpenApiListenerConfig>;
    responders?: HttpResponder[];
    handlers?: Handler[];
    workflow?: (id: string, params: WorkflowRequest) => unknown;
    session?: IResolver;
    traced?: Readonly<Record<string, IResolver>>;
    telemetry?: ITelemetry;
    debug?: IDebugger;
    source?: SourceLocation;
  } = {},
): Promise<Served> {
  const { listener, logs, events } = listenerOf(spec, routes, options);
  const calls: Served['calls'] = [];
  const workflow = options.workflow ?? (() => ({ id: 1, status: 'open' }));
  const context: ListenerContext = {
    workflowResolver: (id, params) => {
      calls.push({ id, params });
      return Promise.resolve(workflow(id, params) as never);
    },
    config: {},
    execute: new Executions().execute,
  };
  await listener.checkOperations();
  await listener.start(context);
  running.push(listener);
  const started = logs.entries.find(({ message }) => message === 'The OpenAPI listener started');
  const { port } = started?.event as { port: number };
  return { url: `http://127.0.0.1:${port}`, events, logs, calls, listener };
}

const REQUEST_ID = '3b241101-e2bb-4255-8caf-4136c566a962';

function postOrder(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${url}/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': REQUEST_ID, authorization: 'Bearer t', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const ORDER = { items: [{ sku: 'A1', quantity: 2 }], delivery: { method: 'pickup', store: 'Utrecht' } };

describe('a request that matches its operation', () => {
  it('reaches the handlers with its parameters converted, and the defaults of the document', async () => {
    const { url, calls, events } = await serve(ordersSpec(), ordersRoutes());
    const response = await postOrder(url, ORDER);
    expect(response.status).toBe(201);
    expect(response.headers.get('location')).toBe('/orders/1');
    expect(calls).toEqual([{ id: 'create-order', params: { body: ORDER, dryRun: false } }]);
    expect(events.named('request.completed')).toMatchObject([
      { route: 'createOrder', operation: 'createOrder', responder: 'created', statusCode: 201 },
    ]);
  });

  it('reads path parameters by the names the document gives them, converted', async () => {
    const { url } = await serve(ordersSpec(), ordersRoutes());
    const found = await fetch(`${url}/orders/7`);
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ id: 7, status: 'open' });
    expect((await fetch(`${url}/orders/8`)).status).toBe(404);
  });

  it('gives the handlers the operation, the cookies, and the headers it declares, converted', async () => {
    const spec = {
      openapi: '3.0.3',
      info: { title: 'T', version: '1' },
      paths: {
        '/things/{id}': {
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          get: {
            operationId: 'getThing',
            parameters: [
              { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
              { name: 'x-count', in: 'header', schema: { type: 'integer' } },
              { name: 'session', in: 'cookie', schema: { type: 'string' } },
              {
                name: 'filter',
                in: 'query',
                style: 'deepObject',
                schema: { type: 'object', properties: { size: { type: 'integer' } } },
              },
              { name: 'tags', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
              { name: 'limit', in: 'query', schema: { $ref: '#/components/schemas/Limit' } },
            ],
            responses: { '200': { description: 'ok', content: { 'application/json': { schema: {} } } } },
          },
        },
      },
      components: { schemas: { Limit: { type: 'integer', default: 20, nullable: true } } },
    };
    let seen: Record<string, unknown> = {};
    const { url } = await serve(spec, [
      new OpenApiRoute('getThing', undefined, [
        handler({
          responders: [
            responder({
              body: ({ request }) => {
                seen = request as Record<string, unknown>;
                return {};
              },
            }),
          ],
        }),
      ]),
    ]);
    const response = await fetch(`${url}/things/42?filter[size]=3&tags=a&tags=b`, {
      headers: { 'x-count': '5', cookie: 'session=abc; other=x%20y' },
    });
    expect(response.status).toBe(200);
    expect(seen).toMatchObject({
      operation: 'getThing',
      params: { id: 42 },
      query: { filter: { size: 3 }, tags: ['a', 'b'], limit: 20 },
      headers: { 'x-count': 5 },
      cookies: { session: 'abc', other: 'x y' },
    });
  });

  it('reads a text body, and JSON of every media type that says it is JSON', async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/notes': {
          post: {
            operationId: 'addNote',
            requestBody: {
              content: {
                'text/plain': { schema: { type: 'string', maxLength: 5 } },
                'application/*': { schema: { type: 'object', required: ['text'] } },
              },
            },
            responses: { '204': { description: 'ok' } },
          },
        },
      },
    };
    const { url } = await serve(spec, [
      new OpenApiRoute('addNote', undefined, [handler({ responders: [responder({ statusCode: 204 })] })]),
    ]);
    const send = (type: string, body: string) =>
      fetch(`${url}/notes`, { method: 'POST', headers: { 'content-type': type }, body });
    expect((await send('text/plain', 'hi')).status).toBe(204);
    expect((await send('text/plain', 'too long')).status).toBe(400);
    expect((await send('application/merge-patch+json', '{"text":"a"}')).status).toBe(204);
    expect((await send('application/merge-patch+json', '{}')).status).toBe(400);
    // Neither JSON nor text, though the document's range takes it.
    expect((await send('application/xml', '<a/>')).status).toBe(415);
    // A body is optional here.
    expect((await fetch(`${url}/notes`, { method: 'POST' })).status).toBe(204);
  });

  it('serves the paths under the base path', async () => {
    const { url } = await serve(ordersSpec(), ordersRoutes(), { config: { basePath: 'v1/' } });
    expect((await fetch(`${url}/v1/orders/7`)).status).toBe(200);
    expect((await fetch(`${url}/orders/7`)).status).toBe(404);
  });
});

describe('a request that does not match its operation', () => {
  it('is answered with 400 and every error, grouped by the value each is about', async () => {
    const { url, calls, events } = await serve(ordersSpec(), ordersRoutes());
    const response = await fetch(`${url}/orders?dryRun=maybe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
      body: JSON.stringify({
        items: [{ sku: 'A1', quantity: 0 }],
        delivery: { method: 'courier', adress: 'Main St 1' },
      }),
    });
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
    expect(await response.json()).toEqual({
      message: 'Bad Request',
      errors: [
        {
          in: 'query',
          name: 'dryRun',
          path: '',
          pointer: '/dryRun',
          problems: [{ code: 'type', message: 'dryRun must be true or false', expected: 'boolean' }],
        },
        {
          in: 'header',
          name: 'x-request-id',
          path: '',
          pointer: '/x-request-id',
          problems: [{ code: 'required', message: 'x-request-id is required' }],
        },
        {
          in: 'body',
          path: 'items[0].quantity',
          pointer: '/items/0/quantity',
          problems: [{ code: 'minimum', message: 'items[0].quantity must be at least 1', limit: 1 }],
        },
        {
          in: 'body',
          path: 'delivery.address',
          pointer: '/delivery/address',
          problems: [{ code: 'required', message: 'delivery.address is required' }],
        },
        {
          in: 'body',
          path: 'delivery.adress',
          pointer: '/delivery/adress',
          problems: [{ code: 'unknown', message: 'delivery.adress is not a property. Available: method, address' }],
        },
      ],
    });
    expect(events.named('request.rejected')).toMatchObject([
      {
        route: 'createOrder',
        operation: 'createOrder',
        reason: 'validation',
        problems: [
          { in: 'query', name: 'dryRun', path: '', code: 'type' },
          { in: 'header', name: 'x-request-id', code: 'required' },
          { in: 'body', path: 'items[0].quantity', code: 'minimum' },
          { in: 'body', path: 'delivery.address', code: 'required' },
          { in: 'body', path: 'delivery.adress', code: 'unknown' },
        ],
        statusCode: 400,
      },
    ]);
  });

  it('gives a bad-request responder the errors, to turn into its own format', async () => {
    const badRequest = responder({
      id: 'bad-request',
      headers: () => ({ 'content-type': 'application/problem+json' }),
      body: ({ errors }) => ({
        title: 'The request is not valid',
        errors: (errors as CheckError[]).map((error) => ({
          pointer: error.pointer,
          detail: error.problems[0]?.message,
        })),
      }),
    });
    const { url } = await serve(ordersSpec(), ordersRoutes(), { responders: [badRequest] });
    const response = await postOrder(url, { items: [], delivery: { method: 'pickup', store: 'x' } });
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toMatch(/^application\/problem\+json/);
    expect(await response.json()).toEqual({
      title: 'The request is not valid',
      errors: [{ pointer: '/items', detail: 'items must have at least 1 item' }],
    });
  });

  it('is answered with its own 400 and a message that says so, for a body that is not valid JSON', async () => {
    const badRequest = responder({ id: 'bad-request', body: () => ({ replaced: true }) });
    const { url, events, calls } = await serve(ordersSpec(), ordersRoutes(), { responders: [badRequest] });
    const response = await postOrder(url, '{"items": [],}');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Malformed request body' });
    expect(calls).toEqual([]);
    expect(events.named('request.malformed')).toMatchObject([{ statusCode: 400 }]);
  });

  it("is answered with the HTTP listener's own 400, which bad-request replaces, for a path with a bad percent escape", async () => {
    const { url, events, calls } = await serve(ordersSpec(), ordersRoutes());
    const response = await fetch(`${url}/orders/%zz`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Bad Request' });
    expect(calls).toEqual([]);
    expect(events.named('request.malformed')).toMatchObject([{ method: 'GET', path: '/orders/%zz', statusCode: 400 }]);

    const badRequest = responder({ id: 'bad-request', body: () => ({ replaced: true }) });
    const replaced = await serve(ordersSpec(), ordersRoutes(), { responders: [badRequest] });
    const answer = await fetch(`${replaced.url}/orders/%zz`);
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ replaced: true });
    expect(replaced.events.named('request.malformed')).toMatchObject([{ responder: 'bad-request', statusCode: 400 }]);
  });

  it('answers parameters a workflow rejects with 500, a mistake in the script, which bad-request does not replace', async () => {
    const badRequest = responder({ id: 'bad-request', body: () => ({ title: 'The request is not valid' }) });
    const { url, events } = await serve(ordersSpec(), ordersRoutes(), {
      responders: [badRequest],
      config: { checkResponses: false },
      workflow: () => {
        throw new WorkflowParamsError('create-order', [{ path: 'body', code: 'type', message: 'body is wrong' }]);
      },
    });
    const response = await postOrder(url, ORDER);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.named('request.rejected')).toEqual([]);
    expect(events.named('request.failed')).toMatchObject([
      {
        operation: 'createOrder',
        reason: 'parameters',
        problems: [{ path: 'body', code: 'type', message: 'body is wrong' }],
        statusCode: 500,
      },
    ]);
  });

  it('is answered with 415 for a media type its operation does not take', async () => {
    const { url } = await serve(ordersSpec(), ordersRoutes());
    const response = await postOrder(url, '<order/>', { 'content-type': 'application/xml' });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({
      message: 'Unsupported Media Type',
      errors: [
        {
          in: 'header',
          name: 'content-type',
          path: '',
          pointer: '/content-type',
          problems: [
            {
              code: 'contentType',
              message: 'content-type must be one of application/json',
              allowed: ['application/json'],
            },
          ],
        },
      ],
    });
  });

  it("is answered with 415 for a media type its operation documents and the listener can't read", async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/files': {
          post: {
            operationId: 'upload',
            requestBody: { content: { 'multipart/form-data': {}, 'application/json': {} } },
            responses: { '204': { description: 'ok' } },
          },
        },
      },
    };
    const { url } = await serve(spec, [
      new OpenApiRoute('upload', undefined, [handler({ responders: [responder({ statusCode: 204 })] })]),
    ]);
    const form = new FormData();
    form.append('file', 'x');
    const response = await fetch(`${url}/files`, { method: 'POST', body: form });
    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({
      errors: [
        {
          in: 'header',
          name: 'content-type',
          problems: [
            {
              code: 'contentType',
              message: "content-type multipart/form-data isn't supported: content-type must be one of application/json",
              allowed: ['application/json'],
            },
          ],
        },
      ],
    });
  });

  it('is answered with 400 without the body its operation requires', async () => {
    const { url } = await serve(ordersSpec(), ordersRoutes());
    const response = await fetch(`${url}/orders`, { method: 'POST', headers: { 'x-request-id': REQUEST_ID } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      errors: [
        { in: 'body', path: '', pointer: '', problems: [{ code: 'required', message: 'The body is required' }] },
      ],
    });
  });

  it('is answered with 400 for a path parameter that is not of its type', async () => {
    const { url } = await serve(ordersSpec(), ordersRoutes());
    const response = await fetch(`${url}/orders/zero`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      errors: [
        { in: 'path', name: 'order-id', pointer: '/order-id', problems: [{ code: 'type', expected: 'integer' }] },
      ],
    });
  });

  it('does not require a property that is read-only in a request', async () => {
    const spec = ordersSpec();
    const post = partOf(spec, 'paths', '/orders', 'post');
    post.requestBody = {
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
    };
    const { url } = await serve(spec, ordersRoutes());
    expect((await postOrder(url, { status: 'new' })).status).toBe(201);
  });
});

describe('an operation that no route implements', () => {
  it('is answered with 501, which a not-implemented responder replaces, and is a warning when the service starts', async () => {
    const { url, events } = await serve(ordersSpec(), ordersRoutes().slice(1), {
      responders: [responder({ id: 'not-implemented', body: () => ({ later: true }) })],
    });
    const response = await postOrder(url, ORDER);
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ later: true });
    expect(events.named('operation.unimplemented')).toEqual([{ operation: 'createOrder' }]);
    expect(events.named('operations.checked')).toEqual([{ operations: 2, routes: 1, unimplemented: 1 }]);
    expect(events.named('request.unmatched')).toMatchObject([{ operation: 'createOrder', statusCode: 501 }]);
  });

  it('is named by its method and path when it has no operationId', async () => {
    const spec = ordersSpec();
    delete partOf(spec, 'paths', '/orders', 'post').operationId;
    const { url, events } = await serve(spec, ordersRoutes().slice(1));
    expect((await postOrder(url, ORDER)).status).toBe(501);
    expect(events.named('operation.unimplemented')).toEqual([{ method: 'POST', path: '/orders' }]);
  });
});

describe('when the service starts', () => {
  it('stops it for a route whose operation the document does not have, or that two routes implement', async () => {
    const routes = [
      ...ordersRoutes(),
      new OpenApiRoute('createOrdr', undefined, []),
      new OpenApiRoute('again', 'createOrder', []),
    ];
    const { listener } = listenerOf(ordersSpec(), routes);
    await expect(listener.checkOperations()).rejects.toThrow(
      [
        "The OpenAPI listener 'orders-api' can't start:",
        "- The route 'createOrdr' implements the operation 'createOrdr', which the document doesn't have. Available: createOrder, orders.get",
        "- The routes 'createOrder' and 'again' both implement the operation 'createOrder'",
      ].join('\n'),
    );
  });

  it("stops it for a responder whose status the operation doesn't document", async () => {
    const routes = ordersRoutes();
    routes[1] = new OpenApiRoute('get-order', 'orders.get', [
      handler({ responders: [responder({ statusCode: 409 }), responder({ id: 'gone', statusCode: 410 })] }),
    ]);
    const { listener } = listenerOf(ordersSpec(), routes);
    await expect(listener.checkOperations()).rejects.toThrow(
      [
        "- The route 'get-order' gives 409, by the 1st responder of the 1st handler, which its operation doesn't document. It documents: 200, 404",
        "- The route 'get-order' gives 410, by responder 'gone', which its operation doesn't document. It documents: 200, 404",
      ].join('\n'),
    );
  });

  it('accepts a status the document gives by a range or a default', async () => {
    const spec = ordersSpec();
    partOf(spec, 'paths', '/orders/{order-id}', 'get').responses = {
      '2XX': { description: 'ok' },
      default: { description: 'other' },
    };
    const routes = ordersRoutes();
    routes[1] = new OpenApiRoute('get-order', 'orders.get', [
      handler({ responders: [responder({ statusCode: 204 }), responder({ statusCode: 418 })] }),
    ]);
    const { listener } = listenerOf(spec, routes, { config: { checkResponses: false } });
    await expect(listener.checkOperations()).resolves.toBeUndefined();
  });

  it('warns of a documented response that nothing gives, or that only the listener gives without the body of the document', async () => {
    const routes = ordersRoutes();
    routes[1] = new OpenApiRoute('get-order', 'orders.get', [
      handler({ responders: [responder({ body: () => ({}) })] }),
    ]);
    const { listener, events } = listenerOf(ordersSpec(), routes);
    await listener.checkOperations();
    expect(events.named('response.unanswered')).toEqual([
      { route: 'createOrder', operation: 'createOrder', status: '400', builtIn: true, responder: 'bad-request' },
      { route: 'get-order', operation: 'orders.get', status: '404' },
    ]);
    const replaced = listenerOf(ordersSpec(), ordersRoutes(), { responders: [responder({ id: 'bad-request' })] });
    await replaced.listener.checkOperations();
    expect(replaced.events.named('response.unanswered')).toEqual([]);
  });

  it("warns of operations whose method or body it doesn't serve yet, and refuses a route for one", async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/files': {
          head: { operationId: 'checkFiles', responses: { '200': { description: 'ok' } } },
          post: {
            operationId: 'upload',
            requestBody: { content: { 'multipart/form-data': {}, 'application/json': {} } },
            responses: { '201': { description: 'ok' } },
          },
        },
      },
    };
    const { listener, events } = listenerOf(spec, []);
    await listener.checkOperations();
    expect(events.named('operation.unsupported')).toEqual([
      { operation: 'upload', method: 'POST', path: '/files', mediaTypes: ['multipart/form-data'] },
      { operation: 'checkFiles', method: 'HEAD', path: '/files' },
    ]);
    const head = listenerOf(spec, [new OpenApiRoute('checkFiles', undefined, [])]);
    await expect(head.listener.checkOperations()).rejects.toThrow(
      "The OpenAPI listener 'orders-api' can't start: The route 'checkFiles' implements the operation 'checkFiles', whose method, HEAD, the listener doesn't serve yet",
    );
  });

  it("stops it for a document it can't serve", async () => {
    const { listener } = listenerOf({ swagger: '2.0' }, []);
    await expect(listener.checkOperations()).rejects.toThrow(
      "The OpenAPI listener 'orders-api' can't start: Swagger 2.0 isn't supported: convert the document to OpenAPI 3.0 or 3.1",
    );
  });

  it("stops it for a schema that can't be compiled", async () => {
    const spec = ordersSpec();
    partOf(spec, 'components', 'schemas', 'Message').properties = { message: { type: 'string', pattern: '(' } };
    const { listener } = listenerOf(spec, ordersRoutes());
    await expect(listener.checkOperations()).rejects.toThrow(
      /The operation 'createOrder' can't be served: The schema at .* can't be compiled/,
    );
  });

  it('checks the document when it starts, if it was not checked before, and describes itself', async () => {
    const { listener } = listenerOf(ordersSpec(), ordersRoutes());
    expect([listener.getId(), listener.getDescription(), listener.getType()]).toEqual([
      'orders-api',
      'The orders API',
      'OpenApiListener',
    ]);
    expect(listener.getConfig()).toMatchObject({ port: 0 });
    expect(listener.getRoutes().map((route) => route.getId())).toEqual(['createOrder', 'get-order']);
    await listener.stop();
    await listener.start({
      workflowResolver: () => Promise.resolve({}),
      config: {},
      execute: new Executions().execute,
    });
    running.push(listener);
  });
});

describe('the responses responders give', () => {
  it('are sent when they match the document', async () => {
    const { url } = await serve(ordersSpec(), ordersRoutes());
    expect((await postOrder(url, ORDER, { authorization: '' })).status).toBe(201);
    const unauthorized = await fetch(`${url}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': REQUEST_ID },
      body: JSON.stringify(ORDER),
    });
    expect(unauthorized.status).toBe(401);
  });

  it("are answered with 500 instead when they don't, as a fault of the script", async () => {
    const { url, events } = await serve(ordersSpec(), ordersRoutes(), { workflow: () => ({ id: 'one' }) });
    const response = await postOrder(url, ORDER);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.named('response.invalid')).toMatchObject([
      {
        route: 'createOrder',
        operation: 'createOrder',
        responder: 'created',
        status: 201,
        problems: [
          { in: 'body', path: 'id', code: 'type', message: 'id must be an integer' },
          { in: 'body', path: 'status', code: 'required', message: 'status is required' },
        ],
        statusCode: 500,
      },
    ]);
  });

  it('must have the headers the document requires, of their types', async () => {
    const spec = ordersSpec();
    partOf(spec, 'paths', '/orders', 'post', 'responses', '201').headers = {
      Location: { required: true, schema: { type: 'string' } },
      'X-Count': { schema: { type: 'integer' } },
    };
    const routes = ordersRoutes();
    routes[0] = new OpenApiRoute('createOrder', undefined, [
      handler({
        responders: [
          responder({ statusCode: 201, headers: () => ({ 'x-count': 'many' }), body: () => ({ id: 1, status: 'a' }) }),
        ],
      }),
    ]);
    const { url, events } = await serve(spec, routes);
    expect((await postOrder(url, ORDER)).status).toBe(500);
    expect(events.named('response.invalid')).toMatchObject([
      {
        problems: [
          { in: 'header', name: 'Location', code: 'required', message: 'Location is required' },
          { in: 'header', name: 'X-Count', code: 'type', message: 'X-Count must be an integer' },
        ],
      },
    ]);
  });

  it('must be of a media type the document has, and have a body where it has one, and none where it has none', async () => {
    const spec = ordersSpec();
    partOf(spec, 'paths', '/orders/{order-id}', 'get').responses = {
      '200': { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } },
      '404': { description: 'none' },
    };
    const routes = ordersRoutes();
    routes[1] = new OpenApiRoute('get-order', 'orders.get', [
      handler({
        responders: [
          responder({
            condition: ({ request }) => (request as { params: Record<string, number> }).params['order-id'] === 1,
            body: () => 'text',
          }),
          responder({
            condition: ({ request }) => (request as { params: Record<string, number> }).params['order-id'] === 2,
          }),
          responder({
            condition: ({ request }) => (request as { params: Record<string, number> }).params['order-id'] === 3,
            headers: () => ({ 'content-type': 'application/json' }),
            body: () => '{"a":1}',
          }),
          responder({
            condition: ({ request }) => (request as { params: Record<string, number> }).params['order-id'] === 4,
            headers: () => ({ 'content-type': 'application/json' }),
            body: () => 'not json',
          }),
          responder({ statusCode: 404, body: () => ({ message: 'none' }) }),
        ],
      }),
    ]);
    const { url, events } = await serve(spec, routes);
    const statuses = await Promise.all([1, 2, 3, 4, 5].map(async (id) => (await fetch(`${url}/orders/${id}`)).status));
    expect(statuses).toEqual([500, 500, 200, 500, 500]);
    const problems = events
      .named('response.invalid')
      .map((data) => (data as { problems: { code: string; message: string }[] }).problems[0]?.message);
    expect(problems.sort()).toEqual(
      [
        'The body is required',
        'The body must be JSON',
        'The response has no body in the document',
        'content-type must be one of application/json',
      ].sort(),
    );
  });

  it('are not checked with checkResponses off', async () => {
    const { url } = await serve(ordersSpec(), ordersRoutes(), {
      config: { checkResponses: false },
      workflow: () => ({ id: 'one' }),
    });
    expect((await postOrder(url, ORDER)).status).toBe(201);
  });

  it("are checked where a responder replaces the listener's own, only when the operation documents its status", async () => {
    const badRequest = responder({ id: 'bad-request', body: () => ({ wrong: true }) });
    const { url, events } = await serve(ordersSpec(), ordersRoutes(), { responders: [badRequest] });
    // createOrder documents 400 as a Problem, which this isn't.
    expect((await postOrder(url, { items: [] })).status).toBe(500);
    expect(events.named('response.invalid')).toMatchObject([{ responder: 'bad-request', status: 400 }]);
    // orders.get documents no 400, so its 400 isn't checked.
    expect((await fetch(`${url}/orders/zero`)).status).toBe(400);
  });

  it("are not checked against default where a responder replaces the listener's own, but are where a route's gives it", async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'Items', version: '1.0.0' },
      paths: {
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
            responses: {
              '200': { description: 'The item', content: { 'application/json': { schema: { type: 'object' } } } },
              default: {
                description: 'An error',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['code'],
                      properties: { code: { type: 'integer' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const routes = [
      new OpenApiRoute('getItem', undefined, [
        handler({
          responders: [
            responder({
              condition: ({ request }) => (request as { params: Record<string, number> }).params.id === 9,
              statusCode: 404,
              body: () => ({ message: 'No such item' }),
            }),
            responder({ body: () => ({ id: 1 }) }),
          ],
        }),
      ]),
    ];
    const badRequest = responder({ id: 'bad-request', body: () => ({ message: 'Not valid' }) });
    const { url, events } = await serve(spec, routes, { responders: [badRequest] });
    // The operation documents no 400, only default, whose body this isn't:
    // the replacement is sent as written.
    const refused = await fetch(`${url}/items/one`);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ message: 'Not valid' });
    // A route's responder for a status only default covers is checked against it.
    expect((await fetch(`${url}/items/9`)).status).toBe(500);
    expect(events.named('response.invalid')).toMatchObject([{ status: 404 }]);
  });

  it("are checked against a range where a responder replaces the listener's own", async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'Items', version: '1.0.0' },
      paths: {
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
            responses: {
              '200': { description: 'The item', content: { 'application/json': { schema: { type: 'object' } } } },
              '4XX': {
                description: 'An error',
                content: {
                  'application/json': {
                    schema: { type: 'object', required: ['code'], properties: { code: { type: 'integer' } } },
                  },
                },
              },
            },
          },
        },
      },
    };
    const routes = [
      new OpenApiRoute('getItem', undefined, [handler({ responders: [responder({ body: () => ({ id: 1 }) })] })]),
    ];
    const badRequest = responder({ id: 'bad-request', body: () => ({ message: 'Not valid' }) });
    const { url, events } = await serve(spec, routes, { responders: [badRequest] });
    // 4XX covers the 400, and this body isn't what it says.
    expect((await fetch(`${url}/items/one`)).status).toBe(500);
    expect(events.named('response.invalid')).toMatchObject([{ responder: 'bad-request', status: 400 }]);
  });

  it("are checked against a range where a responder replaces the listener's own", async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'Items', version: '1.0.0' },
      paths: {
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
            responses: {
              '200': { description: 'The item', content: { 'application/json': { schema: { type: 'object' } } } },
              '4XX': {
                description: 'An error',
                content: {
                  'application/json': {
                    schema: { type: 'object', required: ['code'], properties: { code: { type: 'integer' } } },
                  },
                },
              },
            },
          },
        },
      },
    };
    const routes = [
      new OpenApiRoute('getItem', undefined, [handler({ responders: [responder({ body: () => ({ id: 1 }) })] })]),
    ];
    const badRequest = responder({ id: 'bad-request', body: () => ({ message: 'Not valid' }) });
    const { url, events } = await serve(spec, routes, { responders: [badRequest] });
    // 4XX covers the 400, and this body isn't what it says.
    expect((await fetch(`${url}/items/one`)).status).toBe(500);
    expect(events.named('response.invalid')).toMatchObject([{ responder: 'bad-request', status: 400 }]);
  });
});

describe('a request it is given to handle (inject)', () => {
  it('is checked against the document, without listening, as a request on a socket is', async () => {
    const { listener } = listenerOf(ordersSpec(), ordersRoutes());
    const calls: { id: string; params: WorkflowRequest }[] = [];
    const context: ListenerContext = {
      workflowResolver: (id, params) => {
        calls.push({ id, params });
        return Promise.resolve({ id: 1, status: 'open' } as never);
      },
      config: {},
      execute: new Executions().execute,
    };
    const headers = { 'x-request-id': REQUEST_ID, authorization: 'Bearer t' };
    const created = await listener.inject(context, { method: 'POST', path: '/orders', headers, body: ORDER });
    expect(created).toMatchObject({ statusCode: 201, headers: { location: '/orders/1' } });
    expect(calls).toEqual([{ id: 'create-order', params: { body: ORDER, dryRun: false } }]);

    const refused = await listener.inject(context, { method: 'POST', path: '/orders', headers, body: { items: [] } });
    expect(refused.statusCode).toBe(400);
    expect(calls).toHaveLength(1);
  });
});

describe('telemetry (OBS-003, OBS-011)', () => {
  const at = (line: number): SourceLocation => ({ file: 'index.tess', importChain: [], line, column: 3 });

  // Each span, in the order they started, with the name of its parent, and
  // how it failed, if it did.
  function tree(telemetry: RecordingTelemetry): [string, string | undefined, unknown][] {
    return telemetry.spans.map((span) => [
      span.name,
      telemetry.spans.find(({ spanId }) => spanId === span.parentSpanId)?.name,
      span.failure,
    ]);
  }

  it('handles a request in a server span named for the OpenAPI listener, with the spans of its route, handlers and responders', async () => {
    const telemetry = new RecordingTelemetry();
    const routes = ordersRoutes().map(
      (route) => new OpenApiRoute(route.getId(), route.getOperation(), route.getHandlers(), at(8)),
    );
    const { url } = await serve(ordersSpec(), routes, {
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
      source: at(2),
    });
    expect((await postOrder(url, ORDER)).status).toBe(201);

    expect(telemetry.spans[0]).toEqual(
      expect.objectContaining({
        name: 'OpenApiListener(orders-api)',
        kind: 'server',
        attributes: expect.objectContaining({
          'tessere.component.type': 'OpenApiListener',
          'tessere.block.type': 'OpenApiListener',
          'tessere.block.id': 'orders-api',
          'code.file.path': 'index.tess',
          'code.line.number': 3,
          'http.request.method': 'POST',
          'http.route': '/orders',
          'tessere.route.id': 'createOrder',
          'tessere.operation.id': 'createOrder',
          'http.response.status_code': 201,
        }) as unknown,
      }),
    );
    expect(tree(telemetry)).toEqual([
      ['OpenApiListener(orders-api)', undefined, undefined],
      ['Route(createOrder)', 'OpenApiListener(orders-api)', undefined],
      ['Handler(check-token)', 'Route(createOrder)', undefined],
      ['Responder', 'Handler(check-token)', undefined],
      ['Handler', 'Route(createOrder)', undefined],
      ['Responder(created)', 'Handler', undefined],
    ]);
    expect(telemetry.named('Route(createOrder)')[0]?.attributes).toMatchObject({
      'tessere.block.type': 'Route',
      'tessere.block.id': 'createOrder',
      'code.line.number': 9,
    });
    expect(telemetry.named('Responder')[0]?.attributes).toMatchObject({ 'tessere.condition': false });
  });

  it('names a listener-level handler that a route reaches through an alias with its @', async () => {
    const telemetry = new RecordingTelemetry();
    const lookup = handler({ id: 'lookup', responders: [responder({ body: () => ({ id: 7, status: 'open' }) })] });
    const { url } = await serve(ordersSpec(), [new OpenApiRoute('get-order', 'orders.get', [lookup])], {
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
      handlers: [lookup],
    });
    expect((await fetch(`${url}/orders/7`)).status).toBe(200);
    expect(tree(telemetry)).toEqual([
      ['OpenApiListener(orders-api)', undefined, undefined],
      ['Route(get-order)', 'OpenApiListener(orders-api)', undefined],
      ['Handler(@lookup)', 'Route(get-order)', undefined],
      ['Responder', 'Handler(@lookup)', undefined],
    ]);
  });

  it("has a span for the responders that replace the listener's own responses, but none of a route for an operation the script doesn't implement", async () => {
    const telemetry = new RecordingTelemetry();
    const routes = [
      new OpenApiRoute('get-order', 'orders.get', [
        handler({ responders: [responder({ body: () => ({ id: 7, status: 'open' }) })] }),
      ]),
    ];
    const { url } = await serve(ordersSpec(), routes, {
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
      responders: [
        responder({ id: 'not-implemented', statusCode: 501, body: () => ({ message: 'Later' }) }),
        responder({ id: 'bad-request', body: () => ({ message: 'Bad' }) }),
      ],
    });
    // The route the listener makes for createOrder is no block of the script.
    expect((await postOrder(url, ORDER)).status).toBe(501);
    // The document's check refuses the request, in its route.
    expect((await fetch(`${url}/orders/0`)).status).toBe(400);
    expect(tree(telemetry)).toEqual([
      ['OpenApiListener(orders-api)', undefined, { type: '501' }],
      ['Responder(not-implemented)', 'OpenApiListener(orders-api)', undefined],
      ['OpenApiListener(orders-api)', undefined, undefined],
      ['Route(get-order)', 'OpenApiListener(orders-api)', undefined],
      ['Responder(bad-request)', 'Route(get-order)', undefined],
    ]);
  });

  it('fails the span of a route whose response the document refuses, with a 500 the listener gives in it', async () => {
    const telemetry = new RecordingTelemetry();
    const routes = [
      new OpenApiRoute('get-order', 'orders.get', [handler({ responders: [responder({ body: () => ({ id: 7 }) })] })]),
    ];
    const { url } = await serve(ordersSpec(), routes, {
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
      responders: [responder({ id: 'internal-server-error', body: () => ({ message: 'Sorry' }) })],
    });
    expect((await fetch(`${url}/orders/7`)).status).toBe(500);
    expect(tree(telemetry)).toEqual([
      ['OpenApiListener(orders-api)', undefined, { type: '500' }],
      ['Route(get-order)', 'OpenApiListener(orders-api)', { type: '500' }],
      ['Handler', 'Route(get-order)', undefined],
      ['Responder', 'Handler', undefined],
      ['Responder(internal-server-error)', 'Route(get-order)', undefined],
    ]);
  });
});

describe('the session on spans (LSN-011)', () => {
  it("gives the span the session's id, and leaves its values to the provider (OBS-017)", async () => {
    const telemetry = new RecordingTelemetry();
    const session = resolver(({ request }) => ({
      correlationId: (request as { headers: Record<string, string> }).headers['x-correlation-id'],
      customer: 'Ada',
    }));
    const { url } = await serve(ordersSpec(), ordersRoutes(), {
      session,
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
    });
    expect((await postOrder(url, ORDER, { 'x-correlation-id': 'c-1' })).status).toBe(201);

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1' });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.correlationId']);
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
  });
});

describe('detail in traces (OBS-012 to OBS-014)', () => {
  it("captures what a request that the document refuses received and answered, under 'failed', and nothing of one it answers with a 2xx", async () => {
    const telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      headers: ['x-request-id', 'authorization'],
    });
    const { url } = await serve(ordersSpec(), ordersRoutes(), {
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
    });
    expect((await postOrder(url, { items: [] })).status).toBe(400);
    expect((await postOrder(url, ORDER)).status).toBe(201);

    const [refused, created] = telemetry.named('OpenApiListener(orders-api)');
    expect(refused?.failure).toBeUndefined();
    expect(refused?.refused).toBe(true);
    expect(refused?.attributes).toMatchObject({
      'http.request.header.x-request-id': [REQUEST_ID],
      'http.request.body.content': '{"items":[]}',
      'http.response.body.content': expect.stringContaining('"errors"') as unknown,
    });
    expect(JSON.stringify(refused?.attributes)).not.toContain('Bearer');
    expect(created?.refused).toBe(false);
    expect(created?.attributes).not.toHaveProperty(['http.request.body.content']);
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it("captures a 4xx that a route's responder gives, with the query redacted, and marks its route's span refused", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: 'all' });
    const { url } = await serve(ordersSpec(), ordersRoutes(), {
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
    });
    expect((await fetch(`${url}/orders/8?access_token=t&verbose=1`)).status).toBe(404);

    expect(telemetry.named('Route(get-order)')[0]?.refused).toBe(true);
    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'url.query': 'access_token=REDACTED&verbose=1',
      'http.response.body.content': '{"message":"No such order"}',
    });
  });

  it("puts the values of the listener's Telemetry and of a route's on their spans, the route's from the request as the document's check gives it", async () => {
    const telemetry = new RecordingTelemetry();
    const [, getOrder] = ordersRoutes();
    const routes = [
      new OpenApiRoute('get-order', 'orders.get', getOrder?.getHandlers() ?? [], undefined, {
        order: reading(
          ['request.params.order-id'],
          ({ request }) => (request as { params: Record<string, unknown> }).params['order-id'],
        ),
      }),
    ];
    const { url, events } = await serve(ordersSpec(), routes, {
      session: resolver(() => ({ requestId: 'r-1' })),
      traced: {
        requestId: reading(['session.requestId'], ({ session }) => (session as { requestId: string }).requestId),
        path: reading(['request.path'], ({ request }) => (request as { path: string }).path),
      },
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
    });
    expect((await fetch(`${url}/orders/7`)).status).toBe(200);

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.telemetry.requestId': 'r-1',
      'tessere.telemetry.path': '/orders/7',
    });
    // The document's check converts the path parameter to its integer.
    expect(telemetry.named('Route(get-order)')[0]?.attributes).toMatchObject({ 'tessere.telemetry.order': 7 });
    expect(events.emitted.map(({ name }) => name)).not.toContain('telemetry.failed');
  });

  it("records a route's value that reads a cookie, or all of them, which the document's check parsed, as REDACTED", async () => {
    const telemetry = new RecordingTelemetry();
    const [, getOrder] = ordersRoutes();
    const cookies = ({ request }: ExpressionContext) => (request as { cookies: Record<string, unknown> }).cookies;
    const routes = [
      new OpenApiRoute('get-order', 'orders.get', getOrder?.getHandlers() ?? [], undefined, {
        sid: reading(['request.cookies.session'], (context) => cookies(context).session),
        all: reading(['request.cookies'], cookies),
        order: reading(
          ['request.params.order-id'],
          ({ request }) => (request as { params: Record<string, unknown> }).params['order-id'],
        ),
      }),
    ];
    const { url } = await serve(ordersSpec(), routes, { telemetry: telemetry.handle('OpenApiListener', 'orders-api') });
    expect((await fetch(`${url}/orders/7`, { headers: { cookie: 'session=s3cret' } })).status).toBe(200);

    expect(telemetry.named('Route(get-order)')[0]?.attributes).toMatchObject({
      'tessere.telemetry.sid': 'REDACTED',
      'tessere.telemetry.all': 'REDACTED',
      'tessere.telemetry.order': 7,
    });
    expect(JSON.stringify(telemetry.spans)).not.toContain('s3cret');
  });

  it("records a query parameter that holds credentials, or all of the query, or what a value can't tell it reads, as REDACTED", async () => {
    const telemetry = new RecordingTelemetry();
    const query = ({ request }: ExpressionContext) => (request as { query: Record<string, unknown> }).query;
    const { url } = await serve(ordersSpec(), ordersRoutes(), {
      traced: {
        token: reading(['request.query.API_KEY'], (context) => query(context).api_key),
        all: reading(['request.query'], query),
        section: { ...reading(['config'], (context) => query(context).api_key), readsComplete: false },
        verbose: reading(['request.query.verbose'], (context) => query(context).verbose),
      },
      telemetry: telemetry.handle('OpenApiListener', 'orders-api'),
    });
    await fetch(`${url}/orders/7?api_key=s3cret&verbose=1`);

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.telemetry.token': 'REDACTED',
      'tessere.telemetry.all': 'REDACTED',
      'tessere.telemetry.section': 'REDACTED',
      'tessere.telemetry.verbose': '1',
    });
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });

  it("reports the HTTP listener's points of each request, at the routes of the script, once the document's check accepts it", async () => {
    const recording = new RecordingDebugger();
    const routes = [
      new OpenApiRoute(
        'get-order',
        'orders.get',
        [handler({ responders: [responder({ body: () => ({ id: 7, status: 'open' }) })] })],
        at(3),
      ),
    ];
    const { url } = await serve(ordersSpec(), routes, { debug: recording.handle('OpenApiListener', 'orders-api') });
    expect((await fetch(`${url}/orders/7`)).status).toBe(200);
    // A request the check refuses has a reply only, which exposes the check's errors.
    expect((await fetch(`${url}/orders/0`)).status).toBe(400);
    // An operation the script doesn't implement is answered by the listener, at no place.
    expect((await postOrder(url, ORDER)).status).toBe(501);

    expect(recording.frames).toMatchObject([
      { name: 'Route(get-order)', source: at(3), threadName: 'GET /orders/7' },
      { name: 'Route(get-order)', source: at(3), threadName: 'GET /orders/0' },
      { name: 'Route(createOrder)', source: undefined, threadName: 'POST /orders' },
    ]);
    expect(recording.trace()).toEqual([
      'event Route(get-order)',
      'reply Route(get-order)',
      'reply Route(get-order)',
      'reply Route(createOrder)',
    ]);
    // The request as the handlers read it: by the document's names, converted.
    const [event] = recording.named('event');
    expect(event?.source).toEqual(at(3));
    expect(event?.values).toMatchObject({ request: { params: { 'order-id': 7 }, operation: 'orders.get' } });
    const [found, refused, unimplemented] = recording.named('reply');
    expect(found?.values).toMatchObject({ response: { statusCode: 200 } });
    expect(refused).toMatchObject({ source: at(3), values: { response: { statusCode: 400 } } });
    expect(refused?.values.errors).toMatchObject([{ in: 'path', name: 'order-id' }]);
    expect(unimplemented).toMatchObject({ source: undefined, values: { response: { statusCode: 501 } } });
  });
});
