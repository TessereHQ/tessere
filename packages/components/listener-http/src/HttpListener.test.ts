import { afterEach, describe, expect, it } from '@jest/globals';
import type {
  Config,
  ExpressionContext,
  ILogger,
  IResolver,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { WorkflowParamsError } from '@tessere/core';
import type { HttpRequest, IHandler, IValidator } from './Http';
import { HttpListener } from './HttpListener';
import { HttpResponder } from './HttpResponder';
import { Route } from './Route';
import type { HttpMethod } from './Route';

type LogEntry = {
  level: string;
  message: string;
  event: unknown;
};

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

type Read = (context: ExpressionContext) => unknown;

function resolver(read: Read): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

function handler(workflowId: string, params: Read): IHandler {
  return {
    getWorkflowId: () => workflowId,
    getParams: (context) => Promise.resolve(params(context) as WorkflowRequest),
  };
}

function validator(valid: boolean): IValidator {
  return { validate: () => Promise.resolve(valid) };
}

function responder(
  id: string,
  options: {
    condition?: Read;
    statusCode?: number;
    headers?: Read;
    body?: Read;
  } = {},
): HttpResponder {
  const optional = (read: Read | undefined) =>
    read === undefined ? undefined : resolver(read);
  return new HttpResponder(
    id,
    optional(options.condition),
    options.statusCode,
    optional(options.headers),
    optional(options.body),
  );
}

function route(
  options: {
    method?: HttpMethod;
    path?: string;
    validators?: IValidator[];
    handler?: IHandler;
    responders?: HttpResponder[];
  } = {},
): Route {
  return new Route(
    'my-route',
    options.method ?? 'POST',
    options.path ?? '/things',
    options.validators,
    options.handler ?? handler('my-workflow', () => ({})),
    options.responders ?? [responder('ok', { body: () => ({ done: true }) })],
  );
}

type Calls = {
  workflows: { id: string; params: WorkflowRequest }[];
};

const running: HttpListener[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((listener) => listener.stop()));
});

async function serve(
  routes: Route[],
  workflow: (params: WorkflowRequest) => unknown = () => ({}),
  options: { config?: Config; drainTimeout?: number; port?: number } = {},
): Promise<{
  url: string;
  port: number;
  logs: Logs;
  calls: Calls;
  listener: HttpListener;
}> {
  const logs = new Logs();
  const calls: Calls = { workflows: [] };
  const listener = new HttpListener(
    'my-listener',
    undefined,
    {
      port: options.port ?? 0,
      host: '127.0.0.1',
      drainTimeout: options.drainTimeout,
    },
    logs,
  );
  listener.setRoutes(routes);
  const resolveWorkflow: WorkflowResolver = async (id, params) => {
    calls.workflows.push({ id, params });
    return await workflow(params);
  };
  await listener.start(resolveWorkflow, options.config ?? {});
  running.push(listener);
  const started = logs.entries.find(
    ({ message }) => message === 'The HTTP listener started',
  );
  const { port } = started?.event as { port: number };
  return { url: `http://127.0.0.1:${port}`, port, logs, calls, listener };
}

function post(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('a request that matches a route', () => {
  it('maps the request to parameters and replies with the matching responder', async () => {
    const { url, calls } = await serve(
      [
        route({
          path: '/things/{id}',
          handler: handler('my-workflow', ({ config, request }) => {
            const { params, query, headers, body } = request as HttpRequest;
            return {
              id: params.id,
              filter: query.filter,
              trace: headers['x-trace'],
              name: (body as { name: string }).name,
              prefix: (config as { prefix: string }).prefix,
            };
          }),
          responders: [
            responder('failed', {
              condition: ({ result }) =>
                (result as { status: string }).status === 'failed',
              statusCode: 409,
            }),
            responder('created', {
              condition: ({ result }) =>
                (result as { status: string }).status === 'success',
              statusCode: 201,
              headers: ({ request }) => ({
                'x-method': (request as HttpRequest).method,
                'x-count': 2,
              }),
              body: ({ result }) => ({
                message: (result as { message: string }).message,
              }),
            }),
          ],
        }),
      ],
      (params) => ({
        status: 'success',
        message: `Hello ${(params as { name: string }).name}`,
      }),
      { config: { prefix: 'p' } },
    );

    const response = await fetch(`${url}/things/42?filter=new`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-trace': 'abc' },
      body: JSON.stringify({ name: 'Ada' }),
    });

    expect(calls.workflows).toEqual([
      {
        id: 'my-workflow',
        params: {
          id: '42',
          filter: 'new',
          trace: 'abc',
          name: 'Ada',
          prefix: 'p',
        },
      },
    ]);
    expect(response.status).toBe(201);
    expect(response.headers.get('x-method')).toBe('POST');
    expect(response.headers.get('x-count')).toBe('2');
    expect(await response.json()).toEqual({ message: 'Hello Ada' });
  });

  it('gives expressions only config and request, then also result', async () => {
    const seen: string[][] = [];
    const { url } = await serve([
      route({
        handler: handler('my-workflow', (context) => {
          seen.push(Object.keys(context));
          return {};
        }),
        responders: [
          responder('ok', {
            condition: (context) => {
              seen.push(Object.keys(context));
              return true;
            },
          }),
        ],
      }),
    ]);
    await post(`${url}/things`, {});
    expect(seen).toEqual([
      ['config', 'request'],
      ['config', 'request', 'result'],
    ]);
  });

  it('describes the request', async () => {
    let seen: HttpRequest | undefined;
    const { url } = await serve([
      route({
        method: 'GET',
        path: '/things/{id}/parts/{part}',
        handler: handler('my-workflow', ({ request }) => {
          seen = request as HttpRequest;
          return {};
        }),
      }),
    ]);
    await fetch(`${url}/things/a%20b/parts/c?tag=x&tag=y`, {
      headers: { 'x-custom': 'yes' },
    });
    expect(seen).toMatchObject({
      method: 'GET',
      path: '/things/a%20b/parts/c',
      params: { id: 'a b', part: 'c' },
      query: { tag: ['x', 'y'] },
      headers: { 'x-custom': 'yes' },
      body: null,
    });
  });

  it('sends a string body as text', async () => {
    const { url } = await serve([
      route({ responders: [responder('text', { body: () => 'plain' })] }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await response.text()).toBe('plain');
  });

  it.each([[42], [true], [[1, 'a']], [null]])(
    'sends a body of %j as JSON',
    async (body) => {
      const { url } = await serve([
        route({ responders: [responder('json', { body: () => body })] }),
      ]);
      const response = await post(`${url}/things`, {});
      expect(response.headers.get('content-type')).toMatch(
        /^application\/json/,
      );
      expect(await response.json()).toEqual(body);
    },
  );

  it('sends no body as an empty response', async () => {
    const { url } = await serve([route({ responders: [responder('empty')] })]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it('accepts a text body', async () => {
    let body: unknown;
    const { url } = await serve([
      route({
        handler: handler('my-workflow', ({ request }) => {
          body = (request as HttpRequest).body;
          return {};
        }),
      }),
    ]);
    await fetch(`${url}/things`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(body).toBe('hello');
  });

  it('matches a responder without a condition', async () => {
    const { url } = await serve([
      route({ responders: [responder('always', { statusCode: 204 })] }),
    ]);
    expect((await post(`${url}/things`, {})).status).toBe(204);
  });

  it('runs the validators', async () => {
    const seen: unknown[] = [];
    const { url } = await serve([
      route({
        validators: [
          {
            validate: (body) => {
              seen.push(body);
              return Promise.resolve(true);
            },
          },
        ],
      }),
    ]);
    expect((await post(`${url}/things`, { a: 1 })).status).toBe(200);
    expect(seen).toEqual([{ a: 1 }]);
  });
});

describe('default responses', () => {
  it('replies 404 to a request that matches no route, and logs it', async () => {
    const { url, logs, calls } = await serve([route()]);
    const response = await fetch(`${url}/other?secret=1`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ message: 'Not Found' });
    expect(calls.workflows).toEqual([]);
    expect(logs.entries).toContainEqual({
      level: 'info',
      message: 'No route matches the request',
      event: { listener: 'my-listener', method: 'GET', path: '/other' },
    });
  });

  it('replies 400 without starting the workflow when a validator rejects', async () => {
    const { url, calls } = await serve([
      route({ validators: [validator(true), validator(false)] }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Bad Request' });
    expect(calls.workflows).toEqual([]);
  });

  it('replies 400 without starting the workflow when the mapping fails', async () => {
    const { url, logs, calls } = await serve([
      route({
        handler: handler('my-workflow', ({ request }) => {
          const body = (request as HttpRequest).body as {
            name: { first: string };
          };
          return { first: body.name.first };
        }),
      }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(400);
    expect(calls.workflows).toEqual([]);
    expect(logs.entries).toContainEqual(
      expect.objectContaining({
        level: 'info',
        message: 'The request cannot be mapped to workflow parameters',
      }),
    );
  });

  it('replies 400 when the workflow rejects its parameters', async () => {
    const { url, logs } = await serve([route()], () => {
      throw new WorkflowParamsError('my-workflow', ["'name' is required"]);
    });
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Bad Request' });
    expect(logs.entries).toContainEqual({
      level: 'info',
      message: 'The request produced invalid workflow parameters',
      event: {
        listener: 'my-listener',
        route: 'my-route',
        workflow: 'my-workflow',
        problems: ["'name' is required"],
      },
    });
  });

  it('replies 400 to a body that is not valid JSON', async () => {
    const { url, calls } = await serve([route()]);
    const response = await fetch(`${url}/things`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Bad Request' });
    expect(calls.workflows).toEqual([]);
  });

  it('replies 500 without details when the workflow fails, and logs them', async () => {
    const { url, logs } = await serve([route()], () => {
      throw new Error('password=hunter2');
    });
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"message":"Internal Server Error"}');
    expect(logs.entries).toContainEqual({
      level: 'error',
      message: 'The workflow failed',
      event: {
        listener: 'my-listener',
        route: 'my-route',
        workflow: 'my-workflow',
        error: 'password=hunter2',
      },
    });
  });

  it('replies 500 when no responder matches, and warns', async () => {
    const { url, logs } = await serve([
      route({ responders: [responder('never', { condition: () => false })] }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(logs.entries).toContainEqual({
      level: 'warn',
      message: 'No responder matches the workflow result',
      event: { listener: 'my-listener', route: 'my-route' },
    });
  });

  it('replies 500 without details when a responder fails', async () => {
    const { url, logs } = await serve([
      route({
        responders: [
          responder('broken', {
            body: () => {
              throw new Error('internal detail');
            },
          }),
        ],
      }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(logs.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: expect.objectContaining({ error: 'internal detail' }),
      }),
    );
  });
});

describe('lifecycle', () => {
  it('exposes its id, description, type and config', () => {
    const config = { port: 8080 };
    const listener = new HttpListener('a', 'An API', config, new Logs());
    expect(listener.getId()).toBe('a');
    expect(listener.getDescription()).toBe('An API');
    expect(listener.getType()).toBe('HttpListener');
    expect(listener.getConfig()).toBe(config);
  });

  it('rejects start when it cannot listen', async () => {
    const { port } = await serve([route()]);
    const second = new HttpListener(
      'second',
      undefined,
      { port, host: '127.0.0.1' },
      new Logs(),
    );
    await expect(second.start(() => Promise.resolve({}), {})).rejects.toThrow(
      `The HTTP listener 'second' cannot listen on 127.0.0.1:${port}`,
    );
  });

  it('rejects a second start', async () => {
    const { listener } = await serve([route()]);
    await expect(listener.start(() => Promise.resolve({}), {})).rejects.toThrow(
      "The HTTP listener 'my-listener' is already started",
    );
  });

  it('rejects two routes with the same method and path', async () => {
    const listener = new HttpListener(
      'twice',
      undefined,
      { port: 0, host: '127.0.0.1' },
      new Logs(),
    );
    listener.setRoutes([route(), route()]);
    await expect(
      listener.start(() => Promise.resolve({}), {}),
    ).rejects.toThrow();
  });

  it('stops accepting requests on stop', async () => {
    const { url, listener } = await serve([route()]);
    await listener.stop();
    await expect(post(`${url}/things`, {})).rejects.toThrow();
  });

  it('lets a request in flight finish on stop', async () => {
    let release: () => void = () => undefined;
    let arrived: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const { url, listener } = await serve([route()], async () => {
      arrived();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {};
    });
    const response = post(`${url}/things`, {});
    await inFlight;
    const stopped = listener.stop();
    release();
    expect((await response).status).toBe(200);
    await stopped;
  });

  it('closes requests still in flight after the drain timeout', async () => {
    let arrived: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const { url, listener, logs } = await serve(
      [route()],
      () => {
        arrived();
        return new Promise(() => undefined);
      },
      { drainTimeout: 0.05 },
    );
    const response = post(`${url}/things`, {});
    await inFlight;
    await listener.stop();
    await expect(response).rejects.toThrow();
    expect(logs.entries).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: 'Closing requests still in flight after the drain timeout',
      }),
    );
  });
});
