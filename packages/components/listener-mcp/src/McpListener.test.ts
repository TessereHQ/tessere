import { connect } from 'node:net';
import { afterEach, describe, expect, it } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IEventEmitter,
  ILogger,
  IResolver,
  IWorkflow,
  JsonSchema,
  ListenerContext,
  LogInput,
  WorkflowResolver,
} from '@tessere/core';
import { WorkflowParamsError } from '@tessere/core';
import { McpListener } from './McpListener';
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
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: typeof data === 'function' ? (data as () => unknown)() : data });
  }
}

function workflow(id: string, params: JsonSchema | undefined, result?: JsonSchema): IWorkflow {
  return {
    getId: () => id,
    getDescription: () => `The ${id} workflow`,
    getSignature: () => ({ id, description: `The ${id} workflow`, params, result }),
    run: () => Promise.reject(new Error('run through the resolver')),
  };
}

const orders: JsonSchema = {
  type: 'object',
  properties: { customerId: { type: 'string' }, status: { type: 'string' } },
  required: ['customerId', 'status'],
};

// Executions as the framework starts them: with the request, and the session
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
      session: { id: 's1' },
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
  options: { session?: IResolver; path?: string } = {},
) {
  const logs = new Logs();
  const events = new Events();
  const listener = new McpListener(
    'order-tools',
    'Order tools',
    { port: 0, host: '127.0.0.1', drainTimeout: 50, ...(options.path === undefined ? {} : { path: options.path }) },
    options.session,
    logs,
    events,
  );
  listener.setTools(tools);
  const context = contextOf(resolve);
  await listener.start(context);
  running.push(listener);
  const base = `http://127.0.0.1:${listener.getPort() ?? 0}`;
  let id = 0;
  // One JSON-RPC request, as an MCP client of the 2025-06-18 revision sends
  // it, with the result or error its server-sent event holds.
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    id += 1;
    const response = await fetch(`${base}${options.path ?? '/mcp'}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        'x-customer-id': 'c1',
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
          inputSchema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] },
          outputSchema: { type: 'object' },
        },
        {
          name: 'lookup',
          description: 'The lookup workflow',
          inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
        },
      ],
    });
    expect(listener.getId()).toBe('order-tools');
    expect(listener.getDescription()).toBe('Order tools');
    expect(listener.getType()).toBe('McpListener');
    expect(listener.getConfig().port).toBe(0);
  });

  it('calls a tool through the framework, with the parameters the script binds', async () => {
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

  it('tells the client what is wrong with arguments a workflow rejects, and not why a workflow failed', async () => {
    const { rpc, events } = await serve(
      [new McpTool('find-orders', workflow('find-orders', orders), undefined, undefined)],
      (id, params) =>
        (params as { status?: string }).status === undefined
          ? Promise.reject(new WorkflowParamsError(id, ["'status' is required"]))
          : Promise.reject(new Error('database password is wrong')),
    );
    expect((await rpc('tools/call', { name: 'find-orders', arguments: {} })).result).toEqual({
      content: [
        { type: 'text', text: '{"error":"The arguments are not valid","problems":["\'status\' is required"]}' },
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
        data: { tool: 'find-orders', reason: 'parameters', problems: ["'status' is required"] },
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
      undefined,
      { port: listener.getPort() ?? 0, host: '127.0.0.1' },
      undefined,
      new Logs(),
      new Events(),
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
