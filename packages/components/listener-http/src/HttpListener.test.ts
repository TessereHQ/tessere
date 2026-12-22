import { AsyncLocalStorage } from 'node:async_hooks';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from '@jest/globals';
import type {
  Config,
  ExecutionStarter,
  ExecutionValues,
  ExpressionContext,
  IDebugger,
  IEventEmitter,
  ILogger,
  IResolver,
  ITelemetry,
  IWorkflow,
  ListenerContext,
  Schema,
  Session,
  SourceLocation,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import { Handler } from './Handler';
import type { CheckError, HttpRequest, IRouteCheck } from './Http';
import { HttpListener } from './HttpListener';
import type { HttpListenerConfig, HttpListenerExtension } from './HttpListener';
import { HttpResponder } from './HttpResponder';
import { Route } from './Route';
import type { HttpMethod } from './Route';
import { Validator, ValidatorResponder } from './Validator';
import { AgentCall, WorkflowCall } from './WorkflowCall';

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

type Frame = { holder: { values: ExecutionValues } };

// Executions as the runtime starts them, on AsyncLocalStorage, with session
// ids counted from 1, and the values a listener sets on them. The session is
// what the mapping gives against the config and the event's values, or only
// the id, with the error, when it fails.
class Sessions {
  readonly inputs: Parameters<ExecutionStarter>[0][] = [];
  config: Config = {};
  private readonly storage = new AsyncLocalStorage<Frame>();
  private started = 0;

  readonly execute: ExecutionStarter = (input, fn) => {
    this.inputs.push(input);
    this.started += 1;
    const id = `s${this.started}`;
    const holder = {
      values: {
        config: this.config,
        ...input.values,
        session: { id },
        workflow: undefined,
        vars: {},
      } as ExecutionValues,
    };
    return this.storage.run({ holder }, async () => {
      let session: Session = { id };
      let sessionError: string | undefined;
      try {
        const mapped = await input.session?.resolve(holder.values);
        if (typeof mapped === 'object' && mapped !== null && !Array.isArray(mapped)) {
          session = { id, ...mapped };
        } else if (mapped !== undefined) {
          sessionError = 'The session mapping did not give an object';
        }
      } catch (error) {
        sessionError = (error as Error).message;
      }
      holder.values = { ...holder.values, session };
      return fn({
        session,
        ...(sessionError === undefined ? {} : { sessionError }),
        values: () => holder.values,
        set: (name, value) => {
          holder.values = { ...holder.values, [name]: value };
        },
      });
    });
  };

  current(): Session | undefined {
    return this.storage.getStore()?.holder.values.session as Session | undefined;
  }

  values(): ExecutionValues | undefined {
    return this.storage.getStore()?.holder.values;
  }
}

type Emitted = { name: string; data: unknown; session: Session | undefined };

// Records what is emitted, with the session of the moment.
class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  constructor(private readonly sessions: Sessions) {}

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data, session: this.sessions.current() });
  }

  // The events emitted so far, other than `request.received`, which precedes
  // the outcome of every request that matches a route.
  outcomes(): Emitted[] {
    return this.emitted.filter(({ name }) => name !== 'request.received');
  }
}

function listenerOf(
  id: string,
  description: string | undefined,
  config: HttpListenerConfig,
  options: {
    logs?: Logs;
    session?: IResolver;
    traced?: readonly string[] | Readonly<Record<string, IResolver>>;
    listener?: HttpListenerExtension;
    telemetry?: ITelemetry;
    debug?: IDebugger;
    source?: SourceLocation;
  } = {},
) {
  const sessions = new Sessions();
  const events = new Events(sessions);
  const listener = new HttpListener(
    id,
    config,
    options.logs ?? new Logs(),
    events,
    undefined,
    {
      description,
      session: options.session,
      traced: options.traced,
      telemetry: options.telemetry,
      debug: options.debug,
      source: options.source,
    },
    options.listener,
  );
  return { listener, events, sessions };
}

// What the runtime starts a listener with: here, a workflow resolver that
// answers with an empty result.
function contextOf(sessions = new Sessions(), workflowResolver: WorkflowResolver = () => Promise.resolve({})) {
  return { workflowResolver, config: {}, execute: sessions.execute } satisfies ListenerContext;
}

type Read = (context: ExpressionContext) => unknown;

function resolver(read: Read): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

function responder(
  id: string | undefined,
  options: {
    condition?: Read;
    statusCode?: number;
    headers?: Read;
    body?: Read;
    source?: SourceLocation;
  } = {},
): HttpResponder {
  const optional = (read: Read | undefined) => (read === undefined ? undefined : resolver(read));
  return new HttpResponder({
    id,
    condition: optional(options.condition),
    statusCode: options.statusCode,
    headers: optional(options.headers),
    body: optional(options.body),
    source: options.source,
  });
}

function handler(
  workflowId: string,
  options: {
    id?: string;
    params?: Read;
    store?: Read;
    responders?: HttpResponder[];
    agent?: boolean;
    validators?: Validator[];
    source?: SourceLocation;
    target?: IWorkflow;
  } = {},
): Handler {
  const optional = (read: Read | undefined) => (read === undefined ? undefined : resolver(read));
  const callOptions = { params: optional(options.params), target: options.target };
  return new Handler({
    id: options.id,
    workflow: options.agent === true ? undefined : new WorkflowCall(workflowId, callOptions),
    agent: options.agent === true ? new AgentCall(workflowId, callOptions) : undefined,
    store: optional(options.store),
    responders: options.responders ?? [responder('ok', { body: () => ({ done: true }) })],
    validators: options.validators,
    source: options.source,
  });
}

// A handler that calls nothing: it lets the next handler run unless one of
// its responders answers.
function guard(options: { id?: string; store?: Read; responders: HttpResponder[]; validators?: Validator[] }): Handler {
  return new Handler({
    id: options.id,
    store: options.store === undefined ? undefined : resolver(options.store),
    responders: options.responders,
    validators: options.validators,
  });
}

// A responder that answers only when the request has no `x-user` header.
const needsUser = responder('no-user', {
  condition: ({ request }) => (request as HttpRequest).headers['x-user'] === undefined,
  statusCode: 401,
});

// A validator whose responder says what was wrong, as `errors` gives it.
function validator(
  id: string | undefined,
  options: {
    body?: Schema;
    query?: Schema;
    condition?: Read;
    responder?: string;
    statusCode?: number;
    answer?: Read;
    source?: SourceLocation;
  } = {},
): Validator {
  const part = (schema: Schema | undefined) => (schema === undefined ? undefined : { schema });
  return new Validator(
    new ValidatorResponder({
      id: options.responder,
      statusCode: options.statusCode,
      body: resolver(options.answer ?? (({ errors }) => ({ errors: errors ?? 'none' }))),
    }),
    {
      id,
      body: part(options.body),
      query: part(options.query),
      condition: options.condition === undefined ? undefined : resolver(options.condition),
      source: options.source,
    },
  );
}

function route(
  options: {
    id?: string;
    method?: HttpMethod;
    path?: string;
    handlers?: Handler[];
    check?: IRouteCheck;
    fields?: Record<string, string>;
    source?: SourceLocation;
    block?: boolean;
    traced?: Readonly<Record<string, IResolver>>;
  } = {},
): Route {
  return new Route(
    options.id ?? 'my-route',
    options.method ?? 'POST',
    options.path ?? '/things',
    options.handlers ?? [handler('my-workflow')],
    {
      check: options.check,
      fields: options.fields,
      source: options.source,
      block: options.block,
      traced: options.traced,
    },
  );
}

type Calls = {
  // Each workflow run, with the session it ran in.
  workflows: { id: string; params: WorkflowRequest; session?: Session | undefined }[];
};

const running: HttpListener[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((listener) => listener.stop()));
});

async function serve(
  routes: Route[],
  workflow: (params: WorkflowRequest, id: string) => unknown = () => ({}),
  options: {
    config?: Config;
    drainTimeout?: number;
    port?: number;
    session?: IResolver;
    traced?: readonly string[] | Readonly<Record<string, IResolver>>;
    responders?: HttpResponder[];
    handlers?: Handler[];
    validators?: Validator[];
    listener?: HttpListenerExtension;
    telemetry?: ITelemetry;
    debug?: IDebugger;
    source?: SourceLocation;
  } = {},
): Promise<{
  url: string;
  port: number;
  logs: Logs;
  events: Events;
  calls: Calls;
  listener: HttpListener;
  sessions: Sessions;
}> {
  const logs = new Logs();
  const calls: Calls = { workflows: [] };
  const { listener, events, sessions } = listenerOf(
    'my-listener',
    undefined,
    {
      port: options.port ?? 0,
      host: '127.0.0.1',
      drainTimeout: options.drainTimeout,
    },
    {
      logs,
      ...(options.session === undefined ? {} : { session: options.session }),
      ...(options.traced === undefined ? {} : { traced: options.traced }),
      ...(options.listener === undefined ? {} : { listener: options.listener }),
      ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
      ...(options.debug === undefined ? {} : { debug: options.debug }),
      ...(options.source === undefined ? {} : { source: options.source }),
    },
  );
  listener.setRoutes(routes);
  listener.setHandlers(options.handlers);
  listener.setValidators(options.validators);
  listener.setResponders(options.responders);
  const resolveWorkflow: WorkflowResolver = async (id, params) => {
    calls.workflows.push({ id, params, session: sessions.current() });
    return await workflow(params, id);
  };
  sessions.config = options.config ?? {};
  await listener.start({ ...contextOf(sessions, resolveWorkflow), config: sessions.config });
  running.push(listener);
  const started = logs.entries.find(({ message }) => /^The \w+ listener started$/.test(message));
  const { port } = started?.event as { port: number };
  return { url: `http://127.0.0.1:${port}`, port, logs, events, calls, listener, sessions };
}

// `value`, after `ms` milliseconds, on a timer that keeps nothing running.
function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(resolve, ms, value).unref());
}

// Resolves once the port refuses connections: the server has closed, and
// waits only for the connections it has. Fastify closes it a little after
// `close` is called, once its hooks have run.
async function refusing(port: number): Promise<void> {
  for (;;) {
    const refused = await new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('error', () => {
        resolve(true);
      });
    });
    if (refused) {
      return;
    }
    await delay(5, undefined);
  }
}

function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

// The status and the JSON body of the answer to a POST whose Content-Length
// says its body is larger than a listener reads, which the listener answers
// from that alone. It sends no body: a server that answers before reading a
// body can close the connection while the client still sends it, and fetch
// then fails (EPIPE) in place of giving the answer.
function postTooLarge(url: string): Promise<[number | undefined, unknown]> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(1_100_000) },
    });
    request.on('error', reject);
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        request.destroy();
        resolve([response.statusCode, JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown]);
      });
    });
    request.flushHeaders();
  });
}

describe('a request that matches a route', () => {
  it('maps the request to parameters and replies with the responder that matches the workflow', async () => {
    const { url, calls } = await serve(
      [
        route({
          path: '/things/{id}',
          handlers: [
            handler('my-workflow', {
              params: ({ config, request }) => {
                const { params, query, headers, body } = request as HttpRequest;
                return {
                  id: params.id,
                  filter: query.filter,
                  trace: headers['x-trace'],
                  name: (body as { name: string }).name,
                  prefix: (config as { prefix: string }).prefix,
                };
              },
              responders: [
                responder('failed', {
                  condition: ({ workflow }) => (workflow as { status: string }).status === 'failed',
                  statusCode: 409,
                }),
                responder('created', {
                  condition: ({ workflow }) => (workflow as { status: string }).status === 'success',
                  statusCode: 201,
                  headers: ({ request }) => ({
                    'x-method': (request as HttpRequest).method,
                    'x-count': 2,
                  }),
                  body: ({ workflow }) => ({
                    message: (workflow as { message: string }).message,
                  }),
                }),
              ],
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
        session: { id: 's1' },
        params: { id: '42', filter: 'new', trace: 'abc', name: 'Ada', prefix: 'p' },
      },
    ]);
    expect(response.status).toBe(201);
    expect(response.headers.get('x-method')).toBe('POST');
    expect(response.headers.get('x-count')).toBe('2');
    expect(await response.json()).toEqual({ message: 'Hello Ada' });
  });

  it("gives expressions the execution's values, with the workflow's result once it has run", async () => {
    const seen: unknown[] = [];
    const { url } = await serve(
      [
        route({
          handlers: [
            handler('my-workflow', {
              params: (context) => {
                seen.push({ ...context });
                return {};
              },
              responders: [
                responder('ok', {
                  condition: (context) => {
                    seen.push({ ...context });
                    return true;
                  },
                }),
              ],
            }),
          ],
        }),
      ],
      () => 'done',
    );
    await post(`${url}/things`, {});
    const values = {
      config: {},
      request: expect.objectContaining({ path: '/things' }),
      session: { id: 's1' },
      vars: {},
    };
    expect(seen).toEqual([
      { ...values, workflow: undefined },
      { ...values, workflow: 'done' },
    ]);
  });

  it('describes the request', async () => {
    let seen: HttpRequest | undefined;
    const { url } = await serve([
      route({
        method: 'GET',
        path: '/things/{id}/parts/{part}',
        handlers: [
          handler('my-workflow', {
            params: ({ request }) => {
              seen = request as HttpRequest;
              return {};
            },
          }),
        ],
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

  it('passes no parameters for a call without params', async () => {
    const { url, calls } = await serve([route()]);
    await post(`${url}/things`, {});
    expect(calls.workflows[0]?.params).toBeUndefined();
  });

  it('sends a string body as text', async () => {
    const { url } = await serve([
      route({ handlers: [handler('w', { responders: [responder('text', { body: () => 'plain' })] })] }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await response.text()).toBe('plain');
  });

  it.each([[42], [true], [[1, 'a']], [null]])('sends a body of %j as JSON', async (body) => {
    const { url } = await serve([
      route({ handlers: [handler('w', { responders: [responder('json', { body: () => body })] })] }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await response.json()).toEqual(body);
  });

  it('sends no body as an empty response', async () => {
    const { url } = await serve([route({ handlers: [handler('w', { responders: [responder(undefined)] })] })]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it('accepts a text body', async () => {
    let body: unknown;
    const { url } = await serve([
      route({
        handlers: [
          handler('w', {
            params: ({ request }) => {
              body = (request as HttpRequest).body;
              return {};
            },
          }),
        ],
      }),
    ]);
    await fetch(`${url}/things`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(body).toBe('hello');
  });
});

describe('handlers', () => {
  it('run in order until one answers, a handler that calls nothing letting the next one run', async () => {
    const seen: unknown[] = [];
    const main = handler('main', {
      params: ({ workflow }) => {
        seen.push(workflow);
        return {};
      },
      responders: [responder('ok', { body: ({ workflow }) => workflow })],
    });
    const { url, calls, events } = await serve(
      [route({ handlers: [guard({ responders: [needsUser] }), main] })],
      () => ({
        answer: 42,
      }),
    );
    const response = await post(`${url}/things`, {}, { 'x-user': 'ada' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ answer: 42 });
    expect(calls.workflows.map(({ id }) => id)).toEqual(['main']);
    expect(seen).toEqual([undefined]);
    expect(events.outcomes()).toMatchObject([
      { name: 'request.completed', data: { workflow: 'main', responder: 'ok', statusCode: 200 } },
    ]);
    expect(events.outcomes()[0]?.data).not.toHaveProperty('handler');
  });

  it('stop at the first handler whose responder answers', async () => {
    const check = guard({ id: 'guard', responders: [needsUser] });
    const { url, calls, events } = await serve([route({ handlers: [check, handler('main')] })]);
    expect((await post(`${url}/things`, {})).status).toBe(401);
    expect(calls.workflows).toEqual([]);
    expect(events.outcomes()).toMatchObject([
      { name: 'request.completed', data: { handler: 'guard', responder: 'no-user', statusCode: 401 } },
    ]);
  });

  it('run the next handler when none of the responders of a handler that calls answers, without its result', async () => {
    let seen: unknown;
    const check = handler('check', {
      id: 'check',
      store: ({ workflow }) => ({ user: (workflow as { user: string }).user }),
      responders: [
        responder('denied', {
          condition: ({ workflow }) => !(workflow as { ok: boolean }).ok,
          statusCode: 401,
        }),
      ],
    });
    const after = guard({
      responders: [
        responder('never', {
          condition: (values) => {
            seen = { workflow: values.workflow, agent: values.agent, vars: values.vars };
            return false;
          },
        }),
      ],
    });
    const main = handler('main', { responders: [responder('ok', { body: ({ workflow }) => workflow })] });
    const { url, calls, events } = await serve([route({ handlers: [check, after, main] })], (_params, id) =>
      id === 'check' ? { ok: true, user: 'ada' } : { done: id },
    );
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ done: 'main' });
    expect(calls.workflows.map(({ id }) => id)).toEqual(['check', 'main']);
    expect(seen).toEqual({ workflow: undefined, agent: undefined, vars: { user: 'ada' } });
    expect(events.outcomes()).toMatchObject([
      { name: 'request.completed', data: { workflow: 'main', responder: 'ok', statusCode: 200 } },
    ]);
  });

  it('answer with the responder of a handler that calls, when it refuses the request, without running the next', async () => {
    const check = handler('check', {
      id: 'check',
      responders: [responder('denied', { condition: ({ workflow }) => workflow === false, statusCode: 401 })],
    });
    const { url, calls, events } = await serve([route({ handlers: [check, handler('main')] })], () => false);
    expect((await post(`${url}/things`, {})).status).toBe(401);
    expect(calls.workflows.map(({ id }) => id)).toEqual(['check']);
    expect(events.outcomes()).toMatchObject([
      {
        name: 'request.completed',
        data: { handler: 'check', workflow: 'check', responder: 'denied', statusCode: 401 },
      },
    ]);
  });

  it('answer with 500 when none of the responders of the last handler answers, though it calls', async () => {
    const main = handler('main', {
      responders: [responder('found', { condition: ({ workflow }) => workflow === false })],
    });
    const { url, calls, events } = await serve([route({ handlers: [main] })], () => true);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(calls.workflows.map(({ id }) => id)).toEqual(['main']);
    expect(events.outcomes()).toMatchObject([{ name: 'request.failed', data: { reason: 'responder' } }]);
  });

  it('keep what their store gives in vars, for their responders and the handlers after them, leaving out undefined values', async () => {
    let seen: unknown;
    const first = guard({
      store: ({ request }) => ({ user: (request as HttpRequest).headers['x-user'], missing: undefined }),
      responders: [needsUser],
    });
    const second = guard({
      store: ({ vars }) => ({ count: Object.keys(vars as object).length }),
      responders: [responder('never', { condition: ({ vars }) => (vars as { count: number }).count === 0 })],
    });
    const last = handler('main', {
      params: ({ vars }) => {
        seen = vars;
        return {};
      },
    });
    const { url } = await serve([route({ handlers: [first, second, last] })]);
    expect((await post(`${url}/things`, {}, { 'x-user': 'ada' })).status).toBe(200);
    expect(seen).toEqual({ user: 'ada', count: 1 });
  });

  it('call an agent as they call a workflow, keeping its result as agent', async () => {
    let seen: unknown;
    const ask = handler('assistant', {
      agent: true,
      responders: [
        responder('answer', {
          body: (values) => {
            seen = { workflow: values.workflow, agent: values.agent };
            return values.agent;
          },
        }),
      ],
    });
    const { url, calls, events } = await serve(
      [route({ handlers: [guard({ responders: [needsUser] }), ask] })],
      () => ({
        answer: 'yes',
      }),
    );
    const response = await post(`${url}/things`, {}, { 'x-user': 'ada' });
    expect(await response.json()).toEqual({ answer: 'yes' });
    expect(calls.workflows.map(({ id }) => id)).toEqual(['assistant']);
    expect(seen).toEqual({ workflow: undefined, agent: { answer: 'yes' } });
    expect(events.outcomes()).toMatchObject([
      { name: 'request.completed', data: { agent: 'assistant', responder: 'answer', statusCode: 200 } },
    ]);
    expect(events.outcomes()[0]?.data).not.toHaveProperty('workflow');
  });

  it('fail the request when an agent fails, naming the agent', async () => {
    const { url, events } = await serve([route({ handlers: [handler('assistant', { agent: true })] })], () => {
      throw new Error('the model is down');
    });
    expect((await post(`${url}/things`, {})).status).toBe(500);
    expect(events.outcomes()).toMatchObject([
      { name: 'request.failed', data: { agent: 'assistant', reason: 'agent' } },
    ]);
  });

  it('call at most one workflow or agent', () => {
    const call = new WorkflowCall('w');
    expect(new Handler({ responders: [responder('ok')] }).getCall()).toBeUndefined();
    expect(() => new Handler({ workflow: call, agent: new AgentCall('a'), responders: [responder('ok')] })).toThrow(
      'A handler calls at most one workflow or agent',
    );
  });

  it('have at least one responder', () => {
    const call = new WorkflowCall('w');
    expect(() => new Handler({ workflow: call, responders: [] })).toThrow(
      "A handler has no responders: a handler answers the request, or says when it doesn't",
    );
    expect(() => new Handler({ id: 'check', responders: [] })).toThrow("The handler 'check' has no responders");
  });

  it('answer with their responders alone when they call nothing', async () => {
    const page = new Handler({
      store: resolver(() => ({ page: 'home' })),
      responders: [
        responder('page', {
          headers: () => ({ 'content-type': 'text/html; charset=utf-8' }),
          body: ({ vars }) => `<h1>${(vars as { page: string }).page}</h1>`,
        }),
      ],
    });
    const { url, calls, events } = await serve([route({ method: 'GET', path: '/', handlers: [page] })]);
    const response = await fetch(`${url}/`);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await response.text()).toBe('<h1>home</h1>');
    expect(calls.workflows).toEqual([]);
    expect(events.outcomes()[0]).toMatchObject({ name: 'request.completed', data: { responder: 'page' } });
  });

  it('fail the request when a store does not give an object', async () => {
    const { url, events } = await serve([route({ handlers: [handler('w', { store: () => 'x' })] })]);
    expect((await post(`${url}/things`, {})).status).toBe(500);
    expect(events.outcomes()).toMatchObject([
      {
        name: 'request.failed',
        data: { workflow: 'w', reason: 'store', error: 'The store of a handler must give an object' },
      },
    ]);
  });
});

describe('validators', () => {
  const named: Schema = {
    type: 'object',
    properties: [{ name: 'name', schema: { type: 'string', minLength: 1 }, required: true }],
  };
  const paged: Schema = {
    type: 'object',
    properties: [{ name: 'page', schema: { type: 'integer' }, default: 1 }],
  };

  it("answer a request that doesn't pass with their responder, before the handler calls anything", async () => {
    const { url, events, calls } = await serve([
      route({
        handlers: [
          handler('my-workflow', {
            id: 'register',
            validators: [validator('has-name', { body: named, responder: 'no-name', statusCode: 422 })],
          }),
        ],
      }),
    ]);
    const response = await post(`${url}/things`, { name: '' });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      errors: [
        {
          in: 'body',
          path: 'name',
          pointer: '/name',
          problems: [{ code: 'minLength', message: 'name must be at least 1 characters long' }],
        },
      ],
    });
    expect(calls.workflows).toEqual([]);
    expect(events.outcomes()).toEqual([
      {
        name: 'request.rejected',
        data: {
          route: 'my-route',
          handler: 'register',
          validator: 'has-name',
          responder: 'no-name',
          reason: 'validation',
          problems: [
            { in: 'body', path: 'name', code: 'minLength', message: 'name must be at least 1 characters long' },
          ],
          method: 'POST',
          path: '/things',
          statusCode: 422,
          duration: expect.any(Number),
        },
        session: { id: 's1' },
      },
    ]);
  });

  it('answer 400 unless their responder sets a status, and name neither a validator nor a responder without an id', async () => {
    const { url, events } = await serve([
      route({ handlers: [handler('my-workflow', { validators: [validator(undefined, { body: named })] })] }),
    ]);
    expect((await post(`${url}/things`, {})).status).toBe(400);
    const data = events.outcomes()[0]?.data as Record<string, unknown>;
    expect(data).toMatchObject({ reason: 'validation', statusCode: 400 });
    expect(Object.keys(data)).toEqual(expect.not.arrayContaining(['handler', 'validator', 'responder']));
  });

  it('let a request that passes go on, with its values converted for what follows', async () => {
    const { url, calls } = await serve([
      route({
        handlers: [
          handler('my-workflow', {
            validators: [validator('paged', { query: paged })],
            params: ({ request }) => ({ page: (request as HttpRequest).query.page }),
            responders: [responder('ok', { body: ({ request }) => (request as HttpRequest).query })],
          }),
        ],
      }),
    ]);
    const second = await post(`${url}/things?page=2`, {});
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ page: 2 });
    // A parameter that is left out gets its default.
    expect(await (await post(`${url}/things`, {})).json()).toEqual({ page: 1 });
    expect(calls.workflows.map(({ params }) => params)).toEqual([{ page: 2 }, { page: 1 }]);
  });

  it('are checked in order, and stop at the first that the request does not pass', async () => {
    const checked: string[] = [];
    const condition = (id: string, holds: boolean) =>
      validator(id, {
        condition: () => {
          checked.push(id);
          return holds;
        },
        answer: ({ errors }) => ({ refusedBy: id, errors: errors ?? 'none' }),
      });
    const { url, calls } = await serve([
      route({
        handlers: [
          handler('my-workflow', {
            validators: [condition('first', true), condition('second', false), condition('third', false)],
          }),
        ],
      }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(400);
    // A condition that doesn't hold has nothing to list as errors.
    expect(await response.json()).toEqual({ refusedBy: 'second', errors: 'none' });
    expect(checked).toEqual(['first', 'second']);
    expect(calls.workflows).toEqual([]);
  });

  it("fail the request when a condition can't be evaluated, naming the validator", async () => {
    const { url, events, calls } = await serve([
      route({
        handlers: [
          handler('my-workflow', {
            validators: [
              validator('in-order', {
                condition: ({ request }) => ((request as HttpRequest).body as { until: string }).until.length > 0,
              }),
            ],
          }),
        ],
      }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(calls.workflows).toEqual([]);
    expect(events.outcomes()).toMatchObject([
      {
        name: 'request.failed',
        data: { reason: 'validator', validator: 'in-order', error: expect.stringContaining('length') },
      },
    ]);
  });

  it('fail the request when their responder fails, naming it', async () => {
    const { url, events } = await serve([
      route({
        handlers: [
          handler('my-workflow', {
            validators: [
              validator('has-name', {
                body: named,
                responder: 'no-name',
                answer: () => {
                  throw new Error('boom');
                },
              }),
            ],
          }),
        ],
      }),
    ]);
    expect((await post(`${url}/things`, {})).status).toBe(500);
    expect(events.outcomes()).toMatchObject([
      {
        name: 'request.failed',
        data: { reason: 'responder', validator: 'has-name', responder: 'no-name', error: 'boom' },
      },
    ]);
  });

  it('of a later handler are checked after the handlers before it have run, and read what those left', async () => {
    const limits = guard({
      store: ({ request }) => ({ limit: Number((request as HttpRequest).headers['x-limit']) }),
      responders: [
        responder('no-limit', {
          condition: ({ vars }) => Number.isNaN((vars as { limit: number }).limit),
          statusCode: 400,
        }),
      ],
    });
    const order = handler('place-order', {
      validators: [
        validator('within-limit', {
          condition: ({ request, vars }) =>
            ((request as HttpRequest).body as { quantity: number }).quantity <= (vars as { limit: number }).limit,
          statusCode: 409,
        }),
      ],
    });
    const { url, calls } = await serve([route({ handlers: [limits, order] })]);

    expect((await post(`${url}/things`, { quantity: 9 }, { 'x-limit': '5' })).status).toBe(409);
    expect(calls.workflows).toEqual([]);

    expect((await post(`${url}/things`, { quantity: 3 }, { 'x-limit': '5' })).status).toBe(200);
    expect(calls.workflows.map(({ id }) => id)).toEqual(['place-order']);
  });

  it('of a handler that calls nothing pass a request on to the next handler, with what they converted', async () => {
    let seen: unknown;
    const checks = guard({
      id: 'checks',
      validators: [validator('paged', { query: paged })],
      responders: [responder('never', { condition: () => false })],
    });
    const main = handler('my-workflow', {
      params: ({ request }) => {
        seen = (request as HttpRequest).query;
        return {};
      },
    });
    const { url, calls, events } = await serve([route({ handlers: [checks, main] })]);

    expect((await post(`${url}/things?page=3`, {})).status).toBe(200);
    expect(calls.workflows.map(({ id }) => id)).toEqual(['my-workflow']);
    expect(seen).toEqual({ page: 3 });

    expect((await post(`${url}/things?page=many`, {})).status).toBe(400);
    expect(calls.workflows).toHaveLength(1);
    expect(events.outcomes()[1]).toMatchObject({
      name: 'request.rejected',
      data: { handler: 'checks', validator: 'paged', reason: 'validation' },
    });
  });
});

describe('events', () => {
  it('reports a request that was answered, in the session it was handled in', async () => {
    const { url, events, logs } = await serve([route()]);
    const before = logs.entries.length;
    expect((await post(`${url}/things?token=secret`, {})).status).toBe(200);
    expect(events.emitted).toEqual([
      {
        name: 'request.received',
        data: { route: 'my-route', method: 'POST', path: '/things' },
        session: { id: 's1' },
      },
      {
        name: 'request.completed',
        data: {
          route: 'my-route',
          workflow: 'my-workflow',
          responder: 'ok',
          method: 'POST',
          path: '/things',
          statusCode: 200,
          duration: expect.any(Number),
        },
        session: { id: 's1' },
      },
    ]);
    // Nothing about the request goes to the system log (LOG-021).
    expect(logs.entries.slice(before)).toEqual([]);
  });

  it('reports how long the request took', async () => {
    const { url, events } = await serve([route()], async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return {};
    });
    await post(`${url}/things`, {});
    const { duration } = events.outcomes()[0]?.data as { duration: number };
    expect(duration).toBeGreaterThanOrEqual(25);
  });

  it('handles each request in an execution of its own, which its workflows run in', async () => {
    const { url, events, calls } = await serve([route()]);
    await post(`${url}/things`, {});
    await post(`${url}/things`, {});
    expect(events.emitted.map(({ name, session }) => [name, session?.id])).toEqual([
      ['request.received', 's1'],
      ['request.completed', 's1'],
      ['request.received', 's2'],
      ['request.completed', 's2'],
    ]);
    expect(calls.workflows.map(({ session }) => session?.id)).toEqual(['s1', 's2']);
  });
});

describe('session mapping', () => {
  it("starts each request's session with the attributes the mapping gives", async () => {
    const seen: ExpressionContext[] = [];
    const session = resolver((context) => {
      seen.push(context);
      const { headers } = context.request as HttpRequest;
      return { tenant: headers['x-tenant-id'], region: (context.config as { region: string }).region };
    });
    const { url, events, calls, sessions } = await serve([route()], () => ({}), {
      session,
      config: { region: 'eu' },
    });
    const response = await fetch(`${url}/things`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant-id': 'acme' },
      body: JSON.stringify({ a: 1 }),
    });
    expect(response.status).toBe(200);
    expect(sessions.inputs).toEqual([{ values: { request: expect.objectContaining({ path: '/things' }) }, session }]);
    expect(seen).toMatchObject([{ request: { method: 'POST', path: '/things', body: { a: 1 } } }]);
    const expected = { id: 's1', tenant: 'acme', region: 'eu' };
    expect(events.emitted.map(({ session }) => session)).toEqual([expected, expected]);
    expect(calls.workflows[0]?.session).toEqual(expected);
  });

  it.each([
    ['throws', () => Promise.reject(new Error('no such header')), 'no such header'],
    ['gives a string', () => Promise.resolve('acme'), 'The session mapping did not give an object'],
  ])('handles the request with only the id, and reports it first, when the mapping %s', async (_, resolve, error) => {
    const { url, events } = await serve([route()], () => ({}), { session: { resolve } });
    expect((await post(`${url}/things`, {})).status).toBe(200);
    expect(events.emitted).toEqual([
      {
        name: 'session.unmapped',
        data: { route: 'my-route', method: 'POST', path: '/things', error },
        session: { id: 's1' },
      },
      expect.objectContaining({ name: 'request.received', session: { id: 's1' } }),
      expect.objectContaining({ name: 'request.completed', session: { id: 's1' } }),
    ]);
  });

  it('handles a request that matches no route in an execution too, reporting a failed mapping without a route', async () => {
    const resolve = () => Promise.reject(new Error('no such header'));
    const { url, events } = await serve([route()], () => ({}), { session: { resolve } });
    expect((await fetch(`${url}/other`)).status).toBe(404);
    expect(events.emitted).toEqual([
      {
        name: 'session.unmapped',
        data: { method: 'GET', path: '/other', error: 'no such header' },
        session: { id: 's1' },
      },
      expect.objectContaining({ name: 'request.unmatched', session: { id: 's1' } }),
    ]);
  });
});

describe('built-in responses', () => {
  it('replies 404 to a request that matches no route, and reports it', async () => {
    const { url, events, calls } = await serve([route()]);
    const response = await fetch(`${url}/other?secret=1`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ message: 'Not Found' });
    expect(calls.workflows).toEqual([]);
    expect(events.emitted).toMatchObject([
      { name: 'request.unmatched', data: { method: 'GET', path: '/other', statusCode: 404 }, session: { id: 's1' } },
    ]);
    expect(events.emitted[0]?.data).not.toHaveProperty('allow');
  });

  it('replies 405 to a request whose path matches a route of another method, with the methods it allows', async () => {
    const { url, events } = await serve([
      route({ method: 'POST', path: '/things/{id}' }),
      route({ method: 'GET', path: '/things/{id}' }),
    ]);
    const response = await fetch(`${url}/things/1?secret=1`, { method: 'DELETE' });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, POST, HEAD');
    expect(await response.json()).toEqual({ message: 'Method Not Allowed' });
    expect(events.emitted).toMatchObject([
      {
        name: 'request.unmatched',
        data: { method: 'DELETE', path: '/things/1', statusCode: 405, allow: ['GET', 'POST', 'HEAD'] },
      },
    ]);
  });

  it('replies 500 without starting the workflow when the mapping fails, a mistake in the script', async () => {
    const { url, events, calls } = await serve([
      route({
        handlers: [
          handler('my-workflow', {
            params: ({ request }) => {
              const body = (request as HttpRequest).body as { name: { first: string } };
              return { first: body.name.first };
            },
          }),
        ],
      }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(calls.workflows).toEqual([]);
    expect(events.outcomes()).toMatchObject([
      {
        name: 'request.failed',
        data: { reason: 'mapping', workflow: 'my-workflow', error: expect.any(String), statusCode: 500 },
      },
    ]);
  });

  it("replies 500 when the workflow rejects its parameters, a mistake in the script, without trying the handler's responders", async () => {
    const { url, events } = await serve(
      [route({ handlers: [handler('my-workflow', { responders: [responder('never', { statusCode: 418 })] })] })],
      () => {
        throw new WorkflowParamsError('my-workflow', [{ path: 'name', code: 'required', message: 'name is required' }]);
      },
    );
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.outcomes()).toMatchObject([
      {
        name: 'request.failed',
        data: {
          route: 'my-route',
          workflow: 'my-workflow',
          reason: 'parameters',
          problems: [{ path: 'name', code: 'required', message: 'name is required' }],
          statusCode: 500,
        },
      },
    ]);
  });

  it('replies 500 when an agent rejects its parameters, naming the agent', async () => {
    const { url, events } = await serve([route({ handlers: [handler('my-agent', { agent: true })] })], () => {
      throw new WorkflowParamsError('my-agent', [{ path: 'question', code: 'required', message: 'required' }]);
    });
    expect((await post(`${url}/things`, {})).status).toBe(500);
    expect(events.outcomes()).toMatchObject([
      { name: 'request.failed', data: { agent: 'my-agent', reason: 'parameters', statusCode: 500 } },
    ]);
  });

  it('replies 400 to a body that is not valid JSON', async () => {
    const { url, events, calls } = await serve([route()]);
    const response = await fetch(`${url}/things`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Bad Request' });
    expect(calls.workflows).toEqual([]);
    expect(events.emitted).toMatchObject([
      {
        name: 'request.malformed',
        data: { method: 'POST', path: '/things', statusCode: 400, error: expect.any(String) },
        session: { id: 's1' },
      },
    ]);
  });

  it('replies its own 400 to a path with a bad percent escape, in an execution of its own', async () => {
    const { url, events, calls } = await serve([route()]);
    const response = await fetch(`${url}/a/%zz?secret=1`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Bad Request' });
    expect(calls.workflows).toEqual([]);
    expect(events.emitted).toEqual([
      {
        name: 'request.malformed',
        data: {
          method: 'GET',
          path: '/a/%zz',
          statusCode: 400,
          error: "'/a/%zz' is not a valid url component",
          duration: expect.any(Number),
        },
        session: { id: 's1' },
      },
    ]);
  });

  it('logs no query string of a path with a bad percent escape whose request target names its host', async () => {
    const { port, events } = await serve([route()]);
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      answer += chunk;
    });
    const closed = new Promise((resolve) => socket.once('close', resolve));
    socket.end('GET http://x/a/%zz?secret=1 HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    await closed;
    expect(answer).toMatch(/^HTTP\/1\.1 400 /);
    expect(events.emitted).toMatchObject([
      { name: 'request.malformed', data: { statusCode: 400, error: "'/a/%zz' is not a valid url component" } },
    ]);
    expect(JSON.stringify(events.emitted)).not.toContain('secret');
  });

  it('replies 500 without details when the workflow fails, which reports the error itself', async () => {
    const { url, events, logs } = await serve([route()], () => {
      throw new Error('password=hunter2');
    });
    const before = logs.entries.length;
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"message":"Internal Server Error"}');
    expect(events.outcomes()).toEqual([
      expect.objectContaining({
        name: 'request.failed',
        data: expect.objectContaining({ reason: 'workflow', workflow: 'my-workflow', statusCode: 500 }),
      }),
    ]);
    expect(JSON.stringify(events.emitted)).not.toContain('hunter2');
    expect(logs.entries.slice(before)).toEqual([]);
  });

  it('replies 500 when no handler answers', async () => {
    const { url, events } = await serve([
      route({ handlers: [handler('w', { responders: [responder('never', { condition: () => false })] })] }),
    ]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(events.outcomes()).toMatchObject([{ name: 'request.failed', data: { reason: 'responder' } }]);
    expect(events.outcomes()[0]?.data).not.toHaveProperty('responder');
  });

  it('replies 500 without details when a responder fails, and reports which one', async () => {
    const broken = responder('broken', {
      body: () => {
        throw new Error('internal detail');
      },
    });
    const { url, events } = await serve([route({ handlers: [handler('w', { responders: [broken] })] })]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.outcomes()).toMatchObject([
      { name: 'request.failed', data: { reason: 'responder', responder: 'broken', error: 'internal detail' } },
    ]);
  });

  it('replies 500 when something fails unexpectedly, with the error in the system log', async () => {
    const throwing = new Handler({
      workflow: {
        kind: 'workflow',
        getWorkflowId: () => {
          throw new Error('handler bug');
        },
      } as unknown as WorkflowCall,
      responders: [responder('ok')],
    });
    const { url, events, logs } = await serve([route({ handlers: [throwing] })]);
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.outcomes()).toMatchObject([
      { name: 'request.failed', data: { route: 'my-route', reason: 'internal' } },
    ]);
    expect(events.outcomes()[0]?.data).not.toHaveProperty('error');
    expect(logs.entries).toContainEqual({
      level: 'error',
      message: 'A request failed unexpectedly',
      event: expect.objectContaining({
        listener: 'my-listener',
        route: 'my-route',
        error: 'handler bug',
        stack: expect.any(String),
      }),
    });
  });
});

describe('listener-level responders', () => {
  it("replace a built-in response by its id, with the execution's values, keeping its status", async () => {
    const notFound = responder('not-found', {
      body: ({ request, session }) => ({ missing: (request as HttpRequest).path, session }),
    });
    const { url, events } = await serve([route()], () => ({}), { responders: [notFound] });
    const response = await fetch(`${url}/other`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ missing: '/other', session: { id: 's1' } });
    expect(events.emitted).toMatchObject([{ name: 'request.unmatched', data: { responder: 'not-found' } }]);
  });

  it('replace a 400 for a body that is not valid JSON, and a 405, which keeps its Allow header', async () => {
    const responders = [
      responder('bad-request', { body: ({ workflow }) => ({ workflow: workflow ?? null }) }),
      responder('method-not-allowed', { statusCode: 404, headers: () => ({ 'x-why': 'method' }) }),
    ];
    const { url } = await serve([route()], () => ({}), { responders });
    const malformed = await fetch(`${url}/things`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ workflow: null });
    const wrong = await fetch(`${url}/things`);
    expect(wrong.status).toBe(404);
    expect(wrong.headers.get('allow')).toBe('POST');
    expect(wrong.headers.get('x-why')).toBe('method');
  });

  it('replace the 400 for a path with a bad percent escape with bad-request', async () => {
    const responders = [responder('bad-request', { body: ({ request }) => ({ path: (request as HttpRequest).path }) })];
    const { url, events } = await serve([route()], () => ({}), { responders });
    const response = await fetch(`${url}/a/%zz`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ path: '/a/%zz' });
    expect(events.emitted).toMatchObject([
      { name: 'request.malformed', data: { responder: 'bad-request', statusCode: 400 } },
    ]);
  });

  it('replace the 500 for parameters a workflow rejects with internal-server-error, not bad-request', async () => {
    const responders = [
      responder('bad-request', { body: () => ({ replaced: 'bad-request' }) }),
      responder('internal-server-error', { body: () => ({ replaced: 'internal-server-error' }) }),
    ];
    const { url, events } = await serve(
      [route()],
      () => {
        throw new WorkflowParamsError('my-workflow', [{ message: 'bad' }]);
      },
      { responders },
    );
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ replaced: 'internal-server-error' });
    expect(events.outcomes()).toMatchObject([
      { name: 'request.failed', data: { reason: 'parameters', responder: 'internal-server-error' } },
    ]);
  });

  it("replace a 500, and leave the built-in response alone when their condition doesn't hold", async () => {
    const responders = [
      responder('internal-server-error', {
        condition: ({ request }) => (request as HttpRequest).path === '/things',
        body: () => ({ sorry: true }),
      }),
      responder('unauthorized', { statusCode: 401 }),
    ];
    const { url } = await serve(
      [route(), route({ path: '/others' })],
      () => {
        throw new Error('down');
      },
      { responders },
    );
    const replaced = await post(`${url}/things`, {});
    expect(replaced.status).toBe(500);
    expect(await replaced.json()).toEqual({ sorry: true });
    const plain = await post(`${url}/others`, {});
    expect(await plain.json()).toEqual({ message: 'Internal Server Error' });
  });

  it('fail the request with the plain 500 when they fail themselves', async () => {
    const broken = responder('not-found', {
      body: () => {
        throw new Error('oops');
      },
    });
    const { url, events } = await serve([route()], () => ({}), { responders: [broken] });
    const response = await fetch(`${url}/other`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.emitted).toMatchObject([
      { name: 'request.failed', data: { reason: 'responder', responder: 'not-found', error: 'oops', statusCode: 500 } },
    ]);
  });

  it('fail the request for themselves, without the problems or the methods of the response they replace', async () => {
    const broken = (id: string) =>
      responder(id, {
        condition: () => {
          throw new Error('broken replacement');
        },
      });
    const { url, events } = await serve(
      [route({ handlers: [handler('first', { id: 'h' })] })],
      () => {
        throw new WorkflowParamsError('first', [{ path: 'id', message: 'is missing' }]);
      },
      { responders: [broken('internal-server-error'), broken('method-not-allowed')] },
    );
    expect((await post(`${url}/things`, {})).status).toBe(500);
    expect((await fetch(`${url}/things`)).status).toBe(500);
    expect(events.outcomes().map(({ data }) => data)).toEqual([
      {
        route: 'my-route',
        handler: 'h',
        workflow: 'first',
        reason: 'responder',
        responder: 'internal-server-error',
        error: 'broken replacement',
        method: 'POST',
        path: '/things',
        statusCode: 500,
        duration: expect.any(Number),
      },
      {
        reason: 'responder',
        responder: 'method-not-allowed',
        error: 'broken replacement',
        method: 'GET',
        path: '/things',
        statusCode: 500,
        duration: expect.any(Number),
      },
    ]);
  });
});

describe('a client that goes away before it is answered (LHTTP-021)', () => {
  // Posts to the listener, and closes the connection once `closing` has
  // resolved, without waiting for the answer.
  function postAndLeave(url: string, closing: Promise<void>): void {
    const request = httpRequest(`${url}/things`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    request.on('error', () => undefined);
    request.end('{}');
    void closing.then(() => request.destroy());
  }

  // Resolves once the listener has seen its client's connection close: the
  // listener forgets a connection when it closes, in the same turn as its
  // response's close, so it knows by then that the client has gone.
  async function left(listener: HttpListener): Promise<void> {
    const { connections } = listener as unknown as { connections: Map<unknown, number> };
    while (connections.size > 0) {
      await delay(5, undefined);
    }
  }

  // Resolves once the request's outcome has been reported.
  async function ended(events: Events): Promise<Emitted> {
    for (;;) {
      const outcome = events.outcomes()[0];
      if (outcome !== undefined) {
        return outcome;
      }
      await delay(5, undefined);
    }
  }

  it('starts no further handler, sends nothing, and ends the request as cancelled', async () => {
    let arrived: () => void = () => undefined;
    const arrival = new Promise<void>((resolve) => (arrived = resolve));
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const first = handler('first', {
      id: 'check',
      responders: [responder('denied', { condition: () => false, statusCode: 401 })],
    });
    const telemetry = new RecordingTelemetry();
    const { url, calls, events, listener } = await serve(
      [route({ handlers: [first, handler('second')] })],
      async (_params, id) => {
        if (id === 'first') {
          arrived();
          await released;
        }
        return {};
      },
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
    postAndLeave(url, arrival);
    await arrival;
    // The listener sees the connection close while the first workflow runs.
    await left(listener);
    release();
    expect(await ended(events)).toEqual({
      name: 'request.cancelled',
      data: {
        route: 'my-route',
        handler: 'check',
        workflow: 'first',
        method: 'POST',
        path: '/things',
        duration: expect.any(Number),
      },
      session: { id: 's1' },
    });
    expect(calls.workflows.map(({ id }) => id)).toEqual(['first']);
    // Nothing was sent, so the span has no status, and doesn't fail.
    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.outcome': 'cancelled' });
    expect(span?.attributes).not.toHaveProperty(['http.response.status_code']);
    expect(span?.failure).toBeUndefined();
  });

  it("starts no handler's call once it has gone, as while the call's point is paused", async () => {
    const recording = new RecordingDebugger();
    recording.pauseAt(({ name }) => name === 'call');
    const { url, calls, events, listener } = await serve([route({ handlers: [handler('first')] })], () => ({}), {
      debug: recording.handle('HttpListener', 'my-listener'),
    });
    let leave: () => void = () => undefined;
    postAndLeave(url, new Promise<void>((resolve) => (leave = resolve)));
    const paused = await recording.nextPause();
    leave();
    await left(listener);
    recording.resume(paused);
    expect(await ended(events)).toMatchObject({ name: 'request.cancelled', data: { workflow: 'first' } });
    expect(calls.workflows).toEqual([]);
  });

  it("ends the request as cancelled when it goes away while the reply's point is paused", async () => {
    const recording = new RecordingDebugger();
    recording.pauseAt(({ name }) => name === 'reply');
    const { url, calls, events, listener } = await serve([route({ handlers: [handler('first')] })], () => ({}), {
      debug: recording.handle('HttpListener', 'my-listener'),
    });
    let leave: () => void = () => undefined;
    postAndLeave(url, new Promise<void>((resolve) => (leave = resolve)));
    const paused = await recording.nextPause();
    leave();
    await left(listener);
    recording.resume(paused);
    expect(await ended(events)).toMatchObject({ name: 'request.cancelled', data: { workflow: 'first' } });
    expect(calls.workflows.map(({ id }) => id)).toEqual(['first']);
  });
});

// An error of a route's check, with one problem.
function checkError(where: CheckError['in'], path: string, code: string): CheckError {
  return { in: where, path, pointer: path === '' ? '' : `/${path}`, problems: [{ code, message: `${path} ${code}` }] };
}

describe("a route's check", () => {
  it('gives the handlers the request it accepts, such as with its values converted', async () => {
    const check: IRouteCheck = {
      checkRequest: (request) =>
        Promise.resolve({ kind: 'accepted', request: { ...request, query: { ...request.query, page: 2 } } }),
    };
    const { url, calls } = await serve([
      route({ check, handlers: [handler('my-workflow', { params: ({ request }) => (request as HttpRequest).query })] }),
    ]);
    await post(`${url}/things?page=2`, {});
    expect(calls.workflows[0]?.params).toEqual({ page: 2 });
  });

  it('answers a request it refuses with the response for its status, without the handlers, and gives the responders its errors', async () => {
    const errors = [checkError('query', 'page', 'type')];
    const check: IRouteCheck = {
      checkRequest: () => Promise.resolve({ kind: 'rejected', statusCode: 400, errors }),
    };
    const seen: unknown[] = [];
    const badRequest = responder('bad-request', {
      body: ({ errors: given }) => {
        seen.push(given);
        return { problems: (given as CheckError[]).length };
      },
    });
    const { url, calls, events } = await serve(
      [route({ check, fields: { route: 'r', operation: 'op' } })],
      () => ({}),
      {
        responders: [badRequest],
      },
    );
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ problems: 1 });
    expect(seen).toEqual([errors]);
    expect(calls.workflows).toEqual([]);
    expect(events.emitted).toMatchObject([
      { name: 'request.received', data: { route: 'r', operation: 'op' } },
      {
        name: 'request.rejected',
        data: {
          route: 'r',
          operation: 'op',
          reason: 'validation',
          responder: 'bad-request',
          problems: [{ in: 'query', path: 'page', code: 'type', message: 'page type' }],
          statusCode: 400,
        },
      },
    ]);
  });

  it('puts its errors in the body of the response the listener gives itself, when the options say so', async () => {
    const errors = [{ ...checkError('header', '', 'contentType'), name: 'content-type' }];
    const check: IRouteCheck = {
      checkRequest: () => Promise.resolve({ kind: 'rejected', statusCode: 415, errors }),
    };
    const withErrors = await serve([route({ check })], () => ({}), { listener: { errorsInBody: true } });
    const response = await post(`${withErrors.url}/things`, {});
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ message: 'Unsupported Media Type', errors });
    const without = await serve([route({ check })]);
    expect(await (await post(`${without.url}/things`, {})).json()).toEqual({ message: 'Unsupported Media Type' });
  });

  it('answers 501 for a route that nothing implements, which a responder of the options can replace', async () => {
    const check: IRouteCheck = { checkRequest: () => Promise.resolve({ kind: 'unimplemented' }) };
    const plain = await serve([route({ check, handlers: [], fields: { operation: 'op' } })]);
    const response = await post(`${plain.url}/things`, {});
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ message: 'Not Implemented' });
    expect(plain.events.outcomes()).toMatchObject([
      { name: 'request.unmatched', data: { operation: 'op', statusCode: 501 } },
    ]);
    expect(plain.events.outcomes()[0]?.data).not.toHaveProperty('route');

    const replaced = await serve([route({ check, handlers: [] })], () => ({}), {
      listener: { builtInResponses: { 'not-implemented': 501 } },
      responders: [responder('not-implemented', { body: () => ({ soon: true }) })],
    });
    const later = await post(`${replaced.url}/things`, {});
    expect(later.status).toBe(501);
    expect(await later.json()).toEqual({ soon: true });
  });

  it('fails the request unexpectedly when it fails itself', async () => {
    const check: IRouteCheck = { checkRequest: () => Promise.reject(new Error('broken')) };
    const { url, events, logs } = await serve([route({ check })]);
    expect((await post(`${url}/things`, {})).status).toBe(500);
    expect(events.outcomes()).toMatchObject([{ name: 'request.failed', data: { reason: 'internal' } }]);
    expect(logs.entries.find(({ level }) => level === 'error')?.event).toMatchObject({ error: 'broken' });
  });
});

describe("a route's check of responses", () => {
  const accept: IRouteCheck['checkRequest'] = (request) => Promise.resolve({ kind: 'accepted', request });

  it('sends a response it accepts, telling it where the response came from', async () => {
    const origins: string[] = [];
    const check: IRouteCheck = {
      checkRequest: accept,
      checkResponse: (_response, origin) => {
        origins.push(origin);
        return Promise.resolve({ kind: 'accepted' });
      },
    };
    const { url } = await serve(
      [
        route({ check }),
        route({
          path: '/rejected',
          check: { ...check, checkRequest: () => Promise.resolve({ kind: 'rejected', statusCode: 400, errors: [] }) },
        }),
      ],
      () => ({}),
      { responders: [responder('bad-request', { body: () => ({ bad: true }) })] },
    );
    expect(await (await post(`${url}/things`, {})).json()).toEqual({ done: true });
    expect(await (await post(`${url}/rejected`, {})).json()).toEqual({ bad: true });
    expect(origins).toEqual(['responder', 'replacement']);
  });

  it("doesn't check the responses the listener gives itself", async () => {
    const checked: number[] = [];
    const check: IRouteCheck = {
      checkRequest: () => Promise.resolve({ kind: 'rejected', statusCode: 400, errors: [] }),
      checkResponse: (response) => {
        checked.push(response.statusCode);
        return Promise.resolve({ kind: 'accepted' });
      },
    };
    const { url } = await serve([route({ check })]);
    expect((await post(`${url}/things`, {})).status).toBe(400);
    expect(checked).toEqual([]);
  });

  it('answers 500 instead of a response it refuses, and reports it as an outcome of its own, with what was wrong', async () => {
    let checks = 0;
    const check: IRouteCheck = {
      checkRequest: accept,
      checkResponse: () => {
        checks += 1;
        return Promise.resolve({ kind: 'rejected', errors: [checkError('body', 'id', 'required')] });
      },
    };
    const { url, events } = await serve(
      [
        route({
          check,
          handlers: [handler('my-workflow', { responders: [responder('created', { statusCode: 201 })] })],
        }),
      ],
      () => ({}),
      { responders: [responder('internal-server-error', { body: () => ({ sorry: true }) })] },
    );
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ sorry: true });
    // The 500 that replaces it is not checked again.
    expect(checks).toBe(1);
    expect(events.outcomes()).toMatchObject([
      {
        name: 'response.invalid',
        data: {
          route: 'my-route',
          workflow: 'my-workflow',
          responder: 'created',
          status: 201,
          problems: [{ in: 'body', path: 'id', code: 'required' }],
          statusCode: 500,
        },
      },
    ]);
    expect(events.outcomes()[0]?.data).not.toHaveProperty('reason');
  });

  it('fails the request with the plain 500 when the responder that replaces the 500 fails itself', async () => {
    const check: IRouteCheck = {
      checkRequest: accept,
      checkResponse: () => Promise.resolve({ kind: 'rejected', errors: [] }),
    };
    const broken = responder('internal-server-error', {
      body: () => {
        throw new Error('oops');
      },
    });
    const { url, events } = await serve([route({ check })], () => ({}), { responders: [broken] });
    const response = await post(`${url}/things`, {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.outcomes()).toMatchObject([
      { name: 'request.failed', data: { reason: 'responder', responder: 'internal-server-error', error: 'oops' } },
    ]);
    // What the response it was replacing was invalid for is not the reason.
    expect(events.outcomes()[0]?.data).not.toHaveProperty('problems');
    expect(events.outcomes()[0]?.data).not.toHaveProperty('status');
  });

  it('fails the request unexpectedly when it fails itself', async () => {
    const check: IRouteCheck = { checkRequest: accept, checkResponse: () => Promise.reject(new Error('broken')) };
    const { url, events, logs } = await serve([route({ check })]);
    expect((await post(`${url}/things`, {})).status).toBe(500);
    expect(events.outcomes()).toMatchObject([{ name: 'request.failed', data: { reason: 'internal' } }]);
    expect(logs.entries.find(({ level }) => level === 'error')?.event).toMatchObject({ error: 'broken' });
  });
});

describe('the options of a listener built on this one', () => {
  it('name it in its log messages', async () => {
    const { logs, listener } = await serve([route()], () => ({}), { listener: { name: 'OpenAPI' } });
    await listener.stop();
    expect(logs.entries.map(({ message }) => message)).toEqual([
      'The OpenAPI listener started',
      'The OpenAPI listener stopped',
    ]);
  });

  it('give the message of the 400 for a body the listener can not read, which bad-request does not replace', async () => {
    const { url, events } = await serve([route()], () => ({}), {
      listener: { malformedBodyMessage: 'Malformed request body' },
      responders: [responder('bad-request', { body: () => ({ replaced: true }) })],
    });
    const json = (body: string) =>
      fetch(`${url}/things`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    for (const body of ['{"a":1,}', '']) {
      const response = await json(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: 'Malformed request body' });
    }
    expect(events.emitted.map(({ name }) => name)).toEqual(['request.malformed', 'request.malformed']);
    expect(events.emitted[0]?.data).not.toHaveProperty('responder');
    // Another response the server gives itself keeps its reason phrase.
    const large = await serve([route()], () => ({}), { listener: { malformedBodyMessage: 'Malformed request body' } });
    expect(await postTooLarge(`${large.url}/things`)).toEqual([413, { message: 'Payload Too Large' }]);
  });

  it('give expressions errors in every execution, undefined unless a check refused the request', async () => {
    const seen: boolean[] = [];
    const reads = (name: string) =>
      responder(name, {
        body: (context) => {
          seen.push(Object.hasOwn(context, 'errors') && context.errors === undefined);
          return {};
        },
      });
    const { url } = await serve([route()], () => ({}), {
      listener: { errorsInScope: true },
      responders: [reads('not-found'), reads('bad-request')],
    });
    await fetch(`${url}/other`);
    await fetch(`${url}/things`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
    expect(seen).toEqual([true, true]);
    const without = await serve([route()], () => ({}), { responders: [reads('not-found')] });
    await fetch(`${without.url}/other`);
    expect(seen).toEqual([true, true, false]);
  });

  it('read a body of every media type, JSON for those that say they are JSON', async () => {
    const bodies: unknown[] = [];
    const check: IRouteCheck = {
      checkRequest: (request) => {
        bodies.push(request.body);
        return Promise.resolve({ kind: 'accepted', request });
      },
    };
    const { url } = await serve([route({ check })], () => ({}), { listener: { anyMediaType: true } });
    const send = (type: string, body: string) =>
      fetch(`${url}/things`, { method: 'POST', headers: { 'content-type': type }, body });
    expect((await send('application/problem+json; charset=utf-8', '{"a":1}')).status).toBe(200);
    expect((await send('application/xml', '<a/>')).status).toBe(200);
    expect((await send('application/merge-patch+json', '{')).status).toBe(400);
    expect(bodies[0]).toEqual({ a: 1 });
    expect(Buffer.from(bodies[1] as Uint8Array).toString()).toBe('<a/>');
  });
});

describe('lifecycle', () => {
  it('exposes its id, description, type, config and routes', () => {
    const config = { port: 8080 };
    const { listener } = listenerOf('a', 'An API', config);
    expect(listener.getId()).toBe('a');
    expect(listener.getDescription()).toBe('An API');
    expect(listener.getType()).toBe('HttpListener');
    expect(listener.getConfig()).toBe(config);
    listener.setRoutes(undefined);
    expect(listener.getRoutes()).toEqual([]);
  });

  it('rejects start when it cannot listen', async () => {
    const { port } = await serve([route()]);
    const { listener: second } = listenerOf('second', undefined, { port, host: '127.0.0.1' });
    await expect(second.start(contextOf())).rejects.toThrow(
      `The HTTP listener 'second' cannot listen on 127.0.0.1:${port}`,
    );
  });

  it('rejects a second start', async () => {
    const { listener } = await serve([route()]);
    await expect(listener.start(contextOf())).rejects.toThrow("The HTTP listener 'my-listener' is already started");
  });

  it('rejects two routes with the same method and path', async () => {
    const { listener } = listenerOf('twice', undefined, { port: 0, host: '127.0.0.1' });
    listener.setRoutes([route(), route()]);
    await expect(listener.start(contextOf())).rejects.toThrow();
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

  it('answers a request in flight on stop with Connection: close, and stops with the answer', async () => {
    let release: () => void = () => undefined;
    let arrived: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const { url, port, listener, logs } = await serve(
      [route()],
      async () => {
        arrived();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {};
      },
      { drainTimeout: 60_000 },
    );
    // fetch keeps a connection for its next request, unless told not to.
    const response = post(`${url}/things`, {});
    await inFlight;
    const stopped = listener.stop();
    await refusing(port);
    release();
    const answer = await response;
    expect(answer.status).toBe(200);
    expect(answer.headers.get('connection')).toBe('close');
    await answer.text();
    // The stop ends once the connection does, long before the drain timeout.
    expect(await Promise.race([stopped.then(() => 'stopped'), delay(2_000, 'still draining')])).toBe('stopped');
    expect(logs.entries).not.toContainEqual(expect.objectContaining({ level: 'warn' }));
  });

  it('answers a path with a bad percent escape in flight on stop with Connection: close', async () => {
    let release: () => void = () => undefined;
    let arrived: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    // The session mapping holds the request until the listener stops.
    const session: IResolver = {
      resolve: async () => {
        arrived();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {};
      },
    };
    const { url, port, listener } = await serve([route()], () => ({}), { drainTimeout: 60_000, session });
    const response = fetch(`${url}/a/%zz`);
    await inFlight;
    const stopped = listener.stop();
    await refusing(port);
    release();
    const answer = await response;
    expect(answer.status).toBe(400);
    expect(answer.headers.get('connection')).toBe('close');
    await answer.text();
    await stopped;
  });

  it('closes a connection that has carried no request when it stops, rather than wait for it', async () => {
    const { url, port, listener, logs } = await serve([route()], () => ({}), { drainTimeout: 60_000 });
    // One kept alive after a request, and one that has carried none, as a
    // browser's spare connection.
    expect((await post(`${url}/things`, {})).status).toBe(200);
    const spare = connect(port, '127.0.0.1');
    spare.on('error', () => undefined);
    const closed = new Promise((resolve) => spare.once('close', resolve));
    await new Promise((resolve) => spare.once('connect', resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const stopped = listener.stop();
    expect(await Promise.race([stopped.then(() => 'stopped'), delay(2_000, 'still draining')])).toBe('stopped');
    await closed;
    expect(logs.entries).not.toContainEqual(expect.objectContaining({ level: 'warn' }));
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
      { drainTimeout: 50 },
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

describe('a request it is given to handle (inject)', () => {
  it('runs it through the routes without listening, and gives the response, its JSON body parsed', async () => {
    const { listener, events } = listenerOf('my-listener', undefined, { port: 0, host: '127.0.0.1' });
    const seen: WorkflowRequest[] = [];
    listener.setRoutes([
      route({
        path: '/things/{id}',
        handlers: [
          handler('my-workflow', {
            params: ({ request }) => {
              const { params, query, headers, body } = request as HttpRequest;
              return { id: params.id, page: query.page, tag: headers['x-tag'], body };
            },
            responders: [responder('ok', { statusCode: 201, body: ({ workflow }) => workflow })],
          }),
        ],
      }),
    ]);
    const workflowResolver: WorkflowResolver = (_id, params) => {
      seen.push(params);
      return Promise.resolve({ made: true });
    };
    const reply = await listener.inject(contextOf(undefined, workflowResolver), {
      method: 'post',
      path: '/things/7',
      query: { page: 2 },
      headers: { 'X-Tag': 'blue' },
      body: { name: 'Ada' },
    });
    expect(reply).toMatchObject({ statusCode: 201, body: { made: true } });
    expect(reply.headers['content-type']).toContain('application/json');
    expect(seen).toEqual([{ id: '7', page: '2', tag: 'blue', body: { name: 'Ada' } }]);
    expect(events.emitted.map(({ name }) => name)).toEqual(['request.received', 'request.completed']);
    // It never listens, so it can still start.
    await listener.start(contextOf());
    running.push(listener);
  });

  it('answers a request that matches no route, sends a text body as text, and gives no body as null', async () => {
    const { listener } = listenerOf('my-listener', undefined, { port: 9 });
    listener.setRoutes([
      route({
        handlers: [
          handler('my-workflow', {
            params: ({ request }) => ({ body: (request as HttpRequest).body }),
            responders: [responder('empty', { statusCode: 204 })],
          }),
        ],
      }),
    ]);
    expect(await listener.inject(contextOf(), { method: 'GET', path: '/nothing' })).toMatchObject({
      statusCode: 404,
      body: { message: 'Not Found' },
    });
    expect(await listener.inject(contextOf(), { method: 'POST', path: '/things', body: 'plain' })).toMatchObject({
      statusCode: 204,
      body: null,
    });
  });

  it('answers a path with a bad percent escape with its own 400, or the bad-request responder', async () => {
    const { listener, events } = listenerOf('my-listener', undefined, { port: 9 });
    listener.setRoutes([route()]);
    expect(await listener.inject(contextOf(), { method: 'GET', path: '/a/%zz' })).toMatchObject({
      statusCode: 400,
      body: { message: 'Bad Request' },
    });
    listener.setResponders([responder('bad-request', { body: () => ({ replaced: true }) })]);
    expect(await listener.inject(contextOf(), { method: 'GET', path: '/a/%zz' })).toMatchObject({
      statusCode: 400,
      body: { replaced: true },
    });
    expect(events.emitted).toMatchObject([
      { name: 'request.malformed', data: { method: 'GET', path: '/a/%zz', statusCode: 400 } },
      { name: 'request.malformed', data: { responder: 'bad-request', statusCode: 400 } },
    ]);
  });

  it('answers a path parameter longer than the server takes with its own 414', async () => {
    const { listener, events } = listenerOf('my-listener', undefined, { port: 9 });
    listener.setRoutes([route({ method: 'GET', path: '/things/{id}' })]);
    expect(await listener.inject(contextOf(), { method: 'GET', path: `/things/${'x'.repeat(101)}` })).toMatchObject({
      statusCode: 414,
      body: { message: 'URI Too Long' },
    });
    expect(events.emitted).toMatchObject([{ name: 'request.malformed', data: { method: 'GET', statusCode: 414 } }]);
  });

  it('answers 500 to a path with a bad percent escape whose execution fails, with the error in the system log', async () => {
    const logs = new Logs();
    const { listener } = listenerOf('my-listener', undefined, { port: 9 }, { logs });
    listener.setRoutes([route()]);
    const context = { ...contextOf(), execute: () => Promise.reject(new Error('no execution')) };
    expect(await listener.inject(context, { method: 'GET', path: '/a/%zz?secret=1' })).toMatchObject({
      statusCode: 500,
      body: { message: 'Internal Server Error' },
    });
    expect(logs.entries).toContainEqual({
      level: 'error',
      message: 'A request failed unexpectedly',
      event: expect.objectContaining({ listener: 'my-listener', path: '/a/%zz', error: 'no execution' }),
    });
  });

  it('keeps a body that is not JSON as text, and refuses an event that is not a request', async () => {
    const { listener } = listenerOf('my-listener', undefined, { port: 9 });
    listener.setRoutes([
      route({
        handlers: [
          handler('my-workflow', {
            responders: [responder('text', { headers: () => ({ 'content-type': 'text/plain' }), body: () => 'hello' })],
          }),
        ],
      }),
    ]);
    expect(
      await listener.inject(contextOf(), { method: 'POST', path: '/things', headers: { multi: ['a', 'b'] } }),
    ).toMatchObject({
      statusCode: 200,
      body: 'hello',
    });
    await expect(listener.inject(contextOf(), { path: '/things' })).rejects.toThrow(
      'A request to handle needs a method and a path',
    );
    await expect(listener.inject(contextOf(), null)).rejects.toThrow('A request to handle needs a method and a path');
  });

  it('keeps a JSON body that is not valid JSON as text', async () => {
    const { listener } = listenerOf('my-listener', undefined, { port: 9 });
    listener.setRoutes([
      route({
        handlers: [
          handler('my-workflow', {
            responders: [
              responder('broken', { headers: () => ({ 'content-type': 'application/json' }), body: () => '{not json' }),
            ],
          }),
        ],
      }),
    ]);
    const reply = await listener.inject(contextOf(), { method: 'POST', path: '/things' });
    expect(typeof reply.body).toBe('string');
  });
});

// Where a block of a test's script is written: the line counted from 0, as
// `$source` gives it.
const at = (line: number): SourceLocation => ({ file: '/app/index.tess', importChain: [], line, column: 6 });

// Each span, in the order they started, with the name of its parent, and how
// it failed, if it did.
function tree(telemetry: RecordingTelemetry): [string, string | undefined, unknown][] {
  return telemetry.spans.map((span) => [
    span.name,
    telemetry.spans.find(({ spanId }) => spanId === span.parentSpanId)?.name,
    span.failure,
  ]);
}

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
  const PARENT_ID = '00f067aa0ba902b7';

  it('handles a request in a server span named for the listener, in which its route, handler and responder have spans', async () => {
    const telemetry = new RecordingTelemetry();
    const inside: (string | undefined)[] = [];
    const ok = responder('ok', { body: () => ({ done: true }), source: at(10) });
    const { url, port } = await serve(
      [
        route({
          path: '/things/{id}',
          source: at(4),
          handlers: [handler('my-workflow', { id: 'main', responders: [ok], source: at(6) })],
        }),
      ],
      () => {
        inside.push(telemetry.current()?.spanId);
        return {};
      },
      { telemetry: telemetry.handle('HttpListener', 'my-listener'), source: at(1) },
    );
    const response = await fetch(`${url}/things/7?secret=1`, { method: 'POST' });
    expect(response.status).toBe(200);

    const [request, taken, main] = telemetry.spans;
    const component = { 'tessere.component.type': 'HttpListener', 'tessere.component.id': 'my-listener' };
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'HttpListener(my-listener)',
        kind: 'server',
        parentSpanId: undefined,
        attributes: {
          ...component,
          'tessere.block.type': 'HttpListener',
          'tessere.block.id': 'my-listener',
          'code.file.path': '/app/index.tess',
          'code.line.number': 2,
          'http.request.method': 'POST',
          'http.route': '/things/{id}',
          'url.path': '/things/7',
          'url.scheme': 'http',
          'server.port': port,
          'tessere.session.id': 's1',
          'tessere.route.id': 'my-route',
          'http.response.status_code': 200,
          'tessere.handler.id': 'main',
        },
        failure: undefined,
      }),
      expect.objectContaining({
        name: 'Route(my-route)',
        kind: 'internal',
        parentSpanId: request?.spanId,
        attributes: {
          ...component,
          'tessere.block.type': 'Route',
          'tessere.block.id': 'my-route',
          'code.file.path': '/app/index.tess',
          'code.line.number': 5,
        },
        failure: undefined,
      }),
      expect.objectContaining({
        name: 'Handler(main)',
        kind: 'internal',
        parentSpanId: taken?.spanId,
        attributes: {
          ...component,
          'tessere.block.type': 'Handler',
          'tessere.block.id': 'main',
          'code.file.path': '/app/index.tess',
          'code.line.number': 7,
        },
        failure: undefined,
      }),
      // Without a condition, it has no tessere.condition.
      expect.objectContaining({
        name: 'Responder(ok)',
        kind: 'internal',
        parentSpanId: main?.spanId,
        attributes: {
          ...component,
          'tessere.block.type': 'Responder',
          'tessere.block.id': 'ok',
          'code.file.path': '/app/index.tess',
          'code.line.number': 11,
        },
        failure: undefined,
      }),
    ]);
    // The workflow runs in its handler's span, so that its own is a child of it.
    expect(inside).toEqual([main?.spanId]);
    for (const span of telemetry.spans) {
      expect(span.endTime).toBeGreaterThanOrEqual(span.startTime);
    }
    expect(request?.endTime).toBeGreaterThanOrEqual(taken?.endTime ?? Infinity);
  });

  it('puts the session values traced names on the span, and only those (LSN-011)', async () => {
    const telemetry = new RecordingTelemetry();
    const session = resolver(({ request }) => ({
      correlationId: (request as { headers: Record<string, string> }).headers['x-correlation-id'],
      customer: 'Ada',
    }));
    const { url } = await serve([route()], () => ({}), {
      session,
      traced: ['correlationId'],
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
    });
    await fetch(`${url}/things`, { method: 'POST', headers: { 'x-correlation-id': 'c-1' } });

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1', 'tessere.session.correlationId': 'c-1' });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
    // Metrics never carry them (OBS-009).
    for (const { attributes } of telemetry.values('http.server.request.duration')) {
      expect(Object.keys(attributes).filter((name) => name.startsWith('tessere.session.'))).toEqual([]);
    }
  });

  it("continues the trace of the request's traceparent", async () => {
    const telemetry = new RecordingTelemetry();
    const { url } = await serve([route()], () => ({}), { telemetry: telemetry.handle('HttpListener', 'my-listener') });
    await fetch(`${url}/things`, {
      method: 'POST',
      headers: { traceparent: `00-${TRACE_ID}-${PARENT_ID}-01` },
    });
    expect(telemetry.spans[0]).toEqual(
      expect.objectContaining({ traceId: TRACE_ID, parentSpanId: PARENT_ID, remoteParent: true }),
    );
  });

  it('fails the span of a request answered with a 5xx, and of its route, and not of one answered with a 4xx', async () => {
    const telemetry = new RecordingTelemetry();
    const { url } = await serve(
      [
        route({ id: 'broken', path: '/broken', handlers: [handler('broken')] }),
        route({ id: 'rejected', path: '/rejected', handlers: [handler('rejected')] }),
        route({
          id: 'bad',
          path: '/bad',
          handlers: [handler('bad', { responders: [responder('refused', { statusCode: 400 })] })],
        }),
      ],
      (_params, id) => {
        if (id === 'broken') {
          throw new Error('the workflow failed');
        }
        if (id === 'rejected') {
          throw new WorkflowParamsError('rejected', []);
        }
        return {};
      },
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
    expect((await fetch(`${url}/broken`, { method: 'POST' })).status).toBe(500);
    expect((await fetch(`${url}/rejected`, { method: 'POST' })).status).toBe(500);
    expect((await fetch(`${url}/bad`, { method: 'POST' })).status).toBe(400);

    const [broken, rejected, bad] = telemetry.named('HttpListener(my-listener)');
    expect(broken?.failure).toEqual({ type: '500' });
    expect(broken?.attributes['http.response.status_code']).toBe(500);
    expect(rejected?.failure).toEqual({ type: '500' });
    expect(bad?.failure).toBeUndefined();
    expect(bad?.attributes['http.response.status_code']).toBe(400);
    // The route mirrors its request: a 5xx fails it, with the same error.type.
    // The handler fails with what its call failed with, which passed through it.
    expect(tree(telemetry).slice(1)).toEqual([
      ['Route(broken)', 'HttpListener(my-listener)', { type: '500' }],
      ['Handler', 'Route(broken)', { type: 'Error', message: 'the workflow failed' }],
      ['HttpListener(my-listener)', undefined, { type: '500' }],
      ['Route(rejected)', 'HttpListener(my-listener)', { type: '500' }],
      [
        'Handler',
        'Route(rejected)',
        { type: 'WORKFLOW_INVALID_PARAMS', message: "The parameters of workflow 'rejected' are not valid: " },
      ],
      ['HttpListener(my-listener)', undefined, undefined],
      ['Route(bad)', 'HttpListener(my-listener)', undefined],
      ['Handler', 'Route(bad)', undefined],
      ['Responder(refused)', 'Handler', undefined],
    ]);
  });

  it('names the span of a request that matches no route for the listener, with no span of a route', async () => {
    const telemetry = new RecordingTelemetry();
    const { url } = await serve([route()], () => ({}), { telemetry: telemetry.handle('HttpListener', 'my-listener') });
    expect((await fetch(`${url}/nowhere`)).status).toBe(404);
    expect(tree(telemetry)).toEqual([['HttpListener(my-listener)', undefined, undefined]]);
    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({
      'tessere.block.type': 'HttpListener',
      'tessere.block.id': 'my-listener',
      'http.request.method': 'GET',
      'http.response.status_code': 404,
    });
    expect(span?.attributes['http.route']).toBeUndefined();
    // A listener built in code has no source.
    expect(span?.attributes).not.toHaveProperty(['code.line.number']);
  });

  it('names the span of a request for the type of a listener built on it, which it gives', async () => {
    const telemetry = new RecordingTelemetry();
    const { url } = await serve([route()], () => ({}), {
      telemetry: telemetry.handle('OpenApiListener', 'my-listener'),
      listener: { type: 'OpenApiListener' },
    });
    expect((await fetch(`${url}/things`, { method: 'POST' })).status).toBe(200);
    expect(telemetry.spans[0]?.name).toBe('OpenApiListener(my-listener)');
    expect(telemetry.spans[0]?.attributes['tessere.block.type']).toBe('OpenApiListener');
  });

  it('records the duration of each request, and how many are in progress', async () => {
    const telemetry = new RecordingTelemetry();
    const { url } = await serve([route()], () => ({}), { telemetry: telemetry.handle('HttpListener', 'my-listener') });
    await fetch(`${url}/things`, { method: 'POST' });
    await fetch(`${url}/nowhere`);

    const durations = telemetry.values('http.server.request.duration');
    expect(durations.map(({ attributes }) => attributes)).toEqual([
      {
        'http.request.method': 'POST',
        'http.route': '/things',
        'http.response.status_code': 200,
        'url.scheme': 'http',
        'tessere.component.id': 'my-listener',
      },
      {
        'http.request.method': 'GET',
        'http.response.status_code': 404,
        'url.scheme': 'http',
        'tessere.component.id': 'my-listener',
      },
    ]);
    expect(durations[0]?.options).toEqual({ description: 'Duration of HTTP server requests', duration: true });
    expect(telemetry.values('http.server.active_requests').map(({ value }) => value)).toEqual([1, -1, 1, -1]);
  });

  it('records no telemetry while it is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const check = validator('check', { condition: () => true });
    const lookup = handler('my-workflow', {
      id: 'lookup',
      validators: [check],
      responders: [responder('missing', { condition: () => false }), responder('ok')],
    });
    const { url } = await serve([route({ handlers: [lookup] })], () => ({}), {
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
      handlers: [lookup],
      validators: [check],
      responders: [responder('not-found', { statusCode: 404 })],
    });
    const response = await fetch(`${url}/things`, {
      method: 'POST',
      headers: { traceparent: `00-${TRACE_ID}-${PARENT_ID}-01` },
    });
    expect(response.status).toBe(200);
    expect((await fetch(`${url}/nowhere`)).status).toBe(404);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('records nothing without telemetry', async () => {
    const { url } = await serve([route()]);
    expect((await fetch(`${url}/things`, { method: 'POST' })).status).toBe(200);
  });
});

// A resolver that says what it reads, as the builder's do, for a traced map
// whose masks depend on it.
function reading(reads: readonly string[], read: Read): IResolver {
  return { ...resolver(read), reads, readsComplete: true };
}

// What a call's `$target` is to the listener: a workflow or an agent that
// describes its result, and whether it holds anything sensitive.
function target(id: string, result: Schema | undefined, holdsSensitive?: boolean): IWorkflow {
  return {
    getId: () => id,
    getDescription: () => undefined,
    getSignature: () => ({ id, result, holdsSensitive }),
    run: () => Promise.resolve({}),
  };
}

// A payment's result, whose card number is sensitive.
const PAYMENT: Schema = {
  type: 'object',
  properties: [
    { name: 'id', schema: { type: 'string' } },
    {
      name: 'card',
      schema: {
        type: 'object',
        properties: [
          { name: 'number', schema: { type: 'string', sensitive: true } },
          { name: 'brand', schema: { type: 'string' } },
        ],
      },
    },
    { name: 'details', schema: { type: 'any' } },
  ],
};

describe('detail in traces (OBS-012 to OBS-014)', () => {
  // What a request carries that its span may capture: a query with a token,
  // a header the operator names, and one that holds credentials.
  const HEADERS = { 'x-request-id': 'r-1', authorization: 'Bearer s3cret', 'content-type': 'application/json' };

  async function refusing(telemetry: RecordingTelemetry) {
    return serve(
      [
        route({
          id: 'order',
          method: 'POST',
          path: '/orders/{id}',
          handlers: [
            handler('find', {
              responders: [
                responder('missing', {
                  statusCode: 404,
                  headers: () => ({ 'x-request-id': 'r-1', 'set-cookie': 'session=1' }),
                  body: () => ({ message: 'No such order' }),
                }),
              ],
            }),
          ],
        }),
        route({ id: 'found', method: 'GET', path: '/orders/{id}' }),
      ],
      () => ({}),
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
  }

  it("captures what a request that a route refuses with a 4xx received and answered, under 'failed', on its span, which it doesn't fail", async () => {
    const telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      headers: ['X-Request-Id', 'authorization', 'set-cookie'],
    });
    const { url } = await refusing(telemetry);
    const response = await fetch(`${url}/orders/9?token=abc&page=2`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ note: 'urgent' }),
    });
    expect(response.status).toBe(404);

    const [request] = telemetry.named('HttpListener(my-listener)');
    expect(request?.failure).toBeUndefined();
    expect(request?.refused).toBe(true);
    expect(telemetry.named('Route(order)')[0]?.refused).toBe(true);
    expect(request?.attributes).toMatchObject({
      'url.query': 'token=REDACTED&page=2',
      'http.request.header.x-request-id': ['r-1'],
      'http.request.body.content': '{"note":"urgent"}',
      'http.response.header.x-request-id': ['r-1'],
      'http.response.body.content': '{"message":"No such order"}',
    });
    expect(request?.attributes['http.response.header.content-type']).toBeUndefined();
    // Credentials never, even when the operator names them (OBS-012).
    expect(JSON.stringify(request?.attributes)).not.toMatch(/s3cret|session=1|authorization|set-cookie/);
    // The route's span captures nothing of its own.
    expect(telemetry.named('Route(order)')[0]?.captured).toEqual([]);
  });

  it("captures nothing of a request answered with a 2xx under 'failed', and builds nothing for it", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: 'all' });
    const { url } = await refusing(telemetry);
    expect((await fetch(`${url}/orders/1`, { headers: HEADERS })).status).toBe(200);

    const [request] = telemetry.spans;
    expect(request?.refused).toBe(false);
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    expect(Object.keys(request?.attributes ?? {}).filter((name) => name.startsWith('http.request.'))).toEqual([
      'http.request.method',
    ]);
  });

  it("captures a request answered with a 2xx under 'always', with the headers of its response as they were sent", async () => {
    const telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      when: 'always',
      headers: ['content-type'],
    });
    const { url } = await refusing(telemetry);
    expect((await fetch(`${url}/orders/1`, { headers: HEADERS })).status).toBe(200);

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'http.request.header.content-type': ['application/json'],
      'http.response.header.content-type': ['application/json; charset=utf-8'],
      'http.response.body.content': '{"done":true}',
    });
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['url.query']);
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['http.request.body.content']);
  });

  it("captures a request that no route takes only under 'always', since anyone can send one", async () => {
    for (const when of ['failed', 'always'] as const) {
      const telemetry = new RecordingTelemetry(true, { capture: ['requests'], when });
      const { url } = await refusing(telemetry);
      expect((await fetch(`${url}/nowhere?key=k`)).status).toBe(404);

      const [request] = telemetry.spans;
      expect(request?.refused).toBe(false);
      if (when === 'failed') {
        expect(telemetry.capturesBuilt).toBe(0);
      } else {
        expect(request?.attributes).toMatchObject({
          'url.query': 'key=REDACTED',
          'http.response.body.content': '{"message":"Not Found"}',
        });
      }
    }
  });

  it("captures a request answered with a 5xx under 'failed'", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    const { url } = await serve(
      [route()],
      () => {
        throw new Error('the workflow failed');
      },
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
    expect((await post(`${url}/things`, { n: 1 })).status).toBe(500);

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'http.request.body.content': '{"n":1}',
      'http.response.body.content': '{"message":"Internal Server Error"}',
    });
  });

  it('marks the span of a validator that refuses a request refused, and captures the request', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    const positive = validator('positive', {
      condition: ({ request }) => ((request as HttpRequest).body as { n: number }).n > 0,
      statusCode: 422,
    });
    const { url } = await serve(
      [
        route({
          handlers: [handler('my-workflow', { validators: [validator('any', { condition: () => true }), positive] })],
        }),
      ],
      () => ({}),
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
    expect((await post(`${url}/things`, { n: -1 })).status).toBe(422);

    expect(telemetry.named('Validator(any)')[0]?.refused).toBe(false);
    expect(telemetry.named('Validator(positive)')[0]?.refused).toBe(true);
    expect(telemetry.named('Validator(positive)')[0]?.failure).toBeUndefined();
    expect(telemetry.spans[0]?.attributes['http.request.body.content']).toBe('{"n":-1}');
  });

  it("keeps nothing, and makes no closure, while it doesn't capture requests, or telemetry is off", async () => {
    for (const telemetry of [
      new RecordingTelemetry(true, { capture: ['params', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      const { url } = await refusing(telemetry);
      expect((await fetch(`${url}/orders/9`, { method: 'POST', headers: HEADERS, body: '{}' })).status).toBe(404);
      expect(telemetry.captureCalls).toBe(0);
    }
  });

  it('keeps putting the session values that a list names on the span, as tessere.session.<name> (LSN-011)', async () => {
    const telemetry = new RecordingTelemetry();
    const { url } = await serve([route()], () => ({}), {
      session: resolver(() => ({ requestId: 'r-1' })),
      traced: ['requestId'],
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
    });
    await fetch(`${url}/things`, { method: 'POST' });

    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'tessere.session.requestId': 'r-1' });
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).some((name) => name.startsWith('tessere.traced.'))).toBe(
      false,
    );
  });

  it("puts the values of the listener's map on its span, from the request as it came in and the session, and of a route's on the route's span", async () => {
    const telemetry = new RecordingTelemetry();
    const seen: string[] = [];
    const { url, events } = await serve(
      [
        route({
          path: '/things/{id}',
          handlers: [
            handler('my-workflow', {
              store: () => ({ token: 't' }),
              validators: [
                new Validator(new ValidatorResponder({}), {
                  condition: resolver(() => true),
                }),
              ],
            }),
          ],
          traced: {
            id: reading(['request.params.id'], ({ request }) => Number((request as HttpRequest).params.id)),
            done: reading(['workflow.done'], ({ workflow }) => (workflow as { done: boolean }).done),
            keys: reading(['config', 'session', 'vars', 'workflow'], (context) =>
              Object.keys(context).sort().join(','),
            ),
            vars: reading(['vars'], ({ vars }) => vars === undefined),
          },
        }),
      ],
      () => ({ done: true }),
      {
        session: resolver(() => ({ requestId: 'r-1' })),
        traced: {
          client: reading(['request.headers.x-client'], ({ request }) => (request as HttpRequest).headers['x-client']),
          requestId: reading(['session.requestId'], ({ session }) => (session as Session).requestId),
          path: reading(['request.path'], ({ request }) => {
            seen.push((request as HttpRequest).path);
            return (request as HttpRequest).path;
          }),
        },
        telemetry: telemetry.handle('HttpListener', 'my-listener'),
      },
    );
    await fetch(`${url}/things/3`, { method: 'POST', headers: { 'x-client': 'shop' } });
    await fetch(`${url}/nowhere`);

    const [request, unmatched] = telemetry.named('HttpListener(my-listener)');
    expect(request?.attributes).toMatchObject({
      'tessere.traced.client': 'shop',
      'tessere.traced.requestId': 'r-1',
      'tessere.traced.path': '/things/3',
    });
    // No list, so no session values but its id.
    expect(request?.attributes).not.toHaveProperty(['tessere.session.requestId']);
    expect(telemetry.named('Route(my-route)')[0]?.attributes).toMatchObject({
      'tessere.traced.id': 3,
      'tessere.traced.done': true,
      // What a route's responders read, without what vars holds.
      'tessere.traced.keys': 'config,request,session,vars,workflow',
      'tessere.traced.vars': true,
    });
    // A request that no route takes has the listener's values too.
    expect(unmatched?.attributes['tessere.traced.path']).toBe('/nowhere');
    expect(seen).toEqual(['/things/3', '/nowhere']);
    expect(events.emitted.map(({ name }) => name)).not.toContain('traced.failed');
  });

  it('records a header that holds credentials, or all of them, that a value of a map reads as REDACTED', async () => {
    const telemetry = new RecordingTelemetry();
    const header = (name: string) => (context: ExpressionContext) => (context.request as HttpRequest).headers[name];
    const { url } = await serve([route()], () => ({}), {
      traced: {
        auth: reading(['request.headers.Authorization'], header('authorization')),
        all: reading(['request.headers'], ({ request }) => (request as HttpRequest).headers),
        client: reading(['request.headers.x-client'], header('x-client')),
      },
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
    });
    await fetch(`${url}/things`, { method: 'POST', headers: { authorization: 'Bearer s3cret', 'x-client': 'shop' } });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.traced.auth': 'REDACTED',
      'tessere.traced.all': 'REDACTED',
      'tessere.traced.client': 'shop',
    });
  });

  it('records a query parameter that holds credentials, in any case, or all of them, that a value of a map reads as REDACTED', async () => {
    const telemetry = new RecordingTelemetry();
    const parameter = (name: string) => (context: ExpressionContext) => (context.request as HttpRequest).query[name];
    const { url } = await serve(
      [
        route({
          traced: {
            token: reading(['request.query.Access_Token'], parameter('access_token')),
            page: reading(['request.query.page'], parameter('page')),
          },
        }),
      ],
      () => ({}),
      {
        traced: {
          token: reading(['request.query.token'], parameter('token')),
          all: reading(['request.query'], ({ request }) => (request as HttpRequest).query),
          page: reading(['request.query.page'], parameter('page')),
        },
        telemetry: telemetry.handle('HttpListener', 'my-listener'),
      },
    );
    await fetch(`${url}/things?token=s3cret&access_token=s3cret&page=2`, { method: 'POST' });

    expect(telemetry.named('HttpListener(my-listener)')[0]?.attributes).toMatchObject({
      'tessere.traced.token': 'REDACTED',
      'tessere.traced.all': 'REDACTED',
      'tessere.traced.page': '2',
    });
    expect(telemetry.named('Route(my-route)')[0]?.attributes).toMatchObject({
      'tessere.traced.token': 'REDACTED',
      'tessere.traced.page': '2',
    });
  });

  it("records as REDACTED a value whose engine can't tell all it reads, or that doesn't say, which may read a credential", async () => {
    const telemetry = new RecordingTelemetry();
    const header = ({ request }: ExpressionContext) => (request as HttpRequest).headers.authorization;
    const { url } = await serve([route()], () => ({}), {
      traced: {
        // As Mustache's {{#config}}{{request.headers.authorization}}{{/config}}.
        section: { ...resolver(header), reads: ['config'], readsComplete: false },
        code: resolver(header),
      },
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
    });
    await fetch(`${url}/things`, { method: 'POST', headers: { authorization: 'Bearer s3cret' } });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.traced.section': 'REDACTED',
      'tessere.traced.code': 'REDACTED',
    });
  });

  describe("masks what a route's map reads of a result that its callee's Result marks sensitive (OBS-013, OBS-015)", () => {
    const RESULT = { id: 'p-1', card: { number: '4111', brand: 'visa' }, details: { note: 'n' } };
    const read = (path: string) =>
      reading([path], ({ workflow, agent }) =>
        path
          .split('.')
          .slice(1)
          .reduce<unknown>((value, part) => (value as Record<string, unknown>)[part], workflow ?? agent),
      );

    async function traced(handlers: Handler[], map: Record<string, IResolver>) {
      const telemetry = new RecordingTelemetry();
      const { url } = await serve([route({ handlers, traced: map })], () => RESULT, {
        telemetry: telemetry.handle('HttpListener', 'my-listener'),
      });
      expect((await fetch(`${url}/things`, { method: 'POST' })).status).toBe(200);
      return telemetry.named('Route(my-route)')[0]?.attributes ?? {};
    }

    it('by the path the Result marks, inside it, or holding it', async () => {
      const attributes = await traced([handler('pay', { target: target('pay', PAYMENT) })], {
        number: read('workflow.card.number'),
        card: read('workflow.card'),
        all: reading(['workflow'], ({ workflow }) => JSON.stringify(workflow)),
        brand: read('workflow.card.brand'),
        id: read('workflow.id'),
      });
      expect(attributes).toMatchObject({
        'tessere.traced.number': '‹sensitive›',
        'tessere.traced.card': '‹sensitive›',
        'tessere.traced.all': '‹sensitive›',
        'tessere.traced.brand': 'visa',
        'tessere.traced.id': 'p-1',
      });
    });

    it("of an agent, by the agent's Result", async () => {
      const attributes = await traced([handler('pay', { agent: true, target: target('pay', PAYMENT) })], {
        number: reading(['agent.card.number'], ({ agent }) => (agent as typeof RESULT).card.number),
        id: reading(['agent.id'], ({ agent }) => (agent as typeof RESULT).id),
      });
      expect(attributes).toMatchObject({ 'tessere.traced.number': '‹sensitive›', 'tessere.traced.id': 'p-1' });
    });

    it('by the Result of any of the handlers that may have called, each its own name', async () => {
      const attributes = await traced(
        [
          guard({ responders: [responder('never', { condition: () => false })] }),
          handler('find', { target: target('find', { type: 'object', additionalProperties: true }) }),
          handler('pay', { target: target('pay', PAYMENT) }),
        ],
        { number: read('workflow.card.number'), id: read('workflow.id') },
      );
      expect(attributes).toMatchObject({ 'tessere.traced.number': '‹sensitive›', 'tessere.traced.id': 'p-1' });
    });

    it('where the Result says nothing of what it holds, any or none, when the callee holds anything sensitive', async () => {
      const masked = await traced(
        [
          handler('pay', { target: target('pay', PAYMENT, true) }),
          handler('ask', { agent: true, target: target('ask', undefined, true) }),
        ],
        {
          details: read('workflow.details.note'),
          answer: reading(['agent.text'], () => 'hello'),
        },
      );
      expect(masked).toMatchObject({ 'tessere.traced.details': '‹sensitive›', 'tessere.traced.answer': '‹sensitive›' });

      const kept = await traced(
        [
          handler('pay', {
            target: target(
              'pay',
              { type: 'object', properties: [{ name: 'details', schema: { type: 'any' } }] },
              false,
            ),
          }),
        ],
        { details: read('workflow.details.note') },
      );
      expect(kept['tessere.traced.details']).toBe('n');
    });

    it("whose engine can't tell all it reads, when a callee holds anything sensitive", async () => {
      const attributes = await traced([handler('pay', { target: target('pay', PAYMENT) })], {
        id: {
          ...resolver(({ workflow }) => (workflow as typeof RESULT).id),
          reads: ['workflow.id'],
          readsComplete: false,
        },
      });
      // It may read a header or a query parameter of OBS-012 too, so it is
      // REDACTED, which no value of a listener's maps can tell apart.
      expect(attributes['tessere.traced.id']).toBe('REDACTED');
    });

    it('nothing for a call made in code without its target, which says nothing', async () => {
      const attributes = await traced([handler('pay')], { number: read('workflow.card.number') });
      expect(attributes['tessere.traced.number']).toBe('4111');
    });
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name, counting each', async () => {
    const telemetry = new RecordingTelemetry();
    const failing = resolver(() => {
      throw new Error('no such header');
    });
    const { url, events } = await serve([route({ traced: { order: failing } })], () => ({}), {
      traced: { client: failing },
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
    });
    for (let count = 0; count < 2; count += 1) {
      expect((await fetch(`${url}/things`, { method: 'POST' })).status).toBe(200);
    }

    // Its data is built only if the event is written.
    const failed = events.emitted.filter(({ name }) => name === 'traced.failed');
    expect(failed.map(({ data }) => (data as () => unknown)())).toEqual([
      { block: 'Route(my-route)', name: 'order', error: { message: 'no such header' } },
      { block: 'HttpListener(my-listener)', name: 'client', error: { message: 'no such header' } },
    ]);
    expect(telemetry.values('tessere.traced.failures').map(({ attributes }) => attributes)).toEqual([
      { 'tessere.block.type': 'Route', 'tessere.block.id': 'my-route', 'tessere.traced.name': 'order' },
      { 'tessere.block.type': 'HttpListener', 'tessere.block.id': 'my-listener', 'tessere.traced.name': 'client' },
      { 'tessere.block.type': 'Route', 'tessere.block.id': 'my-route', 'tessere.traced.name': 'order' },
      { 'tessere.block.type': 'HttpListener', 'tessere.block.id': 'my-listener', 'tessere.traced.name': 'client' },
    ]);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  it('evaluates no map while telemetry is off (OBS-006)', async () => {
    const telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const counting = resolver(() => {
      evaluated += 1;
      return 1;
    });
    const { url } = await serve([route({ traced: { order: counting } })], () => ({}), {
      traced: { client: counting },
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
    });
    await fetch(`${url}/things`, { method: 'POST' });
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});

describe('spans that mirror the script (OBS-011)', () => {
  it('has a span for each handler and responder tried, with the result of its condition, and none for those not tried', async () => {
    const telemetry = new RecordingTelemetry();
    const inside: (string | undefined)[] = [];
    const { url } = await serve(
      [
        route({
          handlers: [
            guard({ id: 'check', responders: [responder('denied', { condition: () => false, statusCode: 401 })] }),
            handler('my-workflow', {
              responders: [
                responder('missing', { condition: () => false, statusCode: 404 }),
                responder('found', { condition: () => true, body: () => ({ found: true }) }),
                responder('fallback', { body: () => ({}) }),
              ],
            }),
            handler('never'),
          ],
        }),
      ],
      () => {
        inside.push(telemetry.current()?.spanId);
        return {};
      },
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
    expect((await fetch(`${url}/things`, { method: 'POST' })).status).toBe(200);

    expect(tree(telemetry)).toEqual([
      ['HttpListener(my-listener)', undefined, undefined],
      ['Route(my-route)', 'HttpListener(my-listener)', undefined],
      ['Handler(check)', 'Route(my-route)', undefined],
      ['Responder(denied)', 'Handler(check)', undefined],
      ['Handler', 'Route(my-route)', undefined],
      ['Responder(missing)', 'Handler', undefined],
      ['Responder(found)', 'Handler', undefined],
    ]);
    expect(telemetry.spans.map(({ attributes }) => attributes['tessere.condition'])).toEqual([
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      false,
      true,
    ]);
    // Every span has ended: one whose condition is false at once.
    expect(telemetry.spans.filter(({ endTime }) => endTime === undefined)).toEqual([]);
    expect(inside).toEqual([telemetry.named('Handler')[0]?.spanId]);
  });

  it("names the listener's own handlers, validators and responders that a route reaches through an alias with their @, where they are defined", async () => {
    const telemetry = new RecordingTelemetry();
    const check = validator('check', { condition: () => true, source: at(30) });
    const found = responder('found', { body: () => ({ found: true }), source: at(40) });
    const lookup = handler('my-workflow', { id: 'lookup', validators: [check], responders: [found], source: at(20) });
    const { url } = await serve(
      [
        route({ id: 'first', path: '/first', handlers: [lookup] }),
        route({ id: 'second', path: '/second', handlers: [lookup] }),
      ],
      () => ({}),
      {
        telemetry: telemetry.handle('HttpListener', 'my-listener'),
        handlers: [lookup],
        validators: [check],
        responders: [found],
      },
    );
    expect((await fetch(`${url}/first`, { method: 'POST' })).status).toBe(200);
    expect((await fetch(`${url}/second`, { method: 'POST' })).status).toBe(200);

    // One name and one line for each alias, in each route that reaches it.
    expect(tree(telemetry)).toEqual([
      ['HttpListener(my-listener)', undefined, undefined],
      ['Route(first)', 'HttpListener(my-listener)', undefined],
      ['Handler(@lookup)', 'Route(first)', undefined],
      ['Validator(@check)', 'Handler(@lookup)', undefined],
      ['Responder(@found)', 'Handler(@lookup)', undefined],
      ['HttpListener(my-listener)', undefined, undefined],
      ['Route(second)', 'HttpListener(my-listener)', undefined],
      ['Handler(@lookup)', 'Route(second)', undefined],
      ['Validator(@check)', 'Handler(@lookup)', undefined],
      ['Responder(@found)', 'Handler(@lookup)', undefined],
    ]);
    const [handlerSpan] = telemetry.named('Handler(@lookup)');
    expect(handlerSpan?.attributes).toMatchObject({
      'tessere.block.type': 'Handler',
      'tessere.block.id': 'lookup',
      'code.line.number': 21,
    });
    expect(telemetry.named('Validator(@check)')[0]?.attributes).toMatchObject({
      'tessere.block.type': 'Validator',
      'tessere.block.id': 'check',
      'code.line.number': 31,
      'tessere.validator.passed': true,
    });
    expect(telemetry.named('Responder(@found)')[0]?.attributes).toMatchObject({
      'tessere.block.type': 'Responder',
      'tessere.block.id': 'found',
      'code.line.number': 41,
    });
  });

  it('has a span for each validator tried, which says whether the request passed, and holds the responder of one that refuses', async () => {
    const telemetry = new RecordingTelemetry();
    const positive = validator('positive', {
      condition: ({ request }) => ((request as HttpRequest).body as { n: number }).n > 0,
      responder: 'refused',
      statusCode: 422,
    });
    const { url, calls } = await serve(
      [
        route({
          handlers: [
            handler('my-workflow', {
              validators: [
                validator(undefined, { condition: () => true }),
                positive,
                validator('never', { condition: () => true }),
              ],
            }),
          ],
        }),
      ],
      () => ({}),
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
    expect((await post(`${url}/things`, { n: -1 })).status).toBe(422);
    expect(calls.workflows).toEqual([]);

    // A refusal is the client's, so it fails nothing.
    expect(tree(telemetry)).toEqual([
      ['HttpListener(my-listener)', undefined, undefined],
      ['Route(my-route)', 'HttpListener(my-listener)', undefined],
      ['Handler', 'Route(my-route)', undefined],
      ['Validator', 'Handler', undefined],
      ['Validator(positive)', 'Handler', undefined],
      ['Responder(refused)', 'Validator(positive)', undefined],
    ]);
    expect(telemetry.spans.map(({ attributes }) => attributes['tessere.validator.passed'])).toEqual([
      undefined,
      undefined,
      undefined,
      true,
      false,
      undefined,
    ]);
    expect(telemetry.named('Responder(refused)')[0]?.attributes).not.toHaveProperty(['tessere.condition']);
  });

  it('records an error on the span of the block where it occurred, and fails the spans it passes through', async () => {
    const throwing = (message: string) => () => {
      throw new Error(message);
    };
    const cases: [string, Handler, [string, string | undefined, unknown][]][] = [
      [
        'a responder',
        handler('my-workflow', { responders: [responder('ok', { body: throwing('body') })] }),
        [
          ['Handler', 'Route(my-route)', { type: 'Error', message: 'body' }],
          ['Responder(ok)', 'Handler', { type: 'Error', message: 'body' }],
        ],
      ],
      [
        "a handler's store",
        handler('my-workflow', { store: throwing('store') }),
        [['Handler', 'Route(my-route)', { type: 'Error', message: 'store' }]],
      ],
      [
        "a call's parameters",
        handler('my-workflow', { params: throwing('params') }),
        [['Handler', 'Route(my-route)', { type: 'Error', message: 'params' }]],
      ],
      [
        "a validator's condition",
        handler('my-workflow', { validators: [validator('check', { condition: throwing('condition') })] }),
        [
          ['Handler', 'Route(my-route)', { type: 'Error', message: 'condition' }],
          ['Validator(check)', 'Handler', { type: 'Error', message: 'condition' }],
        ],
      ],
      [
        "a validator's responder",
        handler('my-workflow', {
          validators: [validator('check', { condition: () => false, answer: throwing('answer') })],
        }),
        [
          ['Handler', 'Route(my-route)', { type: 'Error', message: 'answer' }],
          ['Validator(check)', 'Handler', { type: 'Error', message: 'answer' }],
          ['Responder', 'Validator(check)', { type: 'Error', message: 'answer' }],
        ],
      ],
    ];
    for (const [what, failing, inside] of cases) {
      const telemetry = new RecordingTelemetry();
      const { url } = await serve([route({ handlers: [failing] })], () => ({}), {
        telemetry: telemetry.handle('HttpListener', 'my-listener'),
      });
      expect((await fetch(`${url}/things`, { method: 'POST' })).status).toBe(500);
      // The listener answers it with a 500, which fails its span and its route's.
      expect([what, tree(telemetry)]).toEqual([
        what,
        [
          ['HttpListener(my-listener)', undefined, { type: '500' }],
          ['Route(my-route)', 'HttpListener(my-listener)', { type: '500' }],
          ...inside,
        ],
      ]);
    }
  });

  it("has a span for a responder that replaces a response of the listener's own where the listener builds it, named without @", async () => {
    const telemetry = new RecordingTelemetry();
    const notFound = responder('not-found', { statusCode: 404, body: () => ({ gone: true }), source: at(50) });
    const internal = responder('internal-server-error', {
      condition: ({ request }) => (request as HttpRequest).headers['x-replace'] === 'yes',
      statusCode: 503,
      source: at(60),
    });
    const { url } = await serve(
      [
        route({ id: 'broken', path: '/broken', handlers: [handler('broken')] }),
        route({ id: 'missing', path: '/missing', handlers: [guard({ responders: [notFound] })] }),
      ],
      () => {
        throw new Error('the workflow failed');
      },
      { telemetry: telemetry.handle('HttpListener', 'my-listener'), responders: [notFound, internal] },
    );
    expect((await fetch(`${url}/nowhere`)).status).toBe(404);
    expect((await fetch(`${url}/broken`, { method: 'POST', headers: { 'x-replace': 'yes' } })).status).toBe(503);
    expect((await fetch(`${url}/broken`, { method: 'POST' })).status).toBe(500);
    // A handler reaches the same responder through an alias.
    expect((await fetch(`${url}/missing`, { method: 'POST' })).status).toBe(404);

    expect(tree(telemetry)).toEqual([
      // A request that no route takes: the replacement is the child of the request's span.
      ['HttpListener(my-listener)', undefined, undefined],
      ['Responder(not-found)', 'HttpListener(my-listener)', undefined],
      // One for a call that failed is the child of the handler that called it.
      ['HttpListener(my-listener)', undefined, { type: '503' }],
      ['Route(broken)', 'HttpListener(my-listener)', { type: '503' }],
      ['Handler', 'Route(broken)', { type: 'Error', message: 'the workflow failed' }],
      ['Responder(internal-server-error)', 'Handler', undefined],
      // Its condition doesn't hold: the listener's own 500 answers.
      ['HttpListener(my-listener)', undefined, { type: '500' }],
      ['Route(broken)', 'HttpListener(my-listener)', { type: '500' }],
      ['Handler', 'Route(broken)', { type: 'Error', message: 'the workflow failed' }],
      ['Responder(internal-server-error)', 'Handler', undefined],
      ['HttpListener(my-listener)', undefined, undefined],
      ['Route(missing)', 'HttpListener(my-listener)', undefined],
      ['Handler', 'Route(missing)', undefined],
      ['Responder(@not-found)', 'Handler', undefined],
    ]);
    const [replacing] = telemetry.named('Responder(not-found)');
    expect(replacing?.attributes).toMatchObject({
      'tessere.block.type': 'Responder',
      'tessere.block.id': 'not-found',
      'code.line.number': 51,
    });
    expect(replacing?.attributes).not.toHaveProperty(['tessere.condition']);
    expect(telemetry.named('Responder(internal-server-error)').map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ 'tessere.condition': true, 'code.line.number': 61 }),
      expect.objectContaining({ 'tessere.condition': false }),
    ]);
  });

  it('fails the span of a replacement that fails', async () => {
    const telemetry = new RecordingTelemetry();
    const notFound = responder('not-found', {
      body: () => {
        throw new Error('body');
      },
    });
    const { url } = await serve([route()], () => ({}), {
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
      responders: [notFound],
    });
    expect((await fetch(`${url}/nowhere`)).status).toBe(500);
    expect(tree(telemetry)).toEqual([
      ['HttpListener(my-listener)', undefined, { type: '500' }],
      ['Responder(not-found)', 'HttpListener(my-listener)', { type: 'Error', message: 'body' }],
    ]);
  });

  it("emits the listener's own events in the request's span, and what the route's blocks do in theirs", async () => {
    const telemetry = new RecordingTelemetry();
    const { url, events } = await serve(
      [
        route({
          handlers: [
            handler('my-workflow', {
              responders: [
                responder('ok', {
                  body: () => ({ span: telemetry.current()?.spanId }),
                }),
              ],
            }),
          ],
        }),
      ],
      () => ({}),
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
    // The span each event is emitted in, which its record carries.
    const emittedIn: [string, string | undefined][] = [];
    const emit = events.emit.bind(events);
    events.emit = (name, data) => {
      emittedIn.push([name, telemetry.current()?.spanId]);
      emit(name, data);
    };
    const response = await fetch(`${url}/things`, { method: 'POST' });
    expect(await response.json()).toEqual({ span: telemetry.named('Responder(ok)')[0]?.spanId });
    expect((await fetch(`${url}/nowhere`)).status).toBe(404);

    const [taken, unmatched] = telemetry.named('HttpListener(my-listener)');
    expect(emittedIn).toEqual([
      ['request.received', taken?.spanId],
      ['request.completed', taken?.spanId],
      ['request.unmatched', unmatched?.spanId],
    ]);
  });

  it('has no span of a route that is no block of the script, which a listener built on it makes', async () => {
    const telemetry = new RecordingTelemetry();
    const { url } = await serve([route({ block: false })], () => ({}), {
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
    });
    expect((await fetch(`${url}/things`, { method: 'POST' })).status).toBe(200);
    expect(tree(telemetry)).toEqual([
      ['HttpListener(my-listener)', undefined, undefined],
      ['Handler', 'HttpListener(my-listener)', undefined],
      ['Responder(ok)', 'Handler', undefined],
    ]);
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: '/app/index.tess', importChain: [], line, column: 6 });

  // The route of a script, each of its definitions where the script writes it:
  // the route at line 4, its handler at 6, the call at 8 and the responder at 12.
  function greeting(options: { params?: Read; store?: Read; body?: Read; validators?: Validator[] } = {}): Route {
    const optional = (read: Read | undefined) => (read === undefined ? undefined : resolver(read));
    return new Route(
      'greet',
      'POST',
      '/greet',
      [
        new Handler({
          workflow: new WorkflowCall('greet', {
            params: resolver(
              options.params ??
                (({ request }) => ({ name: ((request as HttpRequest).body as { name?: string }).name })),
            ),
            source: at(8),
          }),
          store: optional(options.store),
          responders: [
            new HttpResponder({
              id: 'greeting',
              body: resolver(options.body ?? (({ workflow }) => workflow)),
              source: at(12),
            }),
          ],
          validators: options.validators,
          source: at(6),
        }),
      ],
      { source: at(4) },
    );
  }
  const hello = (params: WorkflowRequest) => ({ message: `Hello, ${(params as { name: string }).name}!` });

  it('runs each request a route takes in a frame of its own, with points at its event, its call and its reply', async () => {
    const recording = new RecordingDebugger();
    const { url } = await serve([greeting()], hello, { debug: recording.handle('HttpListener') });
    const response = await post(`${url}/greet`, { name: 'Ada' });
    expect(await response.json()).toEqual({ message: 'Hello, Ada!' });

    expect(recording.frames.map(({ name, threadName, source }) => ({ name, threadName, source }))).toEqual([
      { name: 'Route(greet)', threadName: 'POST /greet', source: at(4) },
    ]);
    expect(recording.trace()).toEqual(['event Route(greet)', 'call Route(greet)', 'reply Route(greet)']);
    const [event, call, reply] = recording.points;
    expect(event?.source).toEqual(at(4));
    expect(Object.keys(event?.values ?? {})).toEqual(['request']);
    expect(event?.values.request).toMatchObject({ method: 'POST', path: '/greet', body: { name: 'Ada' } });
    // The execution's values, without the config, which the debugger shows beside them.
    expect(call?.source).toEqual(at(8));
    expect(call?.values).toMatchObject({
      params: { name: 'Ada' },
      session: { id: 's1' },
      vars: {},
      workflow: undefined,
    });
    expect(call?.values).not.toHaveProperty('config');
    expect(reply?.source).toEqual(at(12));
    expect(reply?.values).toMatchObject({
      workflow: { message: 'Hello, Ada!' },
      response: { statusCode: 200, body: { message: 'Hello, Ada!' } },
    });
  });

  it("puts the reply at the route for a response of the listener's own, and at the responder that replaces it", async () => {
    const recording = new RecordingDebugger();
    const refusing = () => {
      throw new WorkflowParamsError('greet', [{ path: 'name', message: 'name is required' }]);
    };
    const { url } = await serve([greeting()], refusing, { debug: recording.handle('HttpListener') });
    expect((await post(`${url}/greet`, {})).status).toBe(500);
    expect(recording.named('reply')[0]).toMatchObject({ source: at(4), values: { response: { statusCode: 500 } } });
    // Parameters that what the call calls rejects are a failure of the script's, at the call.
    expect(recording.trace()).toEqual([
      'event Route(greet)',
      'call Route(greet)',
      'failure Route(greet)',
      'reply Route(greet)',
    ]);
    expect(recording.named('failure')[0]).toMatchObject({
      source: at(8),
      values: { params: {} },
      error: expect.any(WorkflowParamsError),
    });

    const replacing = new RecordingDebugger();
    const replacement = new HttpResponder({ id: 'internal-server-error', statusCode: 503, source: at(20) });
    const served = await serve([greeting()], refusing, {
      debug: replacing.handle('HttpListener'),
      responders: [replacement],
    });
    expect((await post(`${served.url}/greet`, {})).status).toBe(503);
    expect(replacing.named('reply')[0]).toMatchObject({ source: at(20), values: { response: { statusCode: 503 } } });
  });

  it("reports a failure of the script's expressions where it is written, before the listener answers", async () => {
    const failing = (message: string) => () => {
      throw new Error(message);
    };
    const cases: [string, Route, number][] = [
      ['mapping', greeting({ params: failing('mapping') }), 8],
      ['store', greeting({ store: failing('store') }), 6],
      ['body', greeting({ body: failing('body') }), 12],
    ];
    for (const [message, failingRoute, line] of cases) {
      const recording = new RecordingDebugger();
      const { url } = await serve([failingRoute], hello, { debug: recording.handle('HttpListener') });
      expect((await post(`${url}/greet`, { name: 'Ada' })).status).toBe(500);
      const [failure] = recording.named('failure');
      expect([message, failure?.source]).toEqual([message, at(line)]);
      expect((failure?.error as Error).message).toBe(message);
      expect(failure?.values).toHaveProperty('request');
      // The reply after it is the listener's own 500, at the route.
      expect(recording.trace().at(-1)).toBe('reply Route(greet)');
      expect(recording.named('reply')[0]?.source).toEqual(at(4));
    }
  });

  it("reports a failure of a validator's condition at the validator, and of its responder at the responder", async () => {
    const throwing = () => {
      throw new Error('no');
    };
    const condition = new Validator(new ValidatorResponder({ source: at(18) }), {
      condition: resolver(throwing),
      source: at(16),
    });
    const recording = new RecordingDebugger();
    const first = await serve([greeting({ validators: [condition] })], hello, {
      debug: recording.handle('HttpListener'),
    });
    expect((await post(`${first.url}/greet`, { name: 'Ada' })).status).toBe(500);
    expect(recording.named('failure')[0]?.source).toEqual(at(16));

    const refusing = new Validator(new ValidatorResponder({ body: resolver(throwing), source: at(18) }), {
      condition: resolver(() => false),
      source: at(16),
    });
    const second = new RecordingDebugger();
    const served = await serve([greeting({ validators: [refusing] })], hello, { debug: second.handle('HttpListener') });
    expect((await post(`${served.url}/greet`, { name: 'Ada' })).status).toBe(500);
    expect(second.named('failure')[0]).toMatchObject({ source: at(18), values: { errors: undefined } });

    // A responder that refuses the request is the reply.
    const answering = new Validator(new ValidatorResponder({ statusCode: 422, source: at(18) }), {
      condition: resolver(() => false),
      source: at(16),
    });
    const third = new RecordingDebugger();
    const answered = await serve([greeting({ validators: [answering] })], hello, {
      debug: third.handle('HttpListener'),
    });
    expect((await post(`${answered.url}/greet`, { name: 'Ada' })).status).toBe(422);
    expect(third.named('reply')[0]?.source).toEqual(at(18));
  });

  it('opens no frame for a request that matches no route', async () => {
    const recording = new RecordingDebugger();
    const { url } = await serve([greeting()], hello, { debug: recording.handle('HttpListener') });
    expect((await post(`${url}/nowhere`, {})).status).toBe(404);
    expect(recording.frames).toEqual([]);
    expect(recording.points).toEqual([]);
  });

  it('pauses a request at a point, while the listener answers others', async () => {
    const recording = new RecordingDebugger();
    const { url } = await serve([greeting()], hello, { debug: recording.handle('HttpListener') });
    recording.pauseAt(
      (point) =>
        point.name === 'event' && ((point.values.request as HttpRequest).body as { name?: string }).name === 'Ada',
    );
    const ada = post(`${url}/greet`, { name: 'Ada' });
    const paused = await recording.nextPause();
    const bob = await post(`${url}/greet`, { name: 'Bob' });
    expect(await bob.json()).toEqual({ message: 'Hello, Bob!' });
    expect(recording.named('reply')).toHaveLength(1);
    recording.resume(paused);
    expect(await (await ada).json()).toEqual({ message: 'Hello, Ada!' });
  });

  it('builds nothing for its points while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    const { url } = await serve(
      [
        greeting({
          body: () => {
            throw new Error('body');
          },
        }),
      ],
      hello,
      { debug: recording.handle('HttpListener') },
    );
    expect((await post(`${url}/greet`, { name: 'Ada' })).status).toBe(500);
    expect(recording.points).toEqual([]);
  });
});

describe('conditions (OBS-014)', () => {
  // A responder whose condition says what it reads, as the builder's do.
  function when(id: string, condition: IResolver, statusCode?: number): HttpResponder {
    return new HttpResponder({ id, condition, statusCode, body: resolver(() => ({ done: true })) });
  }

  const reads = (...paths: string[]) => reading(paths, () => true);
  const payment = { id: 'p1', card: { number: '4111', brand: 'visa' } };

  async function paying(
    telemetry: RecordingTelemetry,
    responders: HttpResponder[],
    options: { validators?: Validator[] } = {},
  ) {
    return serve(
      [
        route({
          handlers: [
            handler('pay', { target: target('pay', PAYMENT), responders, validators: options.validators ?? [] }),
          ],
        }),
      ],
      () => payment,
      { telemetry: telemetry.handle('HttpListener', 'my-listener') },
    );
  }

  const send = (url: string) =>
    fetch(`${url}/things?token=t0k&page=2`, {
      method: 'POST',
      headers: { authorization: 'Bearer s3cret', 'x-tier': 'gold', 'content-type': 'application/json' },
      body: JSON.stringify({ n: 3 }),
    });

  it("captures what a responder's condition read under 'always', masked as the listener's traced values are", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
    const condition = reads(
      'workflow.id',
      'workflow.card.number',
      'workflow.card.brand',
      'request.headers.authorization',
      'request.headers.x-tier',
      'request.query.token',
      'request.query.page',
      'request.body.n',
      'vars.user',
    );
    const { url } = await paying(telemetry, [when('paid', condition)]);
    expect((await send(url)).status).toBe(200);

    const [span] = telemetry.named('Responder(paid)');
    expect(span?.attributes['tessere.condition']).toBe(true);
    expect(JSON.parse(String(span?.attributes['tessere.condition.reads']))).toEqual({
      'workflow.id': 'p1',
      'workflow.card.number': '‹sensitive›',
      'workflow.card.brand': 'visa',
      'request.headers.authorization': 'REDACTED',
      'request.headers.x-tier': 'gold',
      'request.query.token': 'REDACTED',
      'request.query.page': '2',
      'request.body.n': 3,
      'vars.user': 'REDACTED',
    });
    expect(JSON.stringify(telemetry.spans)).not.toMatch(/s3cret|t0k|4111/);
  });

  it('records REDACTED, whole, for a condition whose reads are incomplete', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
    const condition = { ...reads('request.body.n'), readsComplete: false };
    const { url } = await paying(telemetry, [when('paid', condition)]);
    expect((await send(url)).status).toBe(200);

    expect(telemetry.named('Responder(paid)')[0]?.attributes['tessere.condition.reads']).toBe('REDACTED');
  });

  it("captures what a validator's condition read, as the request its parts leave, when it refuses the request under 'failed'", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
    const positive = new Validator(new ValidatorResponder({ statusCode: 422 }), {
      id: 'positive',
      condition: reading(['request.body.n', 'request.headers.authorization'], ({ request }) => {
        return ((request as HttpRequest).body as { n: number }).n > 5;
      }),
    });
    const { url } = await paying(telemetry, [when('paid', reads('workflow.id'))], { validators: [positive] });
    expect((await send(url)).status).toBe(422);

    const [span] = telemetry.named('Validator(positive)');
    expect(span?.refused).toBe(true);
    expect(span?.attributes['tessere.condition.reads']).toBe(
      '{"request.body.n":3,"request.headers.authorization":"REDACTED"}',
    );
  });

  it("captures nothing of a condition on a span that neither failed nor was refused under 'failed', and builds nothing", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
    const { url } = await paying(telemetry, [
      when(
        'no',
        reading(['request.body.n'], () => false),
      ),
      when('paid', reads('workflow.id')),
    ]);
    expect((await send(url)).status).toBe(200);

    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
    expect(JSON.stringify(telemetry.spans)).not.toContain('tessere.condition.reads');
  });

  it("refuses a responder's span that answers with a status from 400 to 499, which captures what its condition read under 'failed'", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
    const { url } = await paying(telemetry, [when('missing', reads('workflow.id'), 404)]);
    expect((await send(url)).status).toBe(404);

    const [span] = telemetry.named('Responder(missing)');
    expect(span?.refused).toBe(true);
    expect(span?.failure).toBeUndefined();
    expect(span?.attributes['tessere.condition.reads']).toBe('{"workflow.id":"p1"}');
  });

  it("doesn't refuse a replacement's span for a request that no route takes, which anyone can send", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
    const { url } = await serve([route()], () => ({}), {
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
      responders: [when('not-found', reads('request.path'), 404)],
    });
    expect((await fetch(`${url}/nowhere`)).status).toBe(404);

    expect(telemetry.named('Responder(not-found)')[0]?.refused).toBe(false);
    expect(telemetry.capturesBuilt).toBe(0);
  });

  it('captures what the condition of a responder that replaces a response of the listener read', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
    const { url } = await serve([route()], () => ({}), {
      telemetry: telemetry.handle('HttpListener', 'my-listener'),
      responders: [when('not-found', reads('request.path', 'request.headers.x-tier'), 404)],
    });
    expect((await fetch(`${url}/nowhere`, { headers: { 'x-tier': 'gold' } })).status).toBe(404);

    expect(telemetry.named('Responder(not-found)')[0]?.attributes['tessere.condition.reads']).toBe(
      '{"request.path":"/nowhere","request.headers.x-tier":"gold"}',
    );
  });

  it("keeps nothing, and makes no closure, while it doesn't capture conditions, or telemetry is off", async () => {
    const positive = new Validator(new ValidatorResponder({ statusCode: 422 }), {
      id: 'positive',
      condition: reads('request.body.n'),
    });
    for (const telemetry of [
      new RecordingTelemetry(true, { capture: ['params'], when: 'always' }),
      new RecordingTelemetry(false, { capture: 'all', when: 'always' }),
    ]) {
      const { url } = await paying(telemetry, [when('paid', reads('workflow.id'))], { validators: [positive] });
      expect((await send(url)).status).toBe(200);
      expect(telemetry.captureCalls).toBe(0);
    }
  });
});
