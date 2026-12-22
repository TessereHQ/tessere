import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type {
  ExecutionScope,
  ExecutionValues,
  IEventEmitter,
  IExecutionContext,
  ScopeKey,
  SourceLocation,
} from '@tessere/core';
import { isToolProvider, RecordingTelemetry, TOOL_CALL } from '@tessere/core';
import { Client } from '@modelcontextprotocol/client';
import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { NodeIncomingMessageLike } from '@modelcontextprotocol/node';
import type { Tool } from '@modelcontextprotocol/server';
import type { McpConnectorConfig } from '.';
import { McpConnector, McpConnectorConfigError, McpConnectorRequestError, TYPE } from '.';

type Emitted = { name: string; data: unknown };

class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data: typeof data === 'function' ? (data as () => unknown)() : data });
  }

  named(name: string): unknown[] {
    return this.emitted.filter((event) => event.name === name).map((event) => event.data);
  }
}

// The tools of the test server.
const TOOLS: Tool[] = [
  {
    name: 'echo',
    description: 'Gives back what it is given',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'weigh',
    description: 'Weighs a parcel',
    inputSchema: { type: 'object', properties: { kg: { type: 'number' } }, required: ['kg'] },
    outputSchema: { type: 'object', properties: { grams: { type: 'number' } } },
    annotations: { idempotentHint: true },
  },
  { name: 'refund', description: 'Refunds an order', inputSchema: { type: 'object' } },
  { name: 'broken', description: 'Always reports a failure', inputSchema: { type: 'object' } },
  { name: 'slow', description: 'Takes its time', inputSchema: { type: 'object' } },
  { name: 'hang', description: 'Never answers', inputSchema: { type: 'object' } },
  {
    name: 'gated',
    description: 'Answers once the test opens its gate',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
  },
];

// What the test server received, and what it is to do with the next
// requests.
type ServerState = {
  url: string;
  // The JSON-RPC methods of the requests it received, in order.
  methods: string[];
  // The `_meta` of each tools/list and tools/call request, in order.
  metas: unknown[];
  // The headers of the last request.
  headers: IncomingMessage['headers'];
  // How many of the next requests of a method are answered with 503, as if
  // nothing had answered.
  unavailable: Map<string, number>;
  // The methods whose requests are refused, or the calls of a tool, as
  // `tools/call echo`, with the HTTP status and the body, if any, of the
  // answer.
  refused: Map<string, { status: number; body?: string }>;
  // The calls of a tool, as `tools/call echo`, answered with 200 and this
  // body as JSON, which isn't a valid answer.
  garbled: Map<string, string>;
  // The methods whose requests are never answered.
  silent: Set<string>;
  // Opens the gate that the calls of `gated` wait for.
  open: () => void;
  // The names of the tools whose calls it received, in order.
  called: string[];
  // With sessions, the session ids it still knows, and the last one given.
  sessions: Set<string> | undefined;
  lastSession: string | undefined;
  // The methods of the DELETE requests that end a session.
  terminated: string[];
  close: () => Promise<void>;
};

const servers: ServerState[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

function body(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      resolve(text === '' ? undefined : JSON.parse(text));
    });
    req.on('error', reject);
  });
}

// The low-level Server, as the MCP listener uses, so that the tests give
// the client exactly the answers they mean to.
// eslint-disable-next-line @typescript-eslint/no-deprecated -- the high-level McpServer would shape the answers itself
function mcpServer(gate: Promise<void>): Server {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
  const server = new Server({ name: 'test', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler('tools/list', () => Promise.resolve({ tools: TOOLS }));
  server.setRequestHandler('tools/call', async (request) => {
    const { name, arguments: args = {} } = request.params;
    switch (name) {
      case 'echo':
        return { content: [{ type: 'text', text: String(args.text) }] };
      case 'weigh':
        return {
          content: [{ type: 'text', text: 'Weighed' }],
          structuredContent: { grams: Number(args.kg) * 1000 },
        };
      case 'refund':
        return { content: [{ type: 'text', text: 'Refunded' }] };
      case 'broken':
        return {
          content: [
            { type: 'text', text: 'The order does not exist' },
            { type: 'image', data: 'AA==', mimeType: 'image/png' },
          ],
          isError: true,
        };
      case 'slow':
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { content: [{ type: 'text', text: 'Done' }] };
      case 'hang':
        return new Promise(() => undefined);
      case 'gated':
        await gate;
        return { content: [{ type: 'text', text: 'Through' }] };
      default:
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `There is no tool '${name}'`);
    }
  });
  return server;
}

// Serves the test tools over Streamable HTTP, statelessly. With sessions, it
// also gives each connection a session id, as a stateful server does, and
// answers 404 for one it no longer knows.
async function serve(options: { sessions?: boolean } = {}): Promise<ServerState> {
  let open = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const handle = toNodeHandler(createMcpHandler(() => mcpServer(gate)));
  let next = 0;
  const state: ServerState = {
    url: '',
    methods: [],
    metas: [],
    headers: {},
    unavailable: new Map(),
    refused: new Map(),
    garbled: new Map(),
    silent: new Set(),
    open,
    called: [],
    sessions: options.sessions === true ? new Set() : undefined,
    lastSession: undefined,
    terminated: [],
    close: () => Promise.resolve(),
  };
  const http: HttpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      state.headers = req.headers;
      const session = req.headers['mcp-session-id'];
      if (req.method === 'DELETE') {
        state.terminated.push(String(session));
        state.sessions?.delete(String(session));
        res.writeHead(200).end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const message = (await body(req)) as { method?: string } | undefined;
      const method = message?.method ?? '';
      state.methods.push(method);
      const params = (message as { params?: { _meta?: unknown; name?: string } } | undefined)?.params;
      if (method === 'tools/list' || method === 'tools/call') {
        state.metas.push(params?._meta);
      }
      if (method === 'tools/call') {
        state.called.push(String(params?.name));
      }
      const failures = state.unavailable.get(method) ?? 0;
      if (failures > 0) {
        state.unavailable.set(method, failures - 1);
        res.writeHead(503).end();
        return;
      }
      if (state.silent.has(method)) {
        return;
      }
      const garbled = state.garbled.get(`${method} ${String(params?.name)}`);
      if (garbled !== undefined) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(garbled);
        return;
      }
      const refusal = state.refused.get(method) ?? state.refused.get(`${method} ${String(params?.name)}`);
      if (refusal !== undefined) {
        res.writeHead(refusal.status).end(refusal.body);
        return;
      }
      if (state.sessions !== undefined) {
        if (typeof session === 'string' && !state.sessions.has(session)) {
          res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Unknown session' }));
          return;
        }
        if (session === undefined) {
          next += 1;
          state.lastSession = `session-${next}`;
          state.sessions.add(state.lastSession);
          res.setHeader('mcp-session-id', state.lastSession);
        }
      }
      await handle(req as NodeIncomingMessageLike, res, message);
    })();
  });
  await new Promise<void>((resolve) => {
    http.listen(0, '127.0.0.1', resolve);
  });
  const { port } = http.address() as AddressInfo;
  state.url = `http://127.0.0.1:${port}/mcp?key=secret`;
  state.close = () =>
    new Promise((resolve) => {
      http.closeAllConnections();
      http.close(() => {
        resolve();
      });
    });
  servers.push(state);
  return state;
}

function connector(config: Partial<McpConnectorConfig> & { url: string }): { connector: McpConnector; events: Events } {
  const events = new Events();
  return { connector: new McpConnector('remote', 'A remote server', config, events), events };
}

// The url as the events report it.
function reported(server: ServerState): string {
  return server.url.replace('?key=secret', '');
}

describe('McpConnector', () => {
  describe('construction', () => {
    it('describes itself', () => {
      const config = { url: 'http://localhost/mcp' };
      const { connector: mcp } = connector(config);
      expect(mcp.getType()).toBe(TYPE);
      expect(mcp.getId()).toBe('remote');
      expect(mcp.getDescription()).toBe('A remote server');
      expect(mcp.getConfig()).toBe(config);
      expect(isToolProvider(mcp)).toBe(true);
    });

    it.each(['not a url', 'ftp://example.com/mcp', undefined])('refuses the url %p', (url) => {
      let error: unknown;
      try {
        connector({ url } as McpConnectorConfig);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(McpConnectorConfigError);
      expect(error).toMatchObject({ field: 'url', value: url, id: 'remote' });
    });

    it.each([
      ['timeout', -1],
      ['retryCount', 1.5],
      ['retryDelay', '10'],
      ['toolsTtl', -5],
    ])('refuses a %s of %p', (field, value) => {
      const make = () => connector({ url: 'http://localhost/mcp', [field]: value });
      expect(make).toThrow(McpConnectorConfigError);
      expect(make).toThrow(`McpConnector ${field} must be a whole number of zero or more`);
    });
  });

  describe('do', () => {
    it('calls a tool, with the headers of its config, and gives its content and text', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, headers: { Authorization: 'Bearer token' } });
      const response = await mcp.do({ tool: 'echo', arguments: { text: 'hello' } });
      expect(response).toEqual({ content: [{ type: 'text', text: 'hello' }], isError: false, text: 'hello' });
      expect(server.headers.authorization).toBe('Bearer token');
      expect(events.named('call.completed')).toEqual([{ tool: 'echo', isError: false, duration: expect.any(Number) }]);
      await mcp.close();
    });

    it('gives structured content', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url });
      const response = await mcp.do({ tool: 'weigh', arguments: { kg: 2 } });
      expect(response).toMatchObject({ structuredContent: { grams: 2000 }, isError: false, text: 'Weighed' });
      await mcp.close();
    });

    it('gives a failure the tool reports as an answer, with the text of its content', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url });
      const response = await mcp.do({ tool: 'broken' });
      expect(response.isError).toBe(true);
      expect(response.text).toBe('The order does not exist');
      expect(response.content).toHaveLength(2);
      expect(events.named('call.completed')).toEqual([{ tool: 'broken', isError: true, duration: expect.any(Number) }]);
      await mcp.close();
    });

    it('fails for a tool the server does not have, without trying again', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, retryCount: 3 });
      const error = await mcp.do({ tool: 'missing' }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(McpConnectorRequestError);
      expect(error).toMatchObject({
        message: "Failed to call the MCP tool 'missing'",
        operation: 'tools/call',
        tool: 'missing',
        attempts: 1,
      });
      expect(events.named('call.retried')).toEqual([]);
      expect(events.named('call.failed')).toEqual([
        { operation: 'tools/call', tool: 'missing', error: expect.any(String), duration: expect.any(Number) },
      ]);
      await mcp.close();
    });

    it('gives the HTTP status of a call the server refuses, also when it sends no body', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url });
      server.refused.set('tools/call', { status: 401 });
      await expect(mcp.do({ tool: 'echo', arguments: { text: 'x' } })).rejects.toThrow(
        "Failed to call the MCP tool 'echo'",
      );
      expect(events.named('call.failed')).toEqual([
        {
          operation: 'tools/call',
          tool: 'echo',
          status: 401,
          error: 'HTTP 401 Unauthorized',
          duration: expect.any(Number),
        },
      ]);
      await mcp.close();
    });

    it.each([
      [502, 'upstream down', 'HTTP 502 Bad Gateway: Error POSTing to endpoint: upstream down'],
      [401, 'Invalid token:', 'HTTP 401 Unauthorized: Error POSTing to endpoint: Invalid token:'],
    ])(
      "gives the HTTP status %p of a refusal before the SDK's message, with the body %p",
      async (status, text, error) => {
        const server = await serve();
        const { connector: mcp, events } = connector({ url: server.url });
        server.refused.set('tools/call', { status, body: text });
        await expect(mcp.do({ tool: 'echo' })).rejects.toThrow(McpConnectorRequestError);
        expect(events.named('call.failed')).toEqual([expect.objectContaining({ status, error })]);
        await mcp.close();
      },
    );

    it.each([
      ['no tool', {}, 'An MCP request must name its tool'],
      ['an empty tool', { tool: '' }, 'An MCP request must name its tool'],
      [
        'arguments that are not an object',
        { tool: 'echo', arguments: [1] },
        "The arguments of the tool 'echo' must be an object",
      ],
    ])('refuses a request with %s, without calling the server', async (_, request, message) => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url });
      await expect(mcp.do(request as never)).rejects.toThrow(message);
      expect(server.methods).toEqual([]);
    });
  });

  describe('as a tool provider', () => {
    it('lists the tools, with what the server says of them, and keeps the listing', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url });
      const tools = await mcp.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(['echo', 'weigh', 'refund', 'broken', 'slow', 'hang', 'gated']);
      expect(tools[0]).toEqual({
        name: 'echo',
        description: 'Gives back what it is given',
        inputSchema: TOOLS[0]?.inputSchema,
        outputSchema: undefined,
        readOnly: true,
        idempotent: undefined,
      });
      expect(tools[1]).toMatchObject({ outputSchema: TOOLS[1]?.outputSchema, idempotent: true });
      await mcp.listTools();
      expect(server.methods.filter((method) => method === 'tools/list')).toHaveLength(1);
      expect(events.named('tools.listed')).toEqual([{ url: reported(server), count: 7, duration: expect.any(Number) }]);
      await mcp.close();
    });

    it('lists the tools again once the listing is older than toolsTtl', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url, toolsTtl: 0 });
      await mcp.listTools();
      await mcp.listTools();
      expect(server.methods.filter((method) => method === 'tools/list')).toHaveLength(2);
      await mcp.close();
    });

    it('gives a result as text for a model, or its structured content as JSON', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url });
      expect(await mcp.callTool('echo', { text: 'hi' })).toEqual({ output: 'hi', isError: false });
      expect(await mcp.callTool('weigh', { kg: 1 })).toEqual({
        output: '{"grams":1000}',
        isError: false,
        structured: { grams: 1000 },
      });
      expect(await mcp.callTool('broken', {})).toEqual({ output: 'The order does not exist', isError: true });
      await mcp.close();
    });
  });

  describe('timeouts and retries', () => {
    it('fails a call that takes longer than its timeout', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, timeout: 100 });
      await expect(mcp.do({ tool: 'slow' })).rejects.toThrow(McpConnectorRequestError);
      expect(events.named('call.failed')).toHaveLength(1);
      await mcp.close();
    });

    it("gives its timeout to the SDK's requests, so that one above the SDK's 60 seconds applies", async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url, timeout: 90000 });
      const connect = jest.spyOn(Client.prototype, 'connect');
      const listTools = jest.spyOn(Client.prototype, 'listTools');
      const callTool = jest.spyOn(Client.prototype, 'callTool');
      try {
        await mcp.listTools();
        await mcp.callTool('echo', { text: 'hi' });
        expect(connect).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ timeout: 90000 }));
        expect(listTools).toHaveBeenCalledWith(undefined, expect.objectContaining({ timeout: 90000 }));
        expect(callTool).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ timeout: 90000 }));
      } finally {
        connect.mockRestore();
        listTools.mockRestore();
        callTool.mockRestore();
        await mcp.close();
      }
    });

    it('tries a listing that gets no answer again, after retryDelay', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, retryCount: 2, retryDelay: 5 });
      server.unavailable.set('tools/list', 2);
      expect(await mcp.listTools()).toHaveLength(7);
      expect(events.named('call.retried')).toEqual([
        { operation: 'tools/list', attempt: 1, status: 503, error: 'HTTP 503 Service Unavailable' },
        { operation: 'tools/list', attempt: 2, status: 503, error: 'HTTP 503 Service Unavailable' },
      ]);
      await mcp.close();
    });

    it('gives up once the retries are used up', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url, retryCount: 1 });
      server.unavailable.set('tools/list', 5);
      await expect(mcp.listTools()).rejects.toMatchObject({ operation: 'tools/list', attempts: 2 });
      await mcp.close();
    });

    it('tries a tool the server says is read-only or idempotent again', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, retryCount: 1 });
      await mcp.listTools();
      server.unavailable.set('tools/call', 1);
      expect(await mcp.callTool('echo', { text: 'again' })).toMatchObject({ output: 'again' });
      server.unavailable.set('tools/call', 1);
      expect(await mcp.callTool('weigh', { kg: 3 })).toMatchObject({ structured: { grams: 3000 } });
      expect(events.named('call.retried')).toHaveLength(2);
      await mcp.close();
    });

    it('does not try a tool that may change something again', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, retryCount: 3 });
      await mcp.listTools();
      server.unavailable.set('tools/call', 1);
      await expect(mcp.do({ tool: 'refund' })).rejects.toMatchObject({ attempts: 1 });
      expect(events.named('call.retried')).toEqual([]);
      await mcp.close();
    });

    it('does not try a tool again before it knows what the server says of it', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url, retryCount: 3 });
      await mcp.do({ tool: 'echo', arguments: { text: 'connect first' } });
      server.unavailable.set('tools/call', 1);
      await expect(mcp.do({ tool: 'echo', arguments: { text: 'x' } })).rejects.toMatchObject({ attempts: 1 });
      await mcp.close();
    });

    it('stops when its caller gives up, without trying again', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, retryCount: 3 });
      await mcp.listTools();
      const caller = new AbortController();
      const call = mcp.callTool('echo', { text: 'x' }, caller.signal);
      caller.abort();
      await expect(call).rejects.toThrow(McpConnectorRequestError);
      expect(events.named('call.retried')).toEqual([]);
      await mcp.close();
    });

    it('opens a new connection after one failed', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url });
      server.unavailable.set('initialize', 1);
      await expect(mcp.listTools()).rejects.toThrow(McpConnectorRequestError);
      expect(await mcp.listTools()).toHaveLength(7);
      await mcp.close();
    });
  });

  describe('calls that run at the same time', () => {
    // Waits until the server has received a call of the tool.
    async function received(server: ServerState, tool: string): Promise<void> {
      while (!server.called.includes(tool)) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }

    // Lets the connector finish what it does after a call has settled.
    function settled(): Promise<void> {
      return new Promise((resolve) => setImmediate(resolve));
    }

    it('lets a call finish while another times out', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url, timeout: 1500 });
      await mcp.listTools();
      const hung = mcp.do({ tool: 'hang' }).catch((e: unknown) => e);
      await received(server, 'hang');
      // Half the timeout, so that the second call reaches the server before
      // the first times out, and still has time once it has.
      await new Promise((resolve) => setTimeout(resolve, 750));
      const gated = mcp.do({ tool: 'gated' });
      await received(server, 'gated');
      expect(await hung).toBeInstanceOf(McpConnectorRequestError);
      server.open();
      expect(await gated).toMatchObject({ text: 'Through', isError: false });
      expect(server.methods.filter((method) => method === 'initialize')).toHaveLength(1);
      await mcp.close();
    });

    it('lets a call finish while another gets an HTTP error status', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url });
      await mcp.listTools();
      const gated = mcp.do({ tool: 'gated' });
      await received(server, 'gated');
      server.refused.set('tools/call echo', { status: 502, body: 'upstream down' });
      await expect(mcp.do({ tool: 'echo', arguments: { text: 'x' } })).rejects.toThrow(McpConnectorRequestError);
      expect(events.named('call.failed')).toEqual([expect.objectContaining({ tool: 'echo', status: 502 })]);
      server.open();
      expect(await gated).toMatchObject({ text: 'Through' });
      expect(server.methods.filter((method) => method === 'initialize')).toHaveLength(1);
      await mcp.close();
    });

    it('lets a call finish while another gets an answer that is not valid', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url });
      await mcp.listTools();
      const gated = mcp.do({ tool: 'gated' });
      await received(server, 'gated');
      server.garbled.set('tools/call echo', 'not JSON');
      await expect(mcp.do({ tool: 'echo', arguments: { text: 'x' } })).rejects.toThrow(McpConnectorRequestError);
      server.garbled.set('tools/call echo', JSON.stringify({ not: 'JSON-RPC' }));
      await expect(mcp.do({ tool: 'echo', arguments: { text: 'x' } })).rejects.toThrow(McpConnectorRequestError);
      expect(events.named('call.failed')).toHaveLength(2);
      server.open();
      expect(await gated).toMatchObject({ text: 'Through' });
      expect(server.methods.filter((method) => method === 'initialize')).toHaveLength(1);
      await mcp.close();
    });

    it("lets a call finish while another's caller gives up", async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url });
      await mcp.listTools();
      const gated = mcp.do({ tool: 'gated' });
      await received(server, 'gated');
      const caller = new AbortController();
      const hung = mcp.callTool('hang', {}, caller.signal);
      await received(server, 'hang');
      caller.abort();
      await expect(hung).rejects.toThrow(McpConnectorRequestError);
      server.open();
      expect(await gated).toMatchObject({ text: 'Through' });
      await mcp.close();
    });

    it('opens the connection for the others when the caller that opened it gives up', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url });
      const caller = new AbortController();
      const first = mcp.callTool('echo', { text: 'first' }, caller.signal);
      const second = mcp.callTool('echo', { text: 'second' });
      caller.abort();
      await expect(first).rejects.toThrow(McpConnectorRequestError);
      expect(await second).toEqual({ output: 'second', isError: false });
      await mcp.close();
    });

    it('closes at once a connection still opening, whose caller gave up (CONN-005)', async () => {
      const server = await serve();
      server.silent.add('initialize');
      const { connector: mcp } = connector({ url: server.url, timeout: 3000 });
      const caller = new AbortController();
      const call = mcp.callTool('echo', { text: 'x' }, caller.signal);
      while (!server.methods.includes('initialize')) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      caller.abort();
      await expect(call).rejects.toThrow(McpConnectorRequestError);
      const start = performance.now();
      await mcp.close();
      expect(performance.now() - start).toBeLessThan(1500);
    });

    it('opens no connection for a call that it was closed during, and connects again when used again', async () => {
      const server = await serve();
      const { connector: mcp, events } = connector({ url: server.url, retryCount: 2, timeout: 1000 });
      await mcp.listTools();
      const gated = mcp.do({ tool: 'gated' }).catch((e: unknown) => e);
      await received(server, 'gated');
      await mcp.close();
      expect(await gated).toMatchObject({ attempts: 1 });
      expect(events.named('call.retried')).toEqual([]);
      expect(server.methods.filter((method) => method === 'initialize')).toHaveLength(1);
      expect(await mcp.listTools()).toHaveLength(7);
      expect(server.methods.filter((method) => method === 'initialize')).toHaveLength(2);
      await mcp.close();
    });

    it('drops a connection whose session the server forgot, and closes it after its last call', async () => {
      const server = await serve({ sessions: true });
      const { connector: mcp } = connector({ url: server.url });
      const close = jest.spyOn(Client.prototype, 'close');
      try {
        await mcp.listTools();
        const gated = mcp.do({ tool: 'gated' });
        await received(server, 'gated');
        server.sessions?.clear();
        expect(await mcp.do({ tool: 'echo', arguments: { text: 'new' } })).toMatchObject({ text: 'new' });
        expect(server.methods.filter((method) => method === 'initialize')).toHaveLength(2);
        await settled();
        expect(close).not.toHaveBeenCalled();
        server.open();
        expect(await gated).toMatchObject({ text: 'Through' });
        await settled();
        expect(close).toHaveBeenCalledTimes(1);
        await mcp.close();
        expect(close).toHaveBeenCalledTimes(2);
        expect(server.terminated).toEqual([server.lastSession]);
      } finally {
        close.mockRestore();
      }
    });

    it('closes a dropped connection that a call still uses when it is closed (CONN-005)', async () => {
      const server = await serve({ sessions: true });
      const { connector: mcp } = connector({ url: server.url });
      const close = jest.spyOn(Client.prototype, 'close');
      try {
        await mcp.listTools();
        let done = false;
        const gated = mcp.do({ tool: 'gated' }).then(
          (response) => response,
          (error: unknown) => error,
        );
        void gated.finally(() => {
          done = true;
        });
        await received(server, 'gated');
        server.sessions?.clear();
        await mcp.do({ tool: 'echo', arguments: { text: 'new' } });
        await settled();
        expect(done).toBe(false);
        await mcp.close();
        expect(close).toHaveBeenCalledTimes(2);
        expect(await gated).toBeInstanceOf(McpConnectorRequestError);
        expect(server.terminated).toEqual([server.lastSession]);
      } finally {
        close.mockRestore();
      }
    });
  });

  describe('sessions', () => {
    it('opens a session the server has forgotten again, once, without counting it as a retry', async () => {
      const server = await serve({ sessions: true });
      const { connector: mcp, events } = connector({ url: server.url });
      await mcp.listTools();
      const first = server.lastSession;
      server.sessions?.clear();
      expect(await mcp.do({ tool: 'echo', arguments: { text: 'back' } })).toMatchObject({ text: 'back' });
      expect(server.lastSession).not.toBe(first);
      expect(events.named('call.retried')).toEqual([]);
      await mcp.close();
    });

    it('ends its session when it is closed, and opens another when it is used again', async () => {
      const server = await serve({ sessions: true });
      const { connector: mcp } = connector({ url: server.url });
      await mcp.listTools();
      const first = server.lastSession;
      await mcp.close();
      expect(server.terminated).toEqual([first]);
      await mcp.listTools();
      expect(server.lastSession).not.toBe(first);
      await mcp.close();
    });

    it('closes without a connection, and after a connection that failed', async () => {
      const server = await serve();
      const { connector: mcp } = connector({ url: server.url });
      await mcp.close();
      server.unavailable.set('initialize', 1);
      await expect(mcp.listTools()).rejects.toThrow(McpConnectorRequestError);
      await expect(mcp.close()).resolves.toBeUndefined();
    });
  });
});

// The service's executions, as far as the connector reads them: the values
// set under a key for the code running now, as an agent sets a tool call's.
class Context implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<ReadonlyMap<unknown, unknown>>();

  session(): undefined {
    return undefined;
  }

  values(): ExecutionValues {
    return { config: {} };
  }

  scope(): ExecutionScope {
    return {};
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.storage.getStore()?.get(key) as T | undefined;
  }

  trace(): undefined {
    return undefined;
  }

  within<T>(_scope: ExecutionScope, fn: () => T): T {
    return fn();
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    return this.storage.run(new Map([...(this.storage.getStore() ?? []), [key, value]]), fn);
  }
}

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  // Where the script defines the connector: line 31, as an editor counts.
  const source: SourceLocation = { file: 'assistant.tess', importChain: [], line: 30, column: 2 };

  function traced(server: ServerState, telemetry: RecordingTelemetry, context?: IExecutionContext): McpConnector {
    return new McpConnector(
      'remote',
      'A remote server',
      { url: server.url },
      new Events(),
      telemetry.handle('McpConnector', 'remote'),
      { source, context },
    );
  }

  it("calls a tool in a client span named for the connector as the script reaches it, beneath the caller's, and sends its trace in the request's _meta", async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry();
    const remote = traced(server, telemetry);
    await telemetry
      .handle('ConnectorStep', 'echo')
      .span('ConnectorStep(echo)', {}, () => remote.callTool('echo', { text: 'hi' }));

    const [step, call] = telemetry.spans;
    const { port } = new URL(server.url);
    expect(call).toEqual(
      expect.objectContaining({
        name: 'McpConnector(@remote)',
        kind: 'client',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'McpConnector',
          'tessere.component.id': 'remote',
          'tessere.block.type': 'McpConnector',
          'tessere.block.id': 'remote',
          'code.file.path': 'assistant.tess',
          'code.line.number': 31,
          'mcp.method.name': 'tools/call',
          'gen_ai.tool.name': 'echo',
          'server.address': '127.0.0.1',
          'server.port': Number(port),
        },
        failure: undefined,
      }),
    );
    expect(server.metas).toEqual([{ traceparent: `00-${call?.traceId ?? ''}-${call?.spanId ?? ''}-01` }]);
    expect(telemetry.values('mcp.client.operation.duration').map(({ attributes }) => attributes)).toEqual([
      {
        'tessere.component.id': 'remote',
        'mcp.method.name': 'tools/call',
        'gen_ai.tool.name': 'echo',
        'server.address': '127.0.0.1',
        'server.port': Number(port),
      },
    ]);
  });

  it("puts the attributes an agent gives its tool's call on the call's span, under its own, which name the tool as the server does", async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry();
    const context = new Context();
    const remote = traced(server, telemetry, context);
    const toolCall = {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'remote_echo',
      'gen_ai.tool.call.id': 'call-1',
      'tessere.tool.name': 'remote_echo',
      'mcp.method.name': 'tools/list',
    };
    await remote.listTools();
    await context.withValue(TOOL_CALL, toolCall, () => remote.callTool('echo', { text: 'hi' }));

    const [listing, call] = telemetry.spans;
    expect(listing?.attributes).not.toHaveProperty('gen_ai.tool.call.id');
    expect(call?.name).toBe('McpConnector(@remote)');
    expect(call?.attributes).toEqual(
      expect.objectContaining({
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.call.id': 'call-1',
        'tessere.tool.name': 'remote_echo',
        'gen_ai.tool.name': 'echo',
        'mcp.method.name': 'tools/call',
        'tessere.block.type': 'McpConnector',
      }),
    );
    expect(telemetry.values('mcp.client.operation.duration').at(-1)?.attributes).not.toHaveProperty(
      'gen_ai.tool.call.id',
    );
  });

  it("puts the attributes an agent gives on the span of each attempt of a tool's call", async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry();
    const context = new Context();
    const remote = new McpConnector(
      'remote',
      undefined,
      { url: server.url, retryCount: 1 },
      new Events(),
      telemetry.handle('McpConnector', 'remote'),
      { context },
    );
    await remote.listTools();
    server.unavailable.set('tools/call', 1);
    await context.withValue(TOOL_CALL, { 'gen_ai.tool.call.id': 'call-1' }, () => remote.callTool('echo', {}));

    const calls = telemetry.spans.filter(({ attributes }) => attributes['mcp.method.name'] === 'tools/call');
    expect(calls.map(({ name, attributes }) => [name, attributes['gen_ai.tool.call.id']])).toEqual([
      ['McpConnector(@remote)', 'call-1'],
      ['McpConnector(@remote)', 'call-1'],
    ]);
    expect(Object.keys(calls[0]?.attributes ?? {}).filter((name) => name.startsWith('code.'))).toEqual([]);
  });

  it('lists the tools in a span of its own, named for the connector too', async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry();
    await traced(server, telemetry).listTools();
    expect(telemetry.spans.map(({ name, attributes }) => [name, attributes['mcp.method.name']])).toEqual([
      ['McpConnector(@remote)', 'tools/list'],
    ]);
    expect(server.metas).toEqual([
      { traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/) as unknown },
    ]);
  });

  it('fails the span of a tool that reports a failure, as tool_error, and of a call that gets no answer', async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry();
    const remote = traced(server, telemetry);
    await remote.callTool('broken', {});
    server.unavailable.set('tools/call', 1);
    await expect(remote.callTool('refund', {})).rejects.toThrow(McpConnectorRequestError);

    const [broken, refund] = telemetry.spans;
    expect(broken?.failure).toEqual({ type: 'tool_error' });
    expect(refund?.failure?.type).toBeDefined();
    expect(telemetry.values('mcp.client.operation.duration').map(({ attributes }) => attributes['error.type'])).toEqual(
      ['tool_error', refund?.failure?.type],
    );
  });

  it('records no telemetry while it is off', async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry(false);
    const remote = traced(server, telemetry);
    expect(await remote.callTool('echo', { text: 'hi' })).toEqual({ output: 'hi', isError: false });
    await remote.listTools();
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('sends no _meta without telemetry', async () => {
    const server = await serve();
    await connector({ url: server.url }).connector.callTool('echo', { text: 'hi' });
    expect(server.metas).toEqual([undefined]);
  });
});

describe('capture of calls (OBS-012, OBS-014)', () => {
  // The operator names credential headers too, which are never captured.
  const HEADERS = ['x-tenant', 'authorization', 'x-api-key'];

  function capturing(url: string, telemetry: RecordingTelemetry): McpConnector {
    return new McpConnector(
      'remote',
      undefined,
      { url, headers: { 'X-Tenant': 'acme', Authorization: 'Bearer t0k3n', 'X-API-Key': 'k3y' } },
      new Events(),
      telemetry.handle('McpConnector', 'remote'),
    );
  }

  it("captures the URL with its query redacted and the headers by name, never a credential, nor a tool's arguments or result", async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    await capturing(server.url, telemetry).callTool('echo', { text: 'hush' });

    const [call] = telemetry.spans;
    expect(call?.attributes).toEqual(
      expect.objectContaining({
        'url.full': server.url.replace('key=secret', 'key=REDACTED'),
        'http.request.header.x-tenant': ['acme'],
      }),
    );
    const names = Object.keys(call?.attributes ?? {});
    expect(names.filter((name) => /authorization|api-key|gen_ai\.tool\.call/.test(name))).toEqual([]);
    expect(JSON.stringify(call?.attributes)).not.toMatch(/t0k3n|k3y|secret|hush/);
    expect(call?.captured.map(({ kind }) => kind)).toEqual(['calls']);
  });

  it("captures under 'failed' only on an attempt that failed, and builds nothing for one that succeeded", async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], headers: HEADERS });
    const remote = capturing(server.url, telemetry);
    await remote.callTool('echo', { text: 'hi' });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    await remote.callTool('broken', {});

    const [succeeded, broken] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['url.full']);
    expect(broken?.attributes).toEqual(expect.objectContaining({ 'http.request.header.x-tenant': ['acme'] }));
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    const server = await serve();
    const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await capturing(server.url, other).callTool('echo', { text: 'hi' });
    expect(other.captureCalls).toBe(0);
    expect(other.spans[0]?.attributes).not.toHaveProperty(['url.full']);

    const off = new RecordingTelemetry(false, { capture: 'all', when: 'always', headers: HEADERS });
    await capturing(server.url, off).callTool('echo', { text: 'hi' });
    expect(off.captureCalls).toBe(0);
    expect(off.capturesBuilt).toBe(0);
    expect(off.spans).toEqual([]);
  });

  it('captures the causes of the error an attempt failed with', async () => {
    const server = await serve();
    const url = server.url;
    await server.close();
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    await expect(capturing(url, telemetry).callTool('echo', {})).rejects.toThrow(McpConnectorRequestError);

    expect(telemetry.spans[0]?.attributes['tessere.error.causes']).toEqual(
      expect.arrayContaining([expect.stringMatching(/ECONNREFUSED/)]),
    );
  });
});

describe("capture of a tool call's arguments and result, under prompts (OBS-014 to OBS-016)", () => {
  function capturing(url: string, telemetry: RecordingTelemetry): McpConnector {
    return new McpConnector('remote', undefined, { url }, new Events(), telemetry.handle('McpConnector', 'remote'));
  }
  const json = (attribute: unknown): unknown => JSON.parse(attribute as string);

  it("captures the arguments and the result of a call under 'always', a step's as an agent's, but nothing of a listing", async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    const remote = capturing(server.url, telemetry);
    await remote.listTools();
    await remote.callTool('weigh', { kg: 2 });
    await remote.do({ tool: 'echo', arguments: { text: 'hi' } });

    const [listing, weigh, echo] = telemetry.spans;
    expect(listing?.captured).toEqual([]);
    expect(json(weigh?.attributes['gen_ai.tool.call.arguments'])).toEqual({ kg: 2 });
    expect(json(weigh?.attributes['gen_ai.tool.call.result'])).toEqual({
      content: [{ type: 'text', text: 'Weighed' }],
      structuredContent: { grams: 2000 },
    });
    expect(json(echo?.attributes['gen_ai.tool.call.arguments'])).toEqual({ text: 'hi' });
    expect(json(echo?.attributes['gen_ai.tool.call.result'])).toEqual({ content: [{ type: 'text', text: 'hi' }] });
    expect(weigh?.captured.map(({ kind }) => kind)).toEqual(['prompts']);
  });

  it("captures under 'failed' a result that reports a failure, and builds nothing for a call that succeeded", async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'] });
    const remote = capturing(server.url, telemetry);
    await remote.callTool('echo', { text: 'hi' });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    await remote.callTool('broken', { order: 'o-7' });

    const [succeeded, broken] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['gen_ai.tool.call.arguments']);
    expect(json(broken?.attributes['gen_ai.tool.call.arguments'])).toEqual({ order: 'o-7' });
    expect(json(broken?.attributes['gen_ai.tool.call.result'])).toEqual({
      content: [
        { type: 'text', text: 'The order does not exist' },
        { type: 'image', data: 'AA==', mimeType: 'image/png' },
      ],
      isError: true,
    });
  });

  it('captures the arguments, and no result, of an attempt that failed with an error', async () => {
    const server = await serve();
    const url = server.url;
    await server.close();
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'] });
    await expect(capturing(url, telemetry).callTool('echo', { text: 'hi' })).rejects.toThrow(McpConnectorRequestError);

    const [attempt] = telemetry.spans;
    expect(json(attempt?.attributes['gen_ai.tool.call.arguments'])).toEqual({ text: 'hi' });
    expect(attempt?.attributes).not.toHaveProperty(['gen_ai.tool.call.result']);
  });

  it('cuts a long argument by its structure, so that what is recorded stays JSON', async () => {
    const server = await serve();
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    await capturing(server.url, telemetry).callTool('refund', { note: 'n'.repeat(10_000), order: 'o-7' });

    const recorded = telemetry.spans[0]?.attributes['gen_ai.tool.call.arguments'] as string;
    expect(recorded.length).toBeLessThanOrEqual(4096);
    expect((json(recorded) as Record<string, string>).note).toMatch(/^n+…$/);
  });

  it('keeps and builds nothing while prompts are not captured, or telemetry is off', async () => {
    const server = await serve();
    const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await capturing(server.url, other).callTool('echo', { text: 'hi' });
    expect(other.captureCalls).toBe(0);

    const off = new RecordingTelemetry(false, { capture: ['prompts'], when: 'always' });
    await capturing(server.url, off).callTool('echo', { text: 'hi' });
    expect(off.captureCalls).toBe(0);
    expect(off.spans).toEqual([]);
  });
});
