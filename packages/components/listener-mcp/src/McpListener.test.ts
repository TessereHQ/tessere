import { AsyncLocalStorage } from 'node:async_hooks';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from '@jest/globals';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type {
  ExecutionScope,
  ExpressionContext,
  ExecutionStarter,
  ExecutionValues,
  IDebugger,
  IEventEmitter,
  IExecutionContext,
  ILogger,
  IResolver,
  ITelemetry,
  IWorkflow,
  Schema,
  ListenerContext,
  LogInput,
  ScopeKey,
  Session,
  SourceLocation,
  WorkflowResolver,
} from '@tessere/core';
import {
  PROGRESS,
  ProgressEventForm,
  ProgressOptions,
  RecordingDebugger,
  RecordingTelemetry,
  SENSITIVE_MASK,
  WorkflowParamsError,
} from '@tessere/core';
import { McpListener } from './McpListener';
import type { McpListenerConfig, McpRequest } from './McpListener';
import { McpTool } from './Tool';

// A system log that keeps what it is given.
class Logs implements ILogger {
  readonly entries: { level: string; message: string; details: unknown }[] = [];
  private log(level: string, message: string, details?: unknown): void {
    this.entries.push({ level, message, details });
  }
  trace = (message: string, details?: LogInput) => {
    this.log('trace', message, details);
  };
  debug = (message: string, details?: LogInput) => {
    this.log('debug', message, details);
  };
  info = (message: string, details?: LogInput) => {
    this.log('info', message, details);
  };
  warn = (message: string, details?: LogInput) => {
    this.log('warn', message, details);
  };
  error = (message: string, details?: LogInput) => {
    this.log('error', message, details);
  };
  fatal = (message: string, details?: LogInput) => {
    this.log('fatal', message, details);
  };
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: unknown }[] = [];
  // The span current as each event was emitted, which the runtime's records
  // carry (TOTEL-014), while a test gives `current`.
  readonly spans: [string, string | undefined][] = [];
  current: (() => string | undefined) | undefined;
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: typeof data === 'function' ? (data as () => unknown)() : data });
    if (this.current !== undefined) {
      this.spans.push([name, this.current()]);
    }
  }
}

function workflow(id: string, params: Schema | undefined, result?: Schema): IWorkflow {
  return {
    getId: () => id,
    getDescription: () => `The ${id} workflow`,
    getSignature: () => ({ id, description: `The ${id} workflow`, params, result }),
    run: () => Promise.reject(new Error('run through the resolver')),
  };
}

const orders: Schema = {
  type: 'object',
  properties: [
    { name: 'customerId', schema: { type: 'string' }, required: true },
    { name: 'status', schema: { type: 'string' }, required: true },
  ],
};

// Executions as the runtime starts them: with the request, and the session
// the mapping gives.
function contextOf(resolve: WorkflowResolver): ListenerContext & { values: ExecutionValues[] } {
  const values: ExecutionValues[] = [];
  const execute: ExecutionStarter = async (input, fn) => {
    const base: ExecutionValues = { config: { tenant: 'acme' }, ...input.values, session: { id: 's1' } };
    let session: Record<string, unknown> = { id: 's1' };
    let sessionError: string | undefined;
    try {
      session = { id: 's1', ...((await input.session?.resolve(base)) as object) };
    } catch (error) {
      sessionError = (error as Error).message;
    }
    const all = { ...base, session };
    values.push(all);
    return fn({
      session: session as Session,
      ...(sessionError === undefined ? {} : { sessionError }),
      values: () => all,
      set: () => undefined,
    });
  };
  return { config: { tenant: 'acme' }, execute, workflowResolver: resolve, values };
}

const running: McpListener[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((listener) => listener.stop()));
});

async function serve(
  tools: McpTool[],
  resolve: WorkflowResolver,
  options: {
    session?: IResolver;
    traced?: readonly string[] | Readonly<Record<string, IResolver>>;
    path?: string;
    context?: IExecutionContext;
    telemetry?: ITelemetry;
    debug?: IDebugger;
    source?: SourceLocation;
    config?: Pick<McpListenerConfig, 'allowedHosts' | 'allowedOrigins'>;
    drainTimeout?: number;
  } = {},
) {
  const logs = new Logs();
  const events = new Events();
  const listener = new McpListener(
    'order-tools',
    {
      port: 0,
      host: '127.0.0.1',
      drainTimeout: options.drainTimeout ?? 50,
      ...(options.path === undefined ? {} : { path: options.path }),
      ...options.config,
    },
    logs,
    events,
    options.context,
    {
      description: 'Order tools',
      session: options.session,
      traced: options.traced,
      telemetry: options.telemetry,
      debug: options.debug,
      source: options.source,
    },
  );
  listener.setTools(tools);
  const context = contextOf(resolve);
  await listener.start(context);
  running.push(listener);
  const base = `http://127.0.0.1:${listener.getPort() ?? 0}`;
  let id = 0;
  // One JSON-RPC request, as an MCP client of the 2025-06-18 revision sends
  // it, with the result or error its server-sent event holds; `query` is the
  // URL's, with its `?`.
  const rpc = async (
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
    query = '',
  ) => {
    id += 1;
    const response = await fetch(`${base}${options.path ?? '/mcp'}${query}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        'x-customer-id': 'c1',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await response.text();
    const data = text.split('\n').find((line) => line.startsWith('data: '));
    return JSON.parse(data === undefined ? text : data.slice(6)) as {
      result?: Record<string, unknown>;
      error?: { message: string };
    };
  };
  return { listener, logs, events, context, rpc, base };
}

const boundCustomer = new McpTool(
  'find-orders',
  workflow('find-orders', orders, { type: 'object' }),
  'Lists the customer orders',
  { resolve: (context) => Promise.resolve({ customerId: (context.session as { customerId?: string }).customerId }) },
);

// A tools/list request with the headers given, the Host header too, which
// fetch sends as the address it connects to, whatever it is given.
function post(port: number, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          ...headers,
        },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, body });
        });
      },
    );
    request.on('error', reject);
    request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  });
}

// A tools/call of `name`, without arguments, as an MCP client of the
// 2026-07-28 revision sends it, which is answered with JSON, and of the
// 2025-06-18 revision, which is answered with a stream of server-sent events.
function callTool(base: string, name: string, revision: '2026-07-28' | '2025-06-18'): Promise<Response> {
  const modern = revision === '2026-07-28';
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': revision,
      ...(modern ? { 'mcp-method': 'tools/call', 'mcp-name': name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name,
        arguments: {},
        ...(modern
          ? {
              _meta: {
                'io.modelcontextprotocol/protocolVersion': revision,
                'io.modelcontextprotocol/clientCapabilities': {},
                'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
              },
            }
          : {}),
      },
    }),
  });
}

// `value`, after `ms` milliseconds, on a timer that keeps nothing running.
function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(resolve, ms, value).unref());
}

// What the listener answers a request it refuses with (LMCP-009).
function refused(message: string) {
  return { status: 403, body: JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }) };
}

describe('McpListener', () => {
  it('lists its tools, without the parameters the script binds', async () => {
    const { rpc, listener } = await serve(
      [boundCustomer, new McpTool('lookup', workflow('lookup', { type: 'string' }), undefined, undefined)],
      () => Promise.resolve(null),
      {
        session: {
          resolve: (context) =>
            Promise.resolve({
              customerId: (context.request as { headers: Record<string, string> }).headers['x-customer-id'],
            }),
        },
      },
    );
    expect(
      (
        await rpc('initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 't', version: '1' },
        })
      ).result,
    ).toMatchObject({
      capabilities: { tools: {} },
      serverInfo: { name: 'order-tools' },
    });
    expect((await rpc('tools/list')).result).toEqual({
      tools: [
        {
          name: 'find-orders',
          description: 'Lists the customer orders',
          inputSchema: {
            type: 'object',
            properties: { status: { type: 'string' } },
            required: ['status'],
            additionalProperties: false,
          },
          outputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          name: 'lookup',
          description: 'The lookup workflow',
          inputSchema: {
            type: 'object',
            properties: { value: { type: 'string' } },
            required: ['value'],
            additionalProperties: false,
          },
        },
      ],
    });
    expect(listener.getId()).toBe('order-tools');
    expect(listener.getDescription()).toBe('Order tools');
    expect(listener.getType()).toBe('McpListener');
    expect(listener.getConfig().port).toBe(0);
  });

  it('calls a tool through the runtime, with the parameters the script binds', async () => {
    const calls: unknown[] = [];
    const { rpc, events, context } = await serve(
      [boundCustomer, new McpTool('lookup', workflow('lookup', { type: 'string' }), undefined, undefined)],
      (id, params) => {
        calls.push({ id, params });
        return Promise.resolve(id === 'lookup' ? 'found' : { orders: [] });
      },
      { session: { resolve: () => Promise.resolve({ customerId: 'c1' }) } },
    );
    expect(
      (await rpc('tools/call', { name: 'find-orders', arguments: { status: 'open', customerId: 'c2' } })).result,
    ).toEqual({
      content: [{ type: 'text', text: '{"orders":[]}' }],
      structuredContent: { orders: [] },
    });
    expect((await rpc('tools/call', { name: 'lookup', arguments: { value: 'abc' } })).result).toEqual({
      content: [{ type: 'text', text: '"found"' }],
    });
    expect(calls).toEqual([
      { id: 'find-orders', params: { status: 'open', customerId: 'c1' } },
      { id: 'lookup', params: 'abc' },
    ]);
    expect(context.values.at(-1)).toMatchObject({ request: { method: 'POST', path: '/mcp' } });
    expect(events.emitted).toMatchObject([
      { name: 'tool.completed', data: { tool: 'find-orders' } },
      { name: 'tool.completed', data: { tool: 'lookup' } },
    ]);
  });

  it("gives the SDK's client an object and a null from a tool whose result is a nullable object", async () => {
    const order: Schema = {
      type: 'object',
      properties: [{ name: 'id', schema: { type: 'string' }, required: true }],
      nullable: true,
    };
    const { base } = await serve(
      [new McpTool('find-order', workflow('find-order', orders, order), undefined, undefined)],
      (_id, params) => Promise.resolve((params as { status: string }).status === 'open' ? { id: 'o1' } : null),
    );
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    try {
      const { tools } = await client.listTools();
      expect(tools).toMatchObject([{ name: 'find-order' }]);
      expect(tools[0]).not.toHaveProperty('outputSchema');
      const args = { customerId: 'c1' };
      expect(await client.callTool({ name: 'find-order', arguments: { ...args, status: 'open' } })).toEqual({
        content: [{ type: 'text', text: '{"id":"o1"}' }],
        structuredContent: { id: 'o1' },
      });
      expect(await client.callTool({ name: 'find-order', arguments: { ...args, status: 'closed' } })).toEqual({
        content: [{ type: 'text', text: 'null' }],
      });
    } finally {
      await client.close();
    }
  });

  it('tells the client what is wrong with arguments a workflow rejects, and not why a workflow failed', async () => {
    const { rpc, events } = await serve(
      [new McpTool('find-orders', workflow('find-orders', orders), undefined, undefined)],
      (id, params) =>
        (params as { status?: string }).status === undefined
          ? Promise.reject(
              new WorkflowParamsError(id, [{ path: 'status', code: 'required', message: 'status is required' }]),
            )
          : Promise.reject(new Error('database password is wrong')),
    );
    expect((await rpc('tools/call', { name: 'find-orders', arguments: {} })).result).toEqual({
      content: [
        {
          type: 'text',
          text: '{"error":"The arguments are not valid","problems":[{"path":"status","code":"required","message":"status is required"}]}',
        },
      ],
      isError: true,
    });
    expect((await rpc('tools/call', { name: 'find-orders', arguments: { status: 'open' } })).result).toEqual({
      content: [{ type: 'text', text: '{"error":"The tool failed"}' }],
      isError: true,
    });
    expect(events.emitted).toMatchObject([
      {
        name: 'tool.rejected',
        data: {
          tool: 'find-orders',
          reason: 'parameters',
          problems: [{ path: 'status', code: 'required', message: 'status is required' }],
        },
      },
      { name: 'tool.failed', data: { tool: 'find-orders', error: 'database password is wrong' } },
    ]);
  });

  it("rejects a tool it doesn't have, and bound parameters that are not an object", async () => {
    const broken = new McpTool('broken', workflow('broken', orders), undefined, {
      resolve: () => Promise.resolve('x'),
    });
    const { rpc, events } = await serve([broken], () => Promise.resolve(null));
    expect((await rpc('tools/call', { name: 'nope', arguments: {} })).error?.message).toContain(
      "There is no tool 'nope'",
    );
    expect((await rpc('tools/call', { name: 'broken', arguments: {} })).result).toEqual({
      content: [{ type: 'text', text: '{"error":"The arguments could not be mapped"}' }],
      isError: true,
    });
    expect(events.emitted).toMatchObject([
      { name: 'tool.rejected', data: { tool: 'nope', reason: 'unknown' } },
      { name: 'tool.rejected', data: { tool: 'broken', reason: 'mapping' } },
    ]);
  });

  it('neither lists nor takes from a client a parameter the script binds without a value', async () => {
    const calls: unknown[] = [];
    // The session mapping gives no customer, as for a request without the
    // header it reads.
    const { rpc, events } = await serve([boundCustomer], (id, params) => {
      calls.push({ id, params });
      return Promise.resolve({ orders: [] });
    });
    expect((await rpc('tools/list')).result).toMatchObject({
      tools: [
        { name: 'find-orders', inputSchema: { properties: { status: { type: 'string' } }, required: ['status'] } },
      ],
    });
    expect(
      (await rpc('tools/call', { name: 'find-orders', arguments: { status: 'open', customerId: 'c2' } })).result,
    ).toEqual({
      content: [{ type: 'text', text: '{"error":"The arguments could not be mapped"}' }],
      isError: true,
    });
    // The workflow did not run, with the client's customer or without one.
    expect(calls).toEqual([]);
    expect(events.emitted).toMatchObject([
      {
        name: 'tool.rejected',
        data: {
          tool: 'find-orders',
          reason: 'mapping',
          problems: ["The params of the tool 'find-orders' give no value for 'customerId'"],
        },
      },
    ]);
  });

  it('reports a session mapping that fails, and answers other paths with a 404', async () => {
    const { rpc, events, base } = await serve([boundCustomer], () => Promise.resolve({}), {
      path: '/tools',
      session: { resolve: () => Promise.reject(new Error('no header')) },
    });
    await rpc('tools/list');
    expect(events.emitted).toMatchObject([{ name: 'session.unmapped', data: { error: 'no header' } }]);
    expect((await fetch(`${base}/mcp`)).status).toBe(404);
  });

  it('starts once, reports an address in use, and stops', async () => {
    const { listener, logs } = await serve([boundCustomer], () => Promise.resolve({}));
    await expect(listener.start(contextOf(() => Promise.resolve({})))).rejects.toThrow('is already started');
    const other = new McpListener(
      'other',
      { port: listener.getPort() ?? 0, host: '127.0.0.1' },
      new Logs(),
      new Events(),
      undefined,
    );
    other.setTools(undefined);
    await expect(other.start(contextOf(() => Promise.resolve({})))).rejects.toThrow(
      "The MCP listener 'other' cannot listen",
    );
    await listener.stop();
    await listener.stop();
    expect(logs.entries.map(({ message }) => message)).toEqual([
      'The MCP listener started',
      'The MCP listener stopped',
    ]);
  });

  describe('a call in progress when it stops', () => {
    // A tool whose workflow waits until it is released.
    function gated(): { resolve: WorkflowResolver; arrived: Promise<void>; release: () => void } {
      let release: () => void = () => undefined;
      let arrive: () => void = () => undefined;
      const arrived = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const resolve: WorkflowResolver = async () => {
        arrive();
        await released;
        return { status: 'shipped' };
      };
      return { resolve, arrived, release };
    }

    const tool = new McpTool('ship', workflow('ship', { type: 'object' }, { type: 'object' }), undefined, undefined);

    it('is answered with Connection: close, and the listener stops with its answer', async () => {
      const { resolve, arrived, release } = gated();
      const { listener, logs, base } = await serve([tool], resolve, { drainTimeout: 60_000 });
      // fetch keeps a connection for its next request, unless told not to.
      const response = callTool(base, 'ship', '2026-07-28');
      await arrived;
      const stopped = listener.stop();
      release();
      const answer = await response;
      expect(answer.headers.get('content-type')).toBe('application/json');
      expect(answer.headers.get('connection')).toBe('close');
      expect(await answer.json()).toMatchObject({ result: { structuredContent: { status: 'shipped' } } });
      expect(await Promise.race([stopped.then(() => 'stopped'), delay(2_000, 'still draining')])).toBe('stopped');
      expect(logs.entries).not.toContainEqual(expect.objectContaining({ level: 'warn' }));
    });

    it('ends its connection with its stream, whose headers went out before, and the listener stops with it', async () => {
      const { resolve, arrived, release } = gated();
      const { listener, logs, base } = await serve([tool], resolve, { drainTimeout: 60_000 });
      const response = callTool(base, 'ship', '2025-06-18');
      await arrived;
      const stopped = listener.stop();
      release();
      const answer = await response;
      expect(answer.headers.get('content-type')).toBe('text/event-stream');
      expect(answer.headers.get('connection')).toBe('keep-alive');
      expect(await answer.text()).toContain('"structuredContent":{"status":"shipped"}');
      expect(await Promise.race([stopped.then(() => 'stopped'), delay(2_000, 'still draining')])).toBe('stopped');
      expect(logs.entries).not.toContainEqual(expect.objectContaining({ level: 'warn' }));
    });
  });

  it('closes a connection that has carried no request when it stops, rather than wait for it', async () => {
    const { listener, logs } = await serve([boundCustomer], () => Promise.resolve({}), { drainTimeout: 60_000 });
    // One that has carried none, as a browser's spare connection.
    const spare = connect(listener.getPort() ?? 0, '127.0.0.1');
    spare.on('error', () => undefined);
    const closed = new Promise((resolve) => spare.once('close', resolve));
    await new Promise((resolve) => spare.once('connect', resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const stopped = listener.stop();
    expect(await Promise.race([stopped.then(() => 'stopped'), delay(2_000, 'still draining')])).toBe('stopped');
    await closed;
    expect(logs.entries).not.toContainEqual(expect.objectContaining({ level: 'warn' }));
  });

  it('closes connections still open after its drain timeout', async () => {
    const { listener, logs } = await serve([boundCustomer], () => Promise.resolve({}));
    // A request whose body never arrives keeps its connection open.
    const socket = connect(listener.getPort() ?? 0, '127.0.0.1');
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(
      'POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{',
    );
    socket.on('error', () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await listener.stop();
    socket.destroy();
    expect(logs.entries.map(({ message }) => message)).toContain(
      'The MCP listener closed connections still open after its drain timeout',
    );
  });
});

describe('the Host and Origin headers (LMCP-009, LMCP-010)', () => {
  const call = { name: 'find-orders', arguments: { status: 'open' } };

  it('refuses a web page whose origin it does not allow, in an execution of its own, without calling the tool', async () => {
    const calls: string[] = [];
    const { base, events, context } = await serve(
      [boundCustomer],
      (id) => {
        calls.push(id);
        return Promise.resolve({ orders: [] });
      },
      { session: { resolve: () => Promise.resolve({ customerId: 'c1' }) } },
    );
    const send = async (origin: string) => {
      const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          origin,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: call }),
      });
      return { status: response.status, type: response.headers.get('content-type'), body: await response.text() };
    };

    // A page of another site, and one of an opaque origin, such as a
    // sandboxed frame.
    expect(await send('https://evil.example')).toEqual({
      ...refused('Invalid Origin: evil.example'),
      type: 'application/json',
    });
    expect(await send('null')).toEqual({ ...refused('Invalid Origin header: null'), type: 'application/json' });
    expect(calls).toEqual([]);
    // A page of this machine, such as the MCP Inspector's.
    const allowed = await send('http://localhost:6274');
    expect(allowed.status).toBe(200);
    expect(allowed.body).toContain('"structuredContent":{"orders":[]}');
    expect(calls).toEqual(['find-orders']);

    const host = new URL(base).host;
    expect(events.emitted).toEqual([
      { name: 'request.rejected', data: { reason: 'origin', host, origin: 'https://evil.example' } },
      { name: 'request.rejected', data: { reason: 'origin', host, origin: 'null' } },
      { name: 'tool.completed', data: expect.objectContaining({ tool: 'find-orders' }) },
    ]);
    // Each in an execution of its own, with its session.
    expect(context.values.map(({ request, session }) => [(request as McpRequest).headers.origin, session])).toEqual([
      ['https://evil.example', { id: 's1', customerId: 'c1' }],
      ['null', { id: 's1', customerId: 'c1' }],
      ['http://localhost:6274', { id: 's1', customerId: 'c1' }],
    ]);
  });

  it('refuses a request for another host while it listens on a loopback address, as one through DNS rebinding is', async () => {
    const { listener, events } = await serve([boundCustomer], () => Promise.resolve({}));
    const port = listener.getPort() ?? 0;

    // The page names its own host, and sends its own origin.
    expect(await post(port, { host: `evil.example:${port}`, origin: `http://evil.example:${port}` })).toEqual(
      refused('Invalid Host: evil.example'),
    );
    for (const host of [`localhost:${port}`, `LocalHost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]) {
      expect((await post(port, { host })).status).toBe(200);
    }
    expect(events.emitted).toEqual([
      {
        name: 'request.rejected',
        data: { reason: 'host', host: `evil.example:${port}`, origin: `http://evil.example:${port}` },
      },
    ]);
  });

  it('allows the hosts and origins the script names in place of those of the loopback address', async () => {
    const { listener, events } = await serve([boundCustomer], () => Promise.resolve({}), {
      config: { allowedHosts: 'mcp.example.com, LOCALHOST', allowedOrigins: ['app.example.com', 'moz-extension://*'] },
    });
    const port = listener.getPort() ?? 0;

    expect((await post(port, { host: 'mcp.example.com' })).status).toBe(200);
    expect((await post(port, { host: `localhost:${port}` })).status).toBe(200);
    expect(await post(port, { host: `127.0.0.1:${port}` })).toEqual(refused('Invalid Host: 127.0.0.1'));
    for (const origin of ['https://app.example.com', 'http://app.example.com:8080', 'moz-extension://8f2d0c35-5b9f']) {
      expect((await post(port, { host: 'mcp.example.com', origin })).status).toBe(200);
    }
    expect(await post(port, { host: 'mcp.example.com', origin: 'http://localhost:6274' })).toEqual(
      refused('Invalid Origin: localhost'),
    );
    expect(events.emitted.map(({ data }) => (data as { reason: string }).reason)).toEqual(['host', 'origin']);
  });

  it('fails to be built with a setting that names no host, or an entry that is not a host name', () => {
    const build = (config: Pick<McpListenerConfig, 'allowedHosts' | 'allowedOrigins'>) => () =>
      new McpListener('order-tools', { port: 0, ...config }, new Logs(), new Events(), undefined);
    expect(build({ allowedHosts: 'mcp.example.com, https://mcp.example.com' })).toThrow(
      "The MCP listener 'order-tools': each of allowedHosts must be a host name or an IP address, such as " +
        "mcp.example.com, without a scheme or a port, not 'https://mcp.example.com'",
    );
    expect(build({ allowedOrigins: 'https://*' })).toThrow(
      "The MCP listener 'order-tools': each of allowedOrigins must be the host name of an origin",
    );
    expect(build({ allowedHosts: ' , ' })).toThrow(
      "The MCP listener 'order-tools': allowedHosts must name at least one host",
    );
    expect(build({ allowedHosts: ['localhost'], allowedOrigins: 'localhost' })).not.toThrow();
  });
});

// The values the runtime keeps for the code a listener runs, such as a
// progress channel, and the scope that code runs in.
class Values implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<{
    values: Map<ScopeKey<unknown>, unknown>;
    scope: ExecutionScope;
  }>();

  session(): Session | undefined {
    return undefined;
  }

  values(): ExecutionValues {
    return { config: {} };
  }

  scope(): ExecutionScope {
    return this.storage.getStore()?.scope ?? {};
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.storage.getStore()?.values.get(key) as T | undefined;
  }

  trace(): undefined {
    return undefined;
  }

  within<T>(scope: ExecutionScope, fn: () => T): T {
    const frame = this.storage.getStore() ?? { values: new Map<ScopeKey<unknown>, unknown>(), scope: {} };
    return this.storage.run({ ...frame, scope: { ...frame.scope, ...scope } }, fn);
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    const frame = this.storage.getStore() ?? { values: new Map<ScopeKey<unknown>, unknown>(), scope: {} };
    return this.storage.run({ ...frame, values: new Map(frame.values).set(key, value) }, fn);
  }
}

describe('McpListener, with a client that asks for progress', () => {
  const values = new Values();
  // An agent that starts and uses a tool, reporting both as the runtime's
  // emitter would.
  const resolve: WorkflowResolver = (id) =>
    values.within({ workflowId: id }, () => {
      const progress = values.get(PROGRESS);
      const run = progress?.started(id);
      if (run !== undefined) {
        progress?.partial(run, { answer: 'never sent' });
      }
      for (const tool of ['shipping-cost', 'boxes']) {
        if (progress?.accepts('tool.started', values.scope()) === true) {
          progress.event({
            name: 'tool.started',
            type: 'Agent',
            component: id,
            message: 'A tool was called',
            workflow: id,
            step: undefined,
            data: { tool, secret: 'x' },
            public: { tool },
          });
        }
      }
      return Promise.resolve({ answer: 'It costs €9.50.' });
    });

  // A tools/call, with a progress token, and every message of the stream
  // that answers it.
  async function callWithProgress(base: string, name: string, token?: string) {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: {}, ...(token === undefined ? {} : { _meta: { progressToken: token } }) },
      }),
    });
    const text = await response.text();
    const lines = text.split('\n').filter((line) => line.startsWith('data: '));
    return (lines.length === 0 ? [text] : lines.map((line) => line.slice(6))).map(
      (line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown>; result?: unknown },
    );
  }

  it('tells it of the events its Progress block names, as notifications before the result', async () => {
    const forms = [
      new ProgressEventForm(
        'boxes',
        'tool.started',
        { resolve: ({ event }) => Promise.resolve((event as { data: { tool: string } }).data.tool === 'boxes') },
        {
          resolve: ({ event }) =>
            Promise.resolve(`Choosing a box (${(event as { data: { secret: string } }).data.secret})`),
        },
      ),
    ];
    const tool = new McpTool(
      'assistant',
      workflow('assistant', { type: 'object' }),
      undefined,
      undefined,
      new ProgressOptions(['tool.started'], false, false, forms),
    );
    const { base } = await serve([tool], resolve, { context: values });
    const messages = await callWithProgress(base, 'assistant', 'p1');
    expect(messages.filter(({ method }) => method === 'notifications/progress').map(({ params }) => params)).toEqual([
      { progressToken: 'p1', progress: 1, message: 'A tool was called (tool.started) {"tool":"shipping-cost"}' },
      { progressToken: 'p1', progress: 2, message: 'Choosing a box (x)' },
    ]);
    expect(messages.at(-1)?.result).toMatchObject({ structuredContent: { answer: 'It costs €9.50.' } });
  });

  it('sends nothing without a progress token, or for a tool without Progress, and reports a form that fails', async () => {
    const failing = new ProgressOptions(undefined, false, false, [
      new ProgressEventForm('broken', 'tool.started', undefined, { resolve: () => Promise.reject(new Error('no')) }),
    ]);
    const { base, events } = await serve(
      [
        new McpTool('assistant', workflow('assistant', { type: 'object' }), undefined, undefined, failing),
        new McpTool('plain', workflow('plain', { type: 'object' }), undefined, undefined),
      ],
      resolve,
      { context: values },
    );
    for (const [name, token] of [
      ['assistant', undefined],
      ['plain', 'p2'],
      ['assistant', 'p3'],
    ] as const) {
      const messages = await callWithProgress(base, name, token);
      expect(messages.filter(({ method }) => method === 'notifications/progress')).toEqual([]);
      expect(messages.at(-1)?.result).toMatchObject({ structuredContent: { answer: 'It costs €9.50.' } });
    }
    expect(events.emitted.filter(({ name }) => name === 'progress.event.failed')).toEqual([
      {
        name: 'progress.event.failed',
        data: { tool: 'assistant', form: 'broken', event: 'tool.started', error: 'no' },
      },
      {
        name: 'progress.event.failed',
        data: { tool: 'assistant', form: 'broken', event: 'tool.started', error: 'no' },
      },
    ]);
  });

  it("emits its events in the listener's span, a form's that fails in the run too", async () => {
    const telemetry = new RecordingTelemetry();
    const failing = new ProgressOptions(undefined, false, false, [
      new ProgressEventForm('broken', 'tool.started', undefined, { resolve: () => Promise.reject(new Error('no')) }),
    ]);
    // The run is in a span of its own, which the workflow names, as the
    // progress events it reports are.
    const run = telemetry.handle('Workflow', 'assistant');
    const { base, events } = await serve(
      [new McpTool('assistant', workflow('assistant', { type: 'object' }), undefined, undefined, failing)],
      (id, params) => run.span('Workflow(@assistant)', {}, () => resolve(id, params)),
      { context: values, telemetry: telemetry.handle('McpListener', 'order-tools') },
    );
    events.current = () => telemetry.current()?.spanId;
    await callWithProgress(base, 'assistant', 'p4');

    const [server] = telemetry.named('McpListener(order-tools)');
    expect(telemetry.named('Workflow(@assistant)')[0]?.parentSpanId).toBe(server?.spanId);
    expect(events.spans).toEqual([
      ['progress.event.failed', server?.spanId],
      ['progress.event.failed', server?.spanId],
      ['tool.completed', server?.spanId],
    ]);
  });
});

describe('a call of a tool it is given to handle (inject)', () => {
  const session: IResolver = {
    resolve: (context) =>
      Promise.resolve({
        customerId: (context.request as { headers: Record<string, string> }).headers['x-customer-id'],
      }),
  };

  function listenerOf(options: { session?: IResolver; path?: string } = {}) {
    const events = new Events();
    const listener = new McpListener(
      'order-tools',
      { port: 0, ...(options.path === undefined ? {} : { path: options.path }) },
      new Logs(),
      events,
      undefined,
      { session: options.session },
    );
    listener.setTools([boundCustomer]);
    return { listener, events };
  }

  it('runs the tool in an execution of its own, with the request for its session, and gives its result', async () => {
    const calls: [string, unknown][] = [];
    const { listener } = listenerOf({ session, path: '/tools' });
    const context = contextOf((id, params) => {
      calls.push([id, params]);
      return Promise.resolve({ orders: [] });
    });
    const reply = await listener.inject(context, {
      tool: 'find-orders',
      arguments: { status: 'open' },
      headers: { 'x-customer-id': 'c1' },
    });
    expect(reply).toEqual({ content: [{ type: 'text', text: '{"orders":[]}' }], structuredContent: { orders: [] } });
    expect(calls).toEqual([['find-orders', { status: 'open', customerId: 'c1' }]]);
    expect(context.values[0]?.request).toEqual({ method: 'POST', path: '/tools', headers: { 'x-customer-id': 'c1' } });
  });

  it('names the headers in lower case, as over HTTP, and keeps a list as the list it is', async () => {
    const calls: [string, unknown][] = [];
    const { listener } = listenerOf({ session });
    const context = contextOf((id, params) => {
      calls.push([id, params]);
      return Promise.resolve({ orders: [] });
    });
    await listener.inject(context, {
      tool: 'find-orders',
      arguments: { status: 'open' },
      headers: { 'X-Customer-Id': 'c1', Accept: ['application/json', 'text/event-stream'] },
    });
    expect(calls).toEqual([['find-orders', { status: 'open', customerId: 'c1' }]]);
    expect(context.values[0]?.request).toEqual({
      method: 'POST',
      path: '/mcp',
      headers: { 'x-customer-id': 'c1', accept: ['application/json', 'text/event-stream'] },
    });
  });

  it('reports a session mapping that fails, gives what went wrong, and refuses a tool it does not offer', async () => {
    const failing: IResolver = { resolve: () => Promise.reject(new Error('No headers')) };
    const { listener, events } = listenerOf({ session: failing });
    const context = contextOf(() =>
      Promise.reject(new WorkflowParamsError('find-orders', [{ message: 'status is required' }])),
    );
    const reply = await listener.inject(context, { tool: 'find-orders' });
    expect(reply).toMatchObject({ isError: true });
    expect(events.emitted.map(({ name }) => name)).toEqual(['session.unmapped', 'tool.rejected']);
    expect(context.values[0]?.request).toEqual({ method: 'POST', path: '/mcp', headers: {} });
    await expect(listener.inject(context, { tool: 'missing' })).rejects.toThrow(
      "The MCP listener 'order-tools' has no tool 'missing'. Its tools: find-orders",
    );
    const { listener: empty } = listenerOf();
    empty.setTools(undefined);
    await expect(empty.inject(context, null)).rejects.toThrow("has no tool 'undefined'. Its tools: none");
  });

  it('checks neither the Host nor the Origin header, since it has no HTTP request (LMCP-009)', async () => {
    const { listener, events } = listenerOf({ session });
    const reply = await listener.inject(
      contextOf(() => Promise.resolve({ orders: [] })),
      {
        tool: 'find-orders',
        arguments: { status: 'open' },
        headers: { 'x-customer-id': 'c1', host: 'evil.example', origin: 'https://evil.example' },
      },
    );
    expect(reply).toMatchObject({ structuredContent: { orders: [] } });
    expect(events.emitted.map(({ name }) => name)).toEqual(['tool.completed']);
  });
});

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
  const PARENT_ID = '00f067aa0ba902b7';
  const traceparent = `00-${TRACE_ID}-${PARENT_ID}-01`;
  // A tool whose parameters all come from the client.
  const plain = new McpTool('find-orders', workflow('find-orders', orders), 'Lists the orders', undefined);
  const ORDERS = { status: 'open', customerId: 'c1' };
  // Where the listener is written: line 12 of the script, counted from 0.
  const written: SourceLocation = { file: 'index.tess', importChain: [], line: 11, column: 3 };

  it("calls a tool in a server span named for the listener, which continues the trace of the request's _meta", async () => {
    const telemetry = new RecordingTelemetry();
    const inside: (string | undefined)[] = [];
    const { rpc } = await serve(
      [plain],
      () => {
        inside.push(telemetry.current()?.spanId);
        return Promise.resolve({ orders: [] });
      },
      { telemetry: telemetry.handle('McpListener', 'order-tools'), source: written },
    );
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS, _meta: { traceparent } });

    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'McpListener(order-tools)',
        kind: 'server',
        traceId: TRACE_ID,
        parentSpanId: PARENT_ID,
        attributes: {
          'tessere.component.type': 'McpListener',
          'tessere.component.id': 'order-tools',
          'tessere.block.type': 'McpListener',
          'tessere.block.id': 'order-tools',
          'code.file.path': 'index.tess',
          'code.line.number': 12,
          'mcp.method.name': 'tools/call',
          'gen_ai.tool.name': 'find-orders',
          'tessere.session.id': 's1',
        },
        failure: undefined,
      }),
    ]);
    expect(inside).toEqual([telemetry.spans[0]?.spanId]);
    expect(telemetry.values('mcp.server.operation.duration').map(({ attributes }) => attributes)).toEqual([
      { 'mcp.method.name': 'tools/call', 'gen_ai.tool.name': 'find-orders' },
    ]);
  });

  it("holds the span of the tool's run, which what it calls names, and none of the tool's own", async () => {
    const telemetry = new RecordingTelemetry();
    // The workflow names its run's span, as the call block the tool is: `Workflow(@find-orders)`.
    const run = telemetry.handle('Workflow', 'find-orders');
    const { rpc } = await serve([plain], () => run.span('Workflow(@find-orders)', {}, () => ({ orders: [] })), {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS });

    expect(telemetry.spans.map(({ name, kind }) => [name, kind])).toEqual([
      ['McpListener(order-tools)', 'server'],
      ['Workflow(@find-orders)', 'internal'],
    ]);
    const [server, called] = telemetry.spans;
    expect(server?.parentSpanId).toBeUndefined();
    expect(called?.parentSpanId).toBe(server?.spanId);
  });

  it('builds the name of its spans once, and gives a listener built in code no place in a script', async () => {
    const telemetry = new RecordingTelemetry();
    const { rpc } = await serve([plain], () => Promise.resolve({ orders: [] }), {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS });
    await rpc('tools/list');

    expect(telemetry.spans.map(({ name }) => name)).toEqual(['McpListener(order-tools)', 'McpListener(order-tools)']);
    for (const span of telemetry.spans) {
      expect(span.attributes).not.toHaveProperty(['code.file.path']);
      expect(span.attributes).not.toHaveProperty(['code.line.number']);
    }
  });

  it('puts the session values traced names on the span, and only those, never on the duration (LSN-011)', async () => {
    const telemetry = new RecordingTelemetry();
    const session: IResolver = {
      resolve: (context) =>
        Promise.resolve({
          correlationId: (context.request as { headers: Record<string, string> }).headers['x-correlation-id'],
          customer: 'Ada',
        }),
    };
    const { rpc } = await serve([plain], () => Promise.resolve({ orders: [] }), {
      session,
      traced: ['correlationId'],
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS }, { 'x-correlation-id': 'c-1' });

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1', 'tessere.session.correlationId': 'c-1' });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
    expect(telemetry.values('mcp.server.operation.duration').map(({ attributes }) => attributes)).toEqual([
      { 'mcp.method.name': 'tools/call', 'gen_ai.tool.name': 'find-orders' },
    ]);
  });

  it("continues the trace of the headers of an MCP request without one in its _meta, and lists tools in the listener's span alone", async () => {
    const telemetry = new RecordingTelemetry();
    const { rpc } = await serve([plain], () => Promise.resolve({}), {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/list', {}, { traceparent });
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'McpListener(order-tools)',
        kind: 'server',
        traceId: TRACE_ID,
        parentSpanId: PARENT_ID,
        attributes: expect.objectContaining({
          'tessere.block.type': 'McpListener',
          'tessere.block.id': 'order-tools',
          'mcp.method.name': 'tools/list',
        }) as unknown,
      }),
    ]);
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['gen_ai.tool.name']);
  });

  it('fails the span of a tool whose workflow fails, and not of one whose arguments are refused', async () => {
    const telemetry = new RecordingTelemetry();
    const { rpc } = await serve(
      [plain],
      (_id, params) =>
        (params as { status?: string }).status === 'open'
          ? Promise.reject(new Error('database password is wrong'))
          : Promise.reject(new WorkflowParamsError('find-orders', [{ message: 'status is required' }])),
      { telemetry: telemetry.handle('McpListener', 'order-tools') },
    );
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS });
    await rpc('tools/call', { name: 'find-orders', arguments: { customerId: 'c1' } });
    await rpc('tools/call', { name: 'nope', arguments: {} });

    const [failed, refused, unknown] = telemetry.spans;
    expect(failed?.failure).toEqual({ type: 'Error', message: 'database password is wrong' });
    expect(failed?.attributes['tessere.outcome']).toBe('failed');
    expect(refused?.failure).toBeUndefined();
    expect(refused?.attributes['tessere.outcome']).toBe('rejected');
    expect(unknown?.name).toBe('McpListener(order-tools)');
    expect(unknown?.attributes['gen_ai.tool.name']).toBe('nope');
    expect(unknown?.failure?.type).toBeDefined();
    expect(telemetry.values('mcp.server.operation.duration').map(({ attributes }) => attributes['error.type'])).toEqual(
      ['Error', undefined, unknown?.failure?.type],
    );
  });

  it('records no telemetry while it is off', async () => {
    // Its handles still record what they are asked for, so any span or measurement shows.
    const telemetry = new RecordingTelemetry(false);
    const { rpc } = await serve([plain], () => Promise.resolve({ orders: [] }), {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/list', {}, { traceparent });
    const reply = await rpc('tools/call', { name: 'find-orders', arguments: ORDERS, _meta: { traceparent } });
    expect(reply.result).toMatchObject({ structuredContent: { orders: [] } });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('calls a tool it is given to handle in a span too', async () => {
    const telemetry = new RecordingTelemetry();
    const listener = new McpListener('order-tools', { port: 0 }, new Logs(), new Events(), undefined, {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    listener.setTools([plain]);
    await listener.inject(
      contextOf(() => Promise.resolve({})),
      {
        tool: 'find-orders',
        arguments: ORDERS,
        headers: { traceparent },
      },
    );
    expect(telemetry.spans).toEqual([
      expect.objectContaining({ name: 'McpListener(order-tools)', traceId: TRACE_ID, parentSpanId: PARENT_ID }),
    ]);
  });

  it("emits the events of a call it is given to handle in the listener's span, a session mapping that fails too", async () => {
    const telemetry = new RecordingTelemetry();
    const events = new Events();
    events.current = () => telemetry.current()?.spanId;
    const listener = new McpListener('order-tools', { port: 0 }, new Logs(), events, undefined, {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
      session: { resolve: () => Promise.reject(new Error('No headers')) },
    });
    listener.setTools([plain]);
    await listener.inject(
      contextOf(() => Promise.resolve({})),
      { tool: 'find-orders', arguments: ORDERS },
    );
    const [server] = telemetry.named('McpListener(order-tools)');
    expect(server?.spanId).toBeDefined();
    expect(events.spans).toEqual([
      ['session.unmapped', server?.spanId],
      ['tool.completed', server?.spanId],
    ]);
  });
});

describe('detail in traces (OBS-012 to OBS-014)', () => {
  // A tool whose parameters all come from the client.
  const plain = new McpTool('find-orders', workflow('find-orders', orders), 'Lists the orders', undefined);
  const ORDERS = { status: 'open', customerId: 'c-42' };
  // What a request carries that its span may capture: a header the operator
  // names, and one that holds credentials.
  const HEADERS = { 'x-request-id': 'r-1', authorization: 'Bearer s3cret' };
  // A resolver of a traced map, which says what it reads, as the builder's do.
  const value = (resolve: (context: ExpressionContext) => unknown, reads?: readonly string[]): IResolver => ({
    resolve: (context) => Promise.resolve(resolve(context)),
    ...(reads === undefined ? {} : { reads, readsComplete: true }),
  });
  // A workflow whose arguments the client gets wrong without a status.
  const refusing = (_id: string, params: unknown) =>
    (params as { status?: string }).status === undefined
      ? Promise.reject(new WorkflowParamsError('find-orders', [{ message: 'status is required' }]))
      : Promise.resolve({ orders: [{ id: 'o-7', note: 'deliver to the back door' }] });

  it("captures the query and the headers named of a call whose result has isError, under 'failed', on its span, which it refuses and doesn't fail", async () => {
    const telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      headers: ['X-Request-Id', 'authorization'],
    });
    const { rpc } = await serve([plain], refusing, { telemetry: telemetry.handle('McpListener', 'order-tools') });
    const reply = await rpc(
      'tools/call',
      { name: 'find-orders', arguments: { customerId: 'c-42' } },
      HEADERS,
      '?token=abc&page=2',
    );
    expect(reply.result).toMatchObject({ isError: true });

    const [span] = telemetry.spans;
    expect(span?.failure).toBeUndefined();
    expect(span?.refused).toBe(true);
    expect(span?.attributes).toMatchObject({
      'url.query': 'token=REDACTED&page=2',
      'http.request.header.x-request-id': ['r-1'],
    });
    // Credentials never, even when the operator names them (OBS-012).
    expect(JSON.stringify(span?.attributes)).not.toMatch(/s3cret|authorization/);
    // A tool's arguments and result aren't requests'.
    expect(JSON.stringify(span?.attributes)).not.toContain('c-42');
  });

  it("captures nothing of a call that succeeds under 'failed', and builds nothing for it", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: 'all', headers: ['x-request-id'] });
    const { rpc } = await serve([plain], refusing, { telemetry: telemetry.handle('McpListener', 'order-tools') });
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS }, HEADERS);

    expect(telemetry.spans[0]?.refused).toBe(false);
    // One for requests, one for prompts.
    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['http.request.header.x-request-id']);
  });

  it("captures a call whose workflow fails under 'failed', and no tool's arguments or result under 'always'", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['requests'], headers: ['x-request-id'] });
    const { rpc } = await serve([plain], () => Promise.reject(new Error('the database is down')), {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS }, HEADERS);
    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'http.request.header.x-request-id': ['r-1'] });

    const always = new RecordingTelemetry(true, { capture: ['requests'], when: 'always', headers: ['x-request-id'] });
    const served = await serve([plain], refusing, { telemetry: always.handle('McpListener', 'order-tools') });
    await served.rpc('tools/call', { name: 'find-orders', arguments: ORDERS }, HEADERS);
    const [span] = always.spans;
    expect(span?.attributes).toMatchObject({ 'http.request.header.x-request-id': ['r-1'] });
    expect(span?.attributes).not.toHaveProperty(['url.query']);
    expect(JSON.stringify(span?.attributes)).not.toMatch(/c-42|back door|gen_ai\.tool\.call/);
  });

  it("captures a listing, which no tool takes, only under 'always', and never refuses it", async () => {
    for (const when of ['failed', 'always'] as const) {
      const telemetry = new RecordingTelemetry(true, { capture: ['requests'], when, headers: ['x-request-id'] });
      const { rpc } = await serve([plain], refusing, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      await rpc('tools/list', {}, HEADERS, '?key=k');

      const [span] = telemetry.spans;
      expect(span?.refused).toBe(false);
      if (when === 'failed') {
        expect(telemetry.capturesBuilt).toBe(0);
      } else {
        expect(span?.attributes).toMatchObject({
          'url.query': 'key=REDACTED',
          'http.request.header.x-request-id': ['r-1'],
        });
        // The tools a listing gives aren't captured either.
        expect(JSON.stringify(span?.attributes)).not.toContain('Lists the orders');
      }
    }
  });

  it("keeps nothing, and makes no closure, while it doesn't capture requests or prompts, or telemetry is off", async () => {
    for (const telemetry of [
      new RecordingTelemetry(true, { capture: ['params', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      const { rpc } = await serve([plain], refusing, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      await rpc('tools/call', { name: 'find-orders', arguments: {} }, HEADERS, '?token=abc');
      await rpc('tools/list', {}, HEADERS);
      expect(telemetry.captureCalls).toBe(0);
    }
  });

  describe("a tool call's arguments and result, under prompts (OBS-014 to OBS-016)", () => {
    // A tool whose Params and Result mark values sensitive, and which binds
    // the tenant, which the client neither sees nor gives.
    const payments = new McpTool(
      'pay',
      workflow(
        'pay',
        {
          type: 'object',
          properties: [
            { name: 'order', schema: { type: 'string' }, required: true },
            {
              name: 'card',
              schema: {
                type: 'object',
                properties: [
                  { name: 'number', schema: { type: 'string', sensitive: true }, required: true },
                  { name: 'holder', schema: { type: 'string' }, required: true },
                ],
              },
              required: true,
            },
            { name: 'tenant', schema: { type: 'string' }, required: true },
          ],
        },
        {
          type: 'object',
          properties: [
            { name: 'receipt', schema: { type: 'string' }, required: true },
            { name: 'token', schema: { type: 'string', sensitive: true }, required: true },
          ],
        },
      ),
      'Pays for an order',
      value(() => ({ tenant: 'acme-bound' })),
    );
    const paid = () => Promise.resolve({ receipt: 'r-9', token: 'tok-secret' });
    const json = (attribute: unknown): unknown => JSON.parse(attribute as string);

    it("captures the client's arguments and the result under 'always', masked by Params and Result, without what the script binds", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
      const { rpc } = await serve([payments], paid, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      const reply = await rpc('tools/call', {
        name: 'pay',
        arguments: { order: 'o-7', card: { number: '4111 1111', holder: 'Ann' } },
      });
      expect(reply.result).toMatchObject({ structuredContent: { receipt: 'r-9' } });

      const attributes = telemetry.spans[0]?.attributes ?? {};
      expect(json(attributes['gen_ai.tool.call.arguments'])).toEqual({
        order: 'o-7',
        card: { number: SENSITIVE_MASK, holder: 'Ann' },
      });
      expect(json(attributes['gen_ai.tool.call.result'])).toEqual({ receipt: 'r-9', token: SENSITIVE_MASK });
      expect(JSON.stringify(attributes)).not.toMatch(/4111|tok-secret|acme-bound/);
    });

    it('masks a part the client gave in another shape than Params expect whole, where it holds a sensitive value', async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
      const { rpc } = await serve([payments], paid, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      await rpc('tools/call', { name: 'pay', arguments: { order: 'o-7', card: '4111 1111 Ann' } });

      expect(json(telemetry.spans[0]?.attributes['gen_ai.tool.call.arguments'])).toEqual({
        order: 'o-7',
        card: SENSITIVE_MASK,
      });
    });

    it("captures a refused call's arguments, and no result, under 'failed', and a failed one's too", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'] });
      const { rpc } = await serve([plain], refusing, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      await rpc('tools/call', { name: 'find-orders', arguments: { customerId: 'c-42' } });
      const [refused] = telemetry.spans;
      expect(refused?.refused).toBe(true);
      expect(json(refused?.attributes['gen_ai.tool.call.arguments'])).toEqual({ customerId: 'c-42' });
      expect(refused?.attributes).not.toHaveProperty(['gen_ai.tool.call.result']);

      const failing = new RecordingTelemetry(true, { capture: ['prompts'] });
      const served = await serve([plain], () => Promise.reject(new Error('the database is down')), {
        telemetry: failing.handle('McpListener', 'order-tools'),
      });
      await served.rpc('tools/call', { name: 'find-orders', arguments: ORDERS });
      const [failed] = failing.spans;
      expect(failed?.failure).toBeDefined();
      expect(json(failed?.attributes['gen_ai.tool.call.arguments'])).toEqual(ORDERS);
      expect(failed?.attributes).not.toHaveProperty(['gen_ai.tool.call.result']);
    });

    it("builds nothing for a call that completes under 'failed'", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'] });
      const { rpc } = await serve([payments], paid, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      await rpc('tools/call', { name: 'pay', arguments: { order: 'o-7', card: { number: '4111', holder: 'Ann' } } });

      expect(telemetry.captureCalls).toBe(1);
      expect(telemetry.capturesBuilt).toBe(0);
      expect(JSON.stringify(telemetry.spans[0]?.attributes)).not.toContain('gen_ai.tool.call');
    });

    it('cuts a long argument by its structure, so that what is recorded stays JSON', async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
      const { rpc } = await serve([plain], refusing, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      await rpc('tools/call', { name: 'find-orders', arguments: { customerId: 'c'.repeat(10_000), status: 'open' } });

      const recorded = telemetry.spans[0]?.attributes['gen_ai.tool.call.arguments'] as string;
      expect(recorded.length).toBeLessThanOrEqual(4096);
      const parsed = json(recorded) as Record<string, string>;
      expect(parsed.customerId).toMatch(/^c+…$/);
    });

    it('captures nothing of a listing, and nothing while telemetry is off', async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
      const { rpc } = await serve([plain], refusing, { telemetry: telemetry.handle('McpListener', 'order-tools') });
      await rpc('tools/list');
      expect(telemetry.captureCalls).toBe(0);

      const off = new RecordingTelemetry(false, { capture: ['prompts'], when: 'always' });
      const served = await serve([payments], paid, { telemetry: off.handle('McpListener', 'order-tools') });
      await served.rpc('tools/call', {
        name: 'pay',
        arguments: { order: 'o-7', card: { number: '4111', holder: 'A' } },
      });
      expect(off.captureCalls).toBe(0);
      expect(off.spans).toEqual([]);
    });
  });

  it('keeps putting the session values that a list names on the span, as tessere.session.<name> (LSN-011)', async () => {
    const telemetry = new RecordingTelemetry();
    const { rpc } = await serve([plain], refusing, {
      session: value(() => ({ requestId: 'r-1' })),
      traced: ['requestId'],
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/list');

    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'tessere.session.requestId': 'r-1' });
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).some((name) => name.startsWith('tessere.traced.'))).toBe(
      false,
    );
  });

  it("puts the values of the listener's map, from the request as it came in and the session, and of a tool's on the span of each request", async () => {
    const telemetry = new RecordingTelemetry();
    const tool = new McpTool(
      'find-orders',
      workflow('find-orders', orders),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        tenant: value(({ request }) => (request as McpRequest).headers['x-tenant'], ['request.headers.x-tenant']),
        client: value(() => 'the tool', []),
        keys: value((context) => Object.keys(context).sort().join(','), ['config', 'session', 'vars']),
      },
    );
    const { rpc, events } = await serve([tool], refusing, {
      session: value(() => ({ requestId: 'r-1' })),
      traced: {
        requestId: value(({ session }) => (session as Session).requestId, ['session.requestId']),
        client: value(({ request }) => (request as McpRequest).headers['x-client'], ['request.headers.x-client']),
        path: value(({ request }) => (request as McpRequest).path, ['request.path']),
      },
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    const headers = { 'x-client': 'claude', 'x-tenant': 'acme' };
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS }, headers);
    await rpc('tools/list', {}, headers);

    const [call, listing] = telemetry.spans;
    expect(call?.attributes).toMatchObject({
      'tessere.traced.requestId': 'r-1',
      'tessere.traced.path': '/mcp',
      'tessere.traced.tenant': 'acme',
      // The tool's value wins over the listener's of the same name.
      'tessere.traced.client': 'the tool',
      // What the tool's params read, without what vars would hold.
      'tessere.traced.keys': 'config,request,session,vars',
    });
    // No list, so no session values but its id.
    expect(call?.attributes).not.toHaveProperty(['tessere.session.requestId']);
    // A listing has the listener's values alone.
    expect(listing?.attributes).toMatchObject({ 'tessere.traced.client': 'claude', 'tessere.traced.requestId': 'r-1' });
    expect(listing?.attributes).not.toHaveProperty(['tessere.traced.tenant']);
    expect(events.emitted.map(({ name }) => name)).not.toContain('traced.failed');
  });

  it("puts a tool's values on the span of a call it is given to handle", async () => {
    const telemetry = new RecordingTelemetry();
    const tool = new McpTool(
      'find-orders',
      workflow('find-orders', orders),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        tenant: value(({ request }) => (request as McpRequest).headers['x-tenant'], ['request.headers.x-tenant']),
      },
    );
    const listener = new McpListener('order-tools', { port: 0 }, new Logs(), new Events(), undefined, {
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    listener.setTools([tool]);
    await listener.inject(
      contextOf(() => Promise.resolve({})),
      { tool: 'find-orders', arguments: ORDERS, headers: { 'X-Tenant': 'acme' } },
    );
    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'tessere.traced.tenant': 'acme' });
  });

  it('records a header that holds credentials, or all of them, that a value of a map reads as REDACTED', async () => {
    const telemetry = new RecordingTelemetry();
    const header = (name: string) => (context: ExpressionContext) => (context.request as McpRequest).headers[name];
    const { rpc } = await serve([plain], refusing, {
      traced: {
        auth: value(header('authorization'), ['request.headers.Authorization']),
        all: value(({ request }) => (request as McpRequest).headers, ['request.headers']),
        client: value(header('x-client'), ['request.headers.x-client']),
      },
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/list', {}, { authorization: 'Bearer s3cret', 'x-client': 'claude' });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.traced.auth': 'REDACTED',
      'tessere.traced.all': 'REDACTED',
      'tessere.traced.client': 'claude',
    });
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name, counting each', async () => {
    const telemetry = new RecordingTelemetry();
    const failing = value(() => {
      throw new Error('no such header');
    });
    const tool = new McpTool(
      'find-orders',
      workflow('find-orders', orders),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        order: failing,
      },
    );
    const { rpc, events } = await serve([tool], refusing, {
      traced: { client: failing },
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    for (let count = 0; count < 2; count += 1) {
      expect((await rpc('tools/call', { name: 'find-orders', arguments: ORDERS })).result).not.toHaveProperty([
        'isError',
      ]);
    }

    const failed = events.emitted.filter(({ name }) => name === 'traced.failed');
    expect(failed.map(({ data }) => data)).toEqual([
      { block: 'McpListener(order-tools)', name: 'client', error: { message: 'no such header' } },
      { block: 'Workflow(@find-orders)', name: 'order', error: { message: 'no such header' } },
    ]);
    const counted = { 'tessere.block.type': 'McpListener', 'tessere.block.id': 'order-tools' };
    const tools = { 'tessere.block.type': 'Workflow', 'tessere.block.id': 'find-orders' };
    expect(telemetry.values('tessere.traced.failures').map(({ attributes }) => attributes)).toEqual([
      { ...counted, 'tessere.traced.name': 'client' },
      { ...tools, 'tessere.traced.name': 'order' },
      { ...counted, 'tessere.traced.name': 'client' },
      { ...tools, 'tessere.traced.name': 'order' },
    ]);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  it('evaluates no map while telemetry is off (OBS-006)', async () => {
    const telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const counting = value(() => {
      evaluated += 1;
      return 1;
    });
    const tool = new McpTool(
      'find-orders',
      workflow('find-orders', orders),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        order: counting,
      },
    );
    const { rpc } = await serve([tool], refusing, {
      traced: { client: counting },
      telemetry: telemetry.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/call', { name: 'find-orders', arguments: ORDERS });
    await rpc('tools/list');
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  // Params that mark the customer's token sensitive, and a Result that marks its key.
  const signed: Schema = {
    type: 'object',
    properties: [
      { name: 'customerId', schema: { type: 'string' }, required: true },
      { name: 'token', schema: { type: 'string', sensitive: true } },
    ],
  };
  const keyed: Schema = {
    type: 'object',
    properties: [
      { name: 'count', schema: { type: 'integer' } },
      { name: 'key', schema: { type: 'string', sensitive: true } },
    ],
  };

  function debugged(recording: RecordingDebugger, tools: McpTool[]): McpListener {
    const listener = new McpListener('order-tools', { port: 0 }, new Logs(), new Events(), undefined, {
      debug: recording.handle('McpListener', 'order-tools'),
    });
    listener.setTools(tools);
    return listener;
  }

  it('runs each call of a tool in a frame at the tool, with a point once its parameters are mapped and one at its result', async () => {
    const recording = new RecordingDebugger();
    const bound: IResolver = { resolve: () => Promise.resolve({ customerId: 'c1' }) };
    const tool = new McpTool('find-orders', workflow('find-orders', signed, keyed), undefined, bound, undefined, at(4));
    await debugged(recording, [tool]).inject(
      contextOf(() => Promise.resolve({ count: 2, key: 'k-1' })),
      {
        tool: 'find-orders',
        arguments: { token: 't-1' },
        headers: { 'x-customer-id': 'c1' },
      },
    );

    expect(recording.frames).toMatchObject([
      { name: 'Workflow(@find-orders)', source: at(4), parent: undefined, threadName: 'tools/call find-orders' },
    ]);
    expect(recording.trace()).toEqual(['call Workflow(@find-orders)', 'reply Workflow(@find-orders)']);
    const [call, reply] = recording.points;
    // The call's point is its event's too: it shows the request, and the client's arguments.
    expect(call).toMatchObject({
      source: at(4),
      values: {
        request: { method: 'POST', headers: { 'x-customer-id': 'c1' } },
        session: { id: 's1' },
        arguments: { token: SENSITIVE_MASK },
        params: { customerId: 'c1', token: SENSITIVE_MASK },
      },
    });
    expect(call?.values).not.toHaveProperty('config');
    expect(reply).toMatchObject({
      source: at(4),
      values: { response: { structuredContent: { count: 2, key: SENSITIVE_MASK } } },
    });
    expect(JSON.stringify(recording.points)).not.toMatch(/t-1|k-1/);
  });

  it('reports a mapping that fails at the tool, and gives what went wrong as the reply', async () => {
    const recording = new RecordingDebugger();
    const broken = new Error('No such header');
    const listener = debugged(recording, [
      new McpTool('find-orders', workflow('find-orders', signed), undefined, { resolve: () => Promise.reject(broken) }),
      new McpTool('lookup', workflow('lookup', signed), undefined, undefined),
    ]);
    await listener.inject(
      contextOf(() => Promise.resolve({})),
      { tool: 'find-orders', arguments: { token: 't-1' } },
    );
    // Arguments that what the tool calls rejects are the client's: the reply says so, and nothing fails.
    const rejected = new WorkflowParamsError('lookup', []);
    await listener.inject(
      contextOf(() => Promise.reject(rejected)),
      { tool: 'lookup', arguments: {} },
    );

    expect(recording.trace()).toEqual([
      'failure Workflow(@find-orders)',
      'reply Workflow(@find-orders)',
      'call Workflow(@lookup)',
      'reply Workflow(@lookup)',
    ]);
    expect(recording.named('failure')[0]).toMatchObject({
      error: broken,
      values: { arguments: { token: SENSITIVE_MASK } },
    });
    expect(recording.named('reply').map(({ values }) => values.response)).toMatchObject([
      { isError: true },
      { isError: true },
    ]);
  });

  it('reports nothing for tools/list, or a tool it does not have', async () => {
    const recording = new RecordingDebugger();
    const plain = new McpTool('find-orders', workflow('find-orders', orders), undefined, undefined);
    const { rpc } = await serve([plain], () => Promise.resolve({ orders: [] }), {
      debug: recording.handle('McpListener', 'order-tools'),
    });
    await rpc('tools/list');
    await rpc('tools/call', { name: 'nothing', arguments: {} });
    expect(recording.frames).toEqual([]);

    await rpc('tools/call', { name: 'find-orders', arguments: { customerId: 'c1', status: 'open' } });
    expect(recording.trace()).toEqual(['call Workflow(@find-orders)', 'reply Workflow(@find-orders)']);
  });

  it("names a tool's frame after what it calls, as a reference, and reports nothing while debugging is off", async () => {
    const assistant: IWorkflow & { getType(): string } = {
      ...workflow('assistant', { type: 'object', properties: [] }),
      getType: () => 'Agent',
    };
    const recording = new RecordingDebugger();
    await debugged(recording, [new McpTool('assistant', assistant, undefined, undefined)]).inject(
      contextOf(() => Promise.resolve('Hello')),
      { tool: 'assistant', arguments: {} },
    );
    expect(recording.frames.map(({ name }) => name)).toEqual(['Agent(@assistant)']);

    const off = new RecordingDebugger(false);
    await debugged(off, [new McpTool('assistant', assistant, undefined, undefined)]).inject(
      contextOf(() => Promise.resolve('Hello')),
      { tool: 'assistant', arguments: {} },
    );
    expect(off.points).toEqual([]);
  });
});
