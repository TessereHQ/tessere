import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// Telemetry end to end, on the distribution of the end-to-end tests
// (NFR-019), which wires the OpenTelemetry engine as the Standard
// Distribution does: a request to a script's HTTP listener, whose workflow
// calls another service, makes one trace, from the request down to the call,
// which the engine exports to a receiver of the test's own that speaks OTLP
// over HTTP (NFR-017), and the log records the request writes carry the
// trace's ids. The other service is the test's own too. So are the model and
// the MCP server of an agent, whose tools' spans are the workflow's run and
// the MCP connector's calls, which carry the tool call's attributes that the
// agent gives them at run time. The scripts are written to a directory of the
// test's own (NFR-018).

type AnyValue = {
  stringValue?: string;
  intValue?: number | string;
  boolValue?: boolean;
  doubleValue?: number;
  kvlistValue?: { values: KeyValue[] };
};
type KeyValue = { key: string; value: AnyValue };
type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  attributes: KeyValue[];
};
type OtlpLogRecord = {
  body?: AnyValue;
  traceId?: string;
  spanId?: string;
  eventName?: string;
  attributes?: KeyValue[];
};

function attributesOf(attributes: KeyValue[]): Record<string, unknown> {
  return Object.fromEntries(
    attributes.map(({ key, value }) => [
      key,
      value.stringValue ??
        (value.intValue === undefined ? undefined : Number(value.intValue)) ??
        value.boolValue ??
        value.doubleValue,
    ]),
  );
}

// A server of the test's own on a free port, which keeps the requests it is
// sent, and answers each with `answer`.
async function serve(
  answer: (path: string) => { status: number; type: string; body: string },
): Promise<{ server: Server; url: string; requests: { path: string; headers: IncomingHttpHeaders; body: string }[] }> {
  const requests: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      requests.push({ path, headers: request.headers, body: Buffer.concat(chunks).toString('utf8') });
      const { status, type, body } = answer(path);
      response.writeHead(status, { 'content-type': type });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

// An order service: a route whose workflow looks the order up in a shop,
// another HTTP service. Its app log goes to stdout, as JSON, and over OTLP.
const ORDERS = `Service
  name = "Orders"
  version = "1.4.0"

  Config
    port = %env(PORT, "8080")%
    shop_url = %env(SHOP_URL)%

  Logger
    // From debug, for the steps' records.
    level = "debug"

    Sinks
      ConsoleSink
        format = "json"

      OpenTelemetrySink

  HttpConnector(shop)
    Config
      baseUrl = {{ config.shop_url }}

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(get-order)
        method = "GET"
        path = "/orders/{id}"

        Handlers
          Handler
            Workflow(@lookup)
              params
                id = {{ request.params.id }}

            Responders
              Responder
                body = {{ workflow }}

  Workflow(lookup)
    Params
      id: string

    Result
      item: string
      resolver = {{ ({ item: state.order.data.item }) }}

    Steps
      ConnectorStep(order)
        connector = @shop
        options
          method = "GET"
          path = "/orders/{{ params.id }}"
`;

// A service whose requests carry a correlation id, which its Session takes
// from a header. Every span of a request carries each value of its session,
// without the script naming them (OBS-017, LSN-011). Every exported log
// record carries them too, under the same names, whatever the layout gives
// under one of them (SOTEL-001, SOTEL-008).
const CORRELATED = `Service
  name = "Orders"

  Config
    port = %env(PORT, "8080")%

  Logger
    level = "info"

    layout
      message = {{ log.message }}
      "tessere.session.correlationId" = "forged"

    Sinks
      OpenTelemetrySink

  HttpListener(api)
    Session
      correlationId = {{ request.headers["x-correlation-id"] }}
      customer = "Ada"

    Config
      port = {{ config.port }}

    Routes
      Route(ping)
        method = "GET"
        path = "/ping"

        Handlers
          Handler
            Responders
              Responder
                body = {{ ({ ok: true }) }}
`;

// A shipping desk: an agent whose tools are a workflow and the tools of two
// MCP connectors, one of them with a prefix, which the model sees before the
// server's name of the tool. Its model and the MCP server are the test's own.
const DESK = `Service
  name = "Shipping desk"

  Config
    port = %env(PORT, "8080")%
    anthropic_url = %env(ANTHROPIC_URL)%
    mcp_url = %env(MCP_URL)%

  AnthropicModel(claude)
    Config
      apiKey = "test-key"
      model = "claude-test"
      baseUrl = {{ config.anthropic_url }}
      retryCount = 0

  McpConnector(shipping)
    Config
      url = {{ config.mcp_url }}

  McpConnector(carrier)
    Config
      url = {{ config.mcp_url }}

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(ask)
        method = "POST"
        path = "/ask"

        Handlers
          Handler
            Agent(@assistant)
              params
                question = {{ request.body?.question }}

            Responders
              Responder
                body = {{ agent }}

  Agent(assistant)
    description = "Answers questions about parcels"
    model = @claude
    instructions = "You answer questions about parcels with your tools."
    prompt = {{ params.question }}

    Params
      question: string

    Result
      answer: string

    Tools
      Workflow(@shipping-cost)
      Connector(@shipping)
        include = ["delivery-time"]
      Connector(@carrier)
        include = ["track-parcel"]
        prefix = "carrier_"

  Workflow(shipping-cost)
    description = "What shipping a parcel costs, in euros"

    Params
      weight: number
      country: string

    Result
      cost: number
      resolver = {{ ({ cost: state.cost }) }}

    Steps
      DataStep(cost)
        resolver = {{ params.country == "NL" ? 4.5 + params.weight : 19.95 }}
`;

type ContentBlock = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };

// A stand-in for Anthropic's Messages API on a free port, which streams the
// next of `replies` back to each request as server-sent events, as the API
// does, and keeps the requests.
async function anthropicStandIn(
  replies: ((request: { messages: { role: string; content: unknown }[] }) => {
    content: ContentBlock[];
    stop: string;
  })[],
): Promise<{ server: Server; url: string; requests: unknown[] }> {
  const requests: unknown[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Parameters<(typeof replies)[number]>[0];
      requests.push(asked);
      const { content, stop } = replies.shift()?.(asked) ?? { content: [], stop: 'end_turn' };
      const events: string[] = [];
      const event = (type: string, data: Record<string, unknown>) =>
        events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event('message_start', {
        message: {
          id: `msg_${String(requests.length)}`,
          type: 'message',
          role: 'assistant',
          model: 'claude-test',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      });
      content.forEach((block, index) => {
        if (block.type === 'text') {
          event('content_block_start', { index, content_block: { type: 'text', text: '' } });
          event('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } });
        } else {
          event('content_block_start', { index, content_block: { ...block, input: {} } });
          event('content_block_delta', {
            index,
            delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
          });
        }
        event('content_block_stop', { index });
      });
      event('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 7 } });
      event('message_stop', {});
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(events.join(''));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

// The tools of the stand-in MCP server, and what each gives.
const MCP_TOOLS = {
  'delivery-time': {
    description: 'How many working days a parcel takes to arrive',
    properties: { country: { type: 'string' } },
    result: { days: 3 },
  },
  'track-parcel': {
    description: 'Where a parcel is',
    properties: { parcel: { type: 'string' } },
    result: { status: 'in transit' },
  },
};

// A stand-in MCP server on a free port, over Streamable HTTP without
// sessions: it answers JSON-RPC's initialize, lists MCP_TOOLS and calls
// them, and keeps each call it is sent, with its _meta, which carries the
// caller's trace on (SEP-414).
async function mcpStandIn(): Promise<{
  server: Server;
  url: string;
  calls: { name: string; meta: Record<string, string> | undefined }[];
}> {
  const calls: { name: string; meta: Record<string, string> | undefined }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      // No stream of the server's own, which a client may open with GET.
      if (request.method !== 'POST') {
        response.writeHead(405).end();
        return;
      }
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string; name?: string; _meta?: Record<string, string> };
      };
      // A notification, such as notifications/initialized, has no answer.
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const answer = (result: unknown) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      };
      const { params } = message;
      if (message.method === 'initialize') {
        answer({
          protocolVersion: params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'parcels', version: '1.0.0' },
        });
      } else if (message.method === 'tools/list') {
        answer({
          tools: Object.entries(MCP_TOOLS).map(([name, { description, properties }]) => ({
            name,
            description,
            inputSchema: { type: 'object', properties },
          })),
        });
      } else if (message.method === 'tools/call') {
        const name = params?.name ?? '';
        calls.push({ name, meta: params?._meta });
        const { result } = MCP_TOOLS[name as keyof typeof MCP_TOOLS];
        answer({ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
      } else {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, calls };
}

// A service whose workflow names what identifies a request in Telemetry, and
// whose step fails for an order it can't find: with capture on, the spans
// that failed hold what the run was given, masked by its Params (OBS-013,
// OBS-014). Its step's Result says what its value holds, nothing sensitive,
// which a value without one, or with Result: any, may, as a copy of the card.
const DETAILED = `Service
  name = "Orders"

  Config
    port = %env(PORT, "8080")%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(order)
        method = "GET"
        path = "/orders/{id}"

        Handlers
          Handler
            Workflow(@order)
              params
                id = {{ Number(request.params.id) }}
                card = "4111-1111"

            Responders
              Responder
                body = {{ workflow }}

  Workflow(order)
    Params
      id: integer
      card: string
        sensitive = true
    Result: any
    Telemetry
      order = {{ params.id }}
      card = {{ params.card }}
      found = {{ state.find?.name }}
      stage = "checkout"
      label = "order {{ params.id }}"
      paid = "order {{ params.id }}, card {{ params.card }}"
    Steps
      DataStep(find)
        Result
          id: integer
          name: string
          nullable = true
        resolver = {{ [{ id: 1, name: "Kettle" }].find((order) => order.id === params.id) ?? null }}
        Telemetry
          name = {{ state.find.name }}
      AssertStep(known)
        condition = {{ state.find !== null }}
        message = "Every order asked for exists"
`;

// A script written before Telemetry: a listener's list of its session's
// values, and the maps of a route and a workflow, which `tessere validate`
// refuses (DSL-141).
const OLD = `Service
  name = "old"

  Config
    port = %env(PORT, "8080")%

  HttpListener(api)
    Session
      requestId = {{ request.headers["x-request-id"] }}
    traced = ["requestId"]
    Config
      port = {{ config.port }}
    Routes
      Route(order)
        method = "GET"
        path = "/orders/{id}"
        traced
          order = {{ Number(request.params.id) }}
        Handlers
          Handler
            Workflow(@order)
              params
                id = {{ Number(request.params.id) }}
            Responders
              Responder
                body = {{ workflow }}

  Workflow(order)
    Params
      id: integer
    Result: any
    traced
      order = {{ params.id }}
    Steps
      DataStep(order)
        resolver = {{ params.id }}
`;

// A listener with Telemetry, and a route with Telemetry too (OBS-013), which refuses an order that isn't there with a 404, and a
// request that no route takes.
const LISTENING = `Service
  name = "listening"

  Config
    port = %env(PORT, "8080")%

  HttpListener(api)
    Config
      port = {{ config.port }}
    Session
      requestId = {{ request.headers["x-request-id"] }}
    Telemetry
      requestId = {{ session.requestId }}
      client = {{ request.headers["x-client"] }}

    Routes
      Route(order)
        method = "GET"
        path = "/orders/{id}"
        Telemetry
          order = {{ Number(request.params.id) }}
          status = {{ workflow.status }}

        Handlers
          Handler
            Workflow(@order)
              params
                id = {{ Number(request.params.id) }}

            Responders
              Responder(missing)
                condition = {{ workflow.status === "missing" }}
                statusCode = 404
                body
                  message = "No such order"
              Responder
                body = {{ workflow }}

  Workflow(order)
    Params
      id: integer
    Result
      status: string
      resolver
        status = {{ state.status }}
    Steps
      DataStep(status)
        resolver = {{ params.id === 1 ? "open" : "missing" }}
`;

// A service whose Session takes a request id from a header, and a tenant,
// and names neither in a list: every span of a request carries them, down
// to the step and the connector's call to the shop, another service of the
// test's own (OBS-017).
const SESSIONED = `Service
  name = "Orders"

  Config
    port = %env(PORT, "8080")%
    shop_url = %env(SHOP_URL)%

  HttpConnector(shop)
    Config
      baseUrl = {{ config.shop_url }}

  HttpListener(api)
    Config
      port = {{ config.port }}
    Session
      requestId = {{ request.headers["x-request-id"] }}
      tenant = "acme"

    Routes
      Route(get-order)
        method = "GET"
        path = "/orders/{id}"

        Handlers
          Handler
            Workflow(@lookup)
              params
                id = {{ request.params.id }}

            Responders
              Responder
                body = {{ workflow }}

  Workflow(lookup)
    Params
      id: string

    Result
      item: string
      resolver = {{ ({ item: state.order.data.item }) }}

    Steps
      ConnectorStep(order)
        connector = @shop
        options
          method = "GET"
          path = "/orders/{{ params.id }}"
`;

const INCOMING = { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7' };

const closing: (() => Promise<void>)[] = [];
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('OTEL_')));
});

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
  for (const name of Object.keys(process.env).filter((key) => key.startsWith('OTEL_'))) {
    Reflect.deleteProperty(process.env, name);
  }
  Object.assign(process.env, saved);
  jest.restoreAllMocks();
});

describe('telemetry', () => {
  it('makes one trace of a request, from the caller down to the call it makes, and ties its log records to it', async () => {
    const collector = await serve(() => ({ status: 200, type: 'application/json', body: '{}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          collector.server.close(() => {
            resolve();
          }),
        ),
    );
    const shop = await serve(() => ({ status: 200, type: 'application/json', body: '{"item":"tea"}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          shop.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, ORDERS);

    // OpenTelemetry's variables are read from the process's environment, as
    // its exporters read them.
    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const written: string[] = [];
    jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
      done?.();
      return true;
    });
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', TESSERE_TELEMETRY: 'true', PORT: String(port), SHOP_URL: shop.url },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });

    let answer: unknown;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/orders/42?expand=all`, {
        headers: { traceparent: `00-${INCOMING.traceId}-${INCOMING.spanId}-01` },
      });
      answer = await response.json();
    } finally {
      await runtime.close();
    }
    expect(answer).toEqual({ item: 'tea' });

    type Traces = { resourceSpans: { resource: { attributes: KeyValue[] }; scopeSpans: { spans: OtlpSpan[] }[] }[] };
    const exported = collector.requests
      .filter(({ path }) => path === '/v1/traces')
      .map(({ body }) => JSON.parse(body) as Traces);
    const spans = exported.flatMap(({ resourceSpans }) =>
      resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans: own }) => own)),
    );
    const named = (name: string): OtlpSpan => {
      const span = spans.find((candidate) => candidate.name === name);
      if (span === undefined) {
        throw new Error(`No span named ${name}: ${spans.map((candidate) => candidate.name).join(', ')}`);
      }
      return span;
    };

    // The trace mirrors the script (OBS-011): a span for each block that
    // acted, named as the script writes it and nested as the blocks nest,
    // from the listener's server span down to the connector's client span,
    // every other span internal. The handler's call of the workflow and the
    // run are one span, as is the step's call of the connector, both named
    // with their @.
    const byId = new Map(spans.map((span) => [span.spanId, span]));
    const pathOf = (span: OtlpSpan): string => {
      const parent = byId.get(span.parentSpanId ?? '');
      return parent === undefined ? span.name : `${pathOf(parent)} > ${span.name}`;
    };
    const tree = spans.map((span): [string, number] => [pathOf(span), span.kind]);
    expect(tree.sort(([a], [b]) => (a < b ? -1 : 1))).toEqual([
      ['HttpListener(api)', 2],
      ['HttpListener(api) > Route(get-order)', 1],
      ['HttpListener(api) > Route(get-order) > Handler', 1],
      ['HttpListener(api) > Route(get-order) > Handler > Responder', 1],
      ['HttpListener(api) > Route(get-order) > Handler > Workflow(@lookup)', 1],
      ['HttpListener(api) > Route(get-order) > Handler > Workflow(@lookup) > ConnectorStep(order)', 1],
      [
        'HttpListener(api) > Route(get-order) > Handler > Workflow(@lookup) > ConnectorStep(order) > HttpConnector(@shop)',
        3,
      ],
    ]);
    expect(new Set(spans.map(({ traceId }) => traceId))).toEqual(new Set([INCOMING.traceId]));

    // The request's span continues the caller's trace, and is named for its
    // listener. Its route, without the query string, is in http.route.
    const server = named('HttpListener(api)');
    expect(server).toMatchObject({ traceId: INCOMING.traceId, parentSpanId: INCOMING.spanId });
    expect(attributesOf(server.attributes)).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/orders/{id}',
      'url.path': '/orders/42',
      'http.response.status_code': 200,
      'tessere.route.id': 'get-order',
      'tessere.component.id': 'api',
    });

    // The step's call carries its method, and carried the trace on to the
    // shop.
    const step = named('ConnectorStep(order)');
    const call = named('HttpConnector(@shop)');
    expect(attributesOf(call.attributes)).toMatchObject({ 'http.request.method': 'GET' });
    expect(shop.requests[0]?.headers.traceparent).toBe(`00-${INCOMING.traceId}-${call.spanId}-01`);

    // The service exports under the script's title and version.
    expect(attributesOf(exported[0]?.resourceSpans[0]?.resource.attributes ?? [])).toMatchObject({
      'service.name': 'Orders',
      'service.version': '1.4.0',
      'telemetry.distro.name': '@tessere/qa',
    });

    // The duration of the request, among the metrics exported when the
    // service stopped.
    const metrics = collector.requests.filter(({ path }) => path === '/v1/metrics').map(({ body }) => body);
    expect(metrics.join('\n')).toContain('http.server.request.duration');

    // The app records of the request carry its trace, on stdout and over OTLP.
    const records = written
      .flatMap((chunk) => chunk.split('\n'))
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as { event?: { name?: string }; trace?: { id: string; spanId: string } });
    const completed = records.find(({ event }) => event?.name === 'request.completed');
    expect(completed?.trace).toEqual({ id: INCOMING.traceId, spanId: server.spanId, sampled: true });
    expect(records.find(({ event }) => event?.name === 'step.completed')?.trace?.spanId).toBe(step.spanId);

    type Logs = { resourceLogs: { scopeLogs: { logRecords: OtlpLogRecord[] }[] }[] };
    const logs = collector.requests
      .filter(({ path }) => path === '/v1/logs')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Logs).resourceLogs.flatMap(({ scopeLogs }) =>
          scopeLogs.flatMap(({ logRecords }) => logRecords),
        ),
      );
    expect(logs.find(({ eventName }) => eventName === 'request.completed')).toMatchObject({
      traceId: INCOMING.traceId,
      spanId: server.spanId,
    });
  });

  it('gives the line each block of a request is written on, its workflow and its step among them, counted from 1, as code.line.number', async () => {
    const collector = await serve(() => ({ status: 200, type: 'application/json', body: '{}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          collector.server.close(() => {
            resolve();
          }),
        ),
    );
    const shop = await serve(() => ({ status: 200, type: 'application/json', body: '{"item":"tea"}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          shop.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, ORDERS);

    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    jest.spyOn(process.stdout, 'write').mockImplementation((_chunk: unknown, ...rest: unknown[]) => {
      const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
      done?.();
      return true;
    });
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', TESSERE_TELEMETRY: 'true', PORT: String(port), SHOP_URL: shop.url },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });
    try {
      await fetch(`http://127.0.0.1:${port}/orders/42`);
    } finally {
      await runtime.close();
    }

    type Traces = { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
    const spans = collector.requests
      .filter(({ path }) => path === '/v1/traces')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Traces).resourceSpans.flatMap(({ scopeSpans }) =>
          scopeSpans.flatMap(({ spans: own }) => own),
        ),
      );
    // The line of a block in the script, as an editor shows it: from 1.
    const lineOf = (text: string): number => ORDERS.split('\n').findIndex((line) => line.trim() === text) + 1;
    // Each block's span gives the line it is written on. The workflow and the
    // connector, which the script reaches through references, give their
    // definitions' (OBS-011).
    const written = {
      'HttpListener(api)': lineOf('HttpListener(api)'),
      'Route(get-order)': lineOf('Route(get-order)'),
      Handler: lineOf('Handler'),
      Responder: lineOf('Responder'),
      'Workflow(@lookup)': lineOf('Workflow(lookup)'),
      'ConnectorStep(order)': lineOf('ConnectorStep(order)'),
      'HttpConnector(@shop)': lineOf('HttpConnector(shop)'),
    };
    expect(Object.values(written).every((line) => line > 1)).toBe(true);
    expect(
      Object.fromEntries(spans.map(({ name, attributes }) => [name, attributesOf(attributes)['code.line.number']])),
    ).toEqual(written);
  });

  it("puts every Session value on a request's span and on its log records", async () => {
    const collector = await serve(() => ({ status: 200, type: 'application/json', body: '{}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          collector.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, CORRELATED);

    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', TESSERE_TELEMETRY: 'true', PORT: String(port) },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });

    try {
      const response = await fetch(`http://127.0.0.1:${port}/ping`, { headers: { 'x-correlation-id': 'c-1' } });
      expect(response.status).toBe(200);
      await response.text();
    } finally {
      await runtime.close();
    }

    type Traces = { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
    const spans = collector.requests
      .filter(({ path }) => path === '/v1/traces')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Traces).resourceSpans.flatMap(({ scopeSpans }) =>
          scopeSpans.flatMap(({ spans: own }) => own),
        ),
      );
    const server = spans.find(({ name }) => name === 'HttpListener(api)');
    const onSpan = attributesOf(server?.attributes ?? []);
    expect(onSpan).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/ping',
      'tessere.session.correlationId': 'c-1',
    });
    expect(onSpan['tessere.session.id']).toEqual(expect.any(String));
    // The customer goes on the span too (OBS-017).
    expect(onSpan['tessere.session.customer']).toBe('Ada');

    type Logs = { resourceLogs: { scopeLogs: { logRecords: OtlpLogRecord[] }[] }[] };
    const logs = collector.requests
      .filter(({ path }) => path === '/v1/logs')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Logs).resourceLogs.flatMap(({ scopeLogs }) =>
          scopeLogs.flatMap(({ logRecords }) => logRecords),
        ),
      );
    const completed = logs.find(({ eventName }) => eventName === 'request.completed');
    const onRecord = attributesOf(completed?.attributes ?? []);
    expect(onRecord).toMatchObject({
      'tessere.session.id': onSpan['tessere.session.id'],
      'tessere.session.correlationId': 'c-1',
      'tessere.session.customer': 'Ada',
      message: 'The request was answered',
    });
    expect(Object.values(onRecord)).not.toContain('forged');
    expect(completed).toMatchObject({ traceId: server?.traceId, spanId: server?.spanId });
  });

  it("puts the session's values on every span of a request's run, the step's and the connector's call's among them", async () => {
    const collector = await serve(() => ({ status: 200, type: 'application/json', body: '{}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          collector.server.close(() => {
            resolve();
          }),
        ),
    );
    const shop = await serve(() => ({ status: 200, type: 'application/json', body: '{"item":"tea"}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          shop.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, SESSIONED);

    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', TESSERE_TELEMETRY: 'true', PORT: String(port), SHOP_URL: shop.url },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });

    try {
      for (const requestId of ['r-1', 'r-2']) {
        const response = await fetch(`http://127.0.0.1:${port}/orders/42`, { headers: { 'x-request-id': requestId } });
        expect(await response.json()).toEqual({ item: 'tea' });
      }
    } finally {
      await runtime.close();
    }

    type Traces = { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
    const spans = collector.requests
      .filter(({ path }) => path === '/v1/traces')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Traces).resourceSpans.flatMap(({ scopeSpans }) =>
          scopeSpans.flatMap(({ spans: own }) => own),
        ),
      );
    const servers = spans.filter(({ name }) => name === 'HttpListener(api)');
    expect(servers).toHaveLength(2);
    for (const server of servers) {
      const session = attributesOf(server.attributes);
      const requestId = session['tessere.session.requestId'];
      expect(requestId).toMatch(/^r-[12]$/);
      // Every span of the request's trace, each step and the client span of
      // the connector's call among them, carries the request's session.
      const inTrace = spans.filter(({ traceId }) => traceId === server.traceId);
      expect(inTrace.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'Route(get-order)',
          'Workflow(@lookup)',
          'ConnectorStep(order)',
          'HttpConnector(@shop)',
        ]),
      );
      for (const span of inTrace) {
        expect([span.name, attributesOf(span.attributes)]).toEqual([
          span.name,
          expect.objectContaining({
            'tessere.session.id': session['tessere.session.id'],
            'tessere.session.requestId': requestId,
            'tessere.session.tenant': 'acme',
          }),
        ]);
      }
      const call = inTrace.find(({ name }) => name === 'HttpConnector(@shop)');
      expect(call?.kind).toBe(3);
    }
    // Each request is a session of its own.
    expect(new Set(servers.map((server) => attributesOf(server.attributes)['tessere.session.id'])).size).toBe(2);
  });

  it('puts the values a workflow names in Telemetry on its spans, and captures those of the spans that failed', async () => {
    const collector = await serve(() => ({ status: 200, type: 'application/json', body: '{}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          collector.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, DETAILED);

    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', TESSERE_TELEMETRY: 'true', TESSERE_TELEMETRY_CAPTURE: 'all', PORT: String(port) },
      });
      try {
        expect((await runtime.start(script)).diagnostics.map(String)).toEqual([
          expect.stringContaining('This expression reads params.card'),
          expect.stringContaining('This expression reads params.card'),
        ]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });

    try {
      expect((await fetch(`http://127.0.0.1:${port}/orders/1`)).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/orders/2`)).status).toBe(500);
    } finally {
      await runtime.close();
    }

    type Traces = { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
    const spans = collector.requests
      .filter(({ path }) => path === '/v1/traces')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Traces).resourceSpans.flatMap(({ scopeSpans }) =>
          scopeSpans.flatMap(({ spans: own }) => own),
        ),
      );
    const runs = spans
      .filter(({ name }) => name === 'Workflow(@order)')
      .map(({ attributes }) => attributesOf(attributes));
    const finds = spans
      .filter(({ name }) => name === 'DataStep(find)')
      .map(({ attributes }) => attributesOf(attributes));
    const [found, missing] = runs;
    expect(found).toMatchObject({
      'tessere.telemetry.order': 1,
      'tessere.telemetry.card': '‹sensitive›',
      'tessere.telemetry.found': 'Kettle',
      // A literal, and a template that reads nothing sensitive, as they are.
      'tessere.telemetry.stage': 'checkout',
      'tessere.telemetry.label': 'order 1',
      'tessere.telemetry.paid': '‹sensitive›',
    });
    // Under failed, the run that completed captures nothing.
    expect(found).not.toHaveProperty('tessere.params');
    expect(missing).toMatchObject({
      'tessere.telemetry.order': 2,
      'tessere.telemetry.card': '‹sensitive›',
      'tessere.params': '{"id":2,"card":"‹sensitive›"}',
    });
    expect(missing).not.toHaveProperty('tessere.telemetry.found');
    expect(finds[0]).toMatchObject({ 'tessere.telemetry.name': 'Kettle' });
    // The step that succeeded captures no output, and its value that failed
    // records nothing.
    expect(finds[1]).not.toHaveProperty('tessere.output');
    expect(finds[1]).not.toHaveProperty('tessere.telemetry.name');
    // The assertion that failed captures what its condition read, and the
    // one that held nothing, under failed.
    const known = spans
      .filter(({ name }) => name === 'AssertStep(known)')
      .map(({ attributes }) => attributesOf(attributes));
    expect(known[0]).not.toHaveProperty('tessere.condition.reads');
    expect(known[1]).toMatchObject({ 'tessere.condition.reads': '{"state.find":null}' });
    expect(JSON.stringify(spans)).not.toContain('4111-1111');
  });

  it('puts the values a listener and its route name in Telemetry on their spans, and captures what a refused request received and answered', async () => {
    const collector = await serve(() => ({ status: 200, type: 'application/json', body: '{}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          collector.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, LISTENING);

    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: {
          LOG_LEVEL: 'fatal',
          TESSERE_TELEMETRY: 'true',
          TESSERE_TELEMETRY_CAPTURE: 'requests',
          TESSERE_TELEMETRY_CAPTURE_HEADERS: 'x-client,authorization',
          PORT: String(port),
        },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });

    const headers = { 'x-request-id': 'r-1', 'x-client': 'shop', authorization: 'Bearer s3cret' };
    try {
      expect((await fetch(`http://127.0.0.1:${port}/orders/1`, { headers })).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/orders/9?token=t`, { headers })).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}/nowhere`, { headers })).status).toBe(404);
    } finally {
      await runtime.close();
    }

    type Traces = { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
    const spans = collector.requests
      .filter(({ path }) => path === '/v1/traces')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Traces).resourceSpans.flatMap(({ scopeSpans }) =>
          scopeSpans.flatMap(({ spans: own }) => own),
        ),
      );
    const requests = spans
      .filter(({ name }) => name === 'HttpListener(api)')
      .map(({ attributes }) => attributesOf(attributes));
    const routes = spans
      .filter(({ name }) => name === 'Route(order)')
      .map(({ attributes }) => attributesOf(attributes));
    const [found, missing, unmatched] = requests;
    for (const request of requests) {
      expect(request).toMatchObject({
        'tessere.session.requestId': 'r-1',
        'tessere.telemetry.requestId': 'r-1',
        'tessere.telemetry.client': 'shop',
      });
    }
    expect(routes).toEqual([
      expect.objectContaining({ 'tessere.telemetry.order': 1, 'tessere.telemetry.status': 'open' }),
      expect.objectContaining({ 'tessere.telemetry.order': 9, 'tessere.telemetry.status': 'missing' }),
    ]);
    // Under failed, only the request that its route refused captures what it
    // received and answered; the one that no route takes doesn't.
    expect(found).not.toHaveProperty('http.response.body.content');
    expect(missing).toMatchObject({
      'url.query': 'token=REDACTED',
      'http.response.body.content': '{"message":"No such order"}',
    });
    expect(unmatched).not.toHaveProperty('http.response.body.content');
    expect(JSON.stringify(spans)).not.toContain('s3cret');
  });

  it("makes an agent's tools the spans of the run and the calls they start, with the tool call's attributes on them", async () => {
    const collector = await serve(() => ({ status: 200, type: 'application/json', body: '{}' }));
    closing.push(
      () =>
        new Promise((resolve) =>
          collector.server.close(() => {
            resolve();
          }),
        ),
    );
    // The model asks for the three tools at once, the workflow and one of
    // each connector, and then answers with what they gave.
    const model = await anthropicStandIn([
      () => ({
        content: [
          { type: 'tool_use', id: 'toolu_cost', name: 'shipping-cost', input: { weight: 2, country: 'NL' } },
          { type: 'tool_use', id: 'toolu_days', name: 'delivery-time', input: { country: 'NL' } },
          { type: 'tool_use', id: 'toolu_track', name: 'carrier_track-parcel', input: { parcel: 'P-1' } },
        ],
        stop: 'tool_use',
      }),
      ({ messages }) => {
        const results = (messages.at(-1)?.content ?? []) as { tool_use_id: string; content: unknown }[];
        const answered = results.map(({ tool_use_id: id }) => id).sort();
        return {
          content: [{ type: 'text', text: JSON.stringify({ answer: `Answered with ${answered.join(', ')}` }) }],
          stop: 'end_turn',
        };
      },
    ]);
    closing.push(
      () =>
        new Promise((resolve) => {
          model.server.closeAllConnections();
          model.server.close(() => {
            resolve();
          });
        }),
    );
    const mcp = await mcpStandIn();
    closing.push(
      () =>
        new Promise((resolve) => {
          mcp.server.closeAllConnections();
          mcp.server.close(() => {
            resolve();
          });
        }),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, DESK);

    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const [port, runtime] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: {
          LOG_LEVEL: 'fatal',
          TESSERE_TELEMETRY: 'true',
          PORT: String(port),
          ANTHROPIC_URL: model.url,
          MCP_URL: mcp.url,
        },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return runtime;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });
    let answer: unknown;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'What does a 2 kg parcel to the Netherlands cost, and when does it arrive?' }),
      });
      answer = await response.json();
    } finally {
      await runtime.close();
    }
    // Each tool ran, and its result went back to the model.
    expect(answer).toEqual({ answer: 'Answered with toolu_cost, toolu_days, toolu_track' });
    expect(mcp.calls.map(({ name }) => name).sort()).toEqual(['delivery-time', 'track-parcel']);

    type Traces = { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
    const spans = collector.requests
      .filter(({ path }) => path === '/v1/traces')
      .flatMap(({ body }) =>
        (JSON.parse(body) as Traces).resourceSpans.flatMap(({ scopeSpans }) =>
          scopeSpans.flatMap(({ spans: own }) => own),
        ),
      );
    const byId = new Map(spans.map((span) => [span.spanId, span]));
    const pathOf = (span: OtlpSpan): string => {
      const parent = byId.get(span.parentSpanId ?? '');
      return parent === undefined ? span.name : `${pathOf(parent)} > ${span.name}`;
    };

    // The agent's run holds its model's calls, client spans, and its tools'
    // spans, which are those of what each tool starts: the workflow's run,
    // with its step inside, and each connector's call, a client span, as
    // the script reaches each through a reference. The connectors' listings
    // of their tools, as the run starts, are client spans of theirs too.
    // The agent has no span of its own for a tool.
    const agent = 'HttpListener(api) > Route(ask) > Handler > Agent(@assistant)';
    const tree = spans.map((span): [string, number] => [pathOf(span), span.kind]);
    expect(tree.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
      ['HttpListener(api)', 2],
      ['HttpListener(api) > Route(ask)', 1],
      ['HttpListener(api) > Route(ask) > Handler', 1],
      [agent, 1],
      [`${agent} > AnthropicModel(@claude)`, 3],
      [`${agent} > AnthropicModel(@claude)`, 3],
      [`${agent} > McpConnector(@carrier)`, 3],
      [`${agent} > McpConnector(@carrier)`, 3],
      [`${agent} > McpConnector(@shipping)`, 3],
      [`${agent} > McpConnector(@shipping)`, 3],
      [`${agent} > Workflow(@shipping-cost)`, 1],
      [`${agent} > Workflow(@shipping-cost) > DataStep(cost)`, 1],
      ['HttpListener(api) > Route(ask) > Handler > Responder', 1],
    ]);
    expect(spans.filter(({ name }) => name.startsWith('execute_tool'))).toEqual([]);

    const attributesNamed = (name: string, method?: string): Record<string, unknown>[] =>
      spans
        .filter((span) => span.name === name)
        .map((span) => attributesOf(span.attributes))
        .filter((attributes) => method === undefined || attributes['mcp.method.name'] === method);
    const TOOL_ATTRIBUTES = ['gen_ai.operation.name', 'gen_ai.tool.name', 'gen_ai.tool.call.id', 'tessere.tool.name'];
    const toolAttributesOf = (attributes: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(attributes).filter(([key]) => TOOL_ATTRIBUTES.includes(key)));

    // The run keeps its own operation, and the model's calls are chats.
    expect(attributesNamed('Agent(@assistant)')).toEqual([
      expect.objectContaining({ 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'assistant' }),
    ]);
    for (const call of attributesNamed('AnthropicModel(@claude)')) {
      expect(call).toMatchObject({ 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'claude-test' });
      expect(call['gen_ai.tool.call.id']).toBeUndefined();
    }

    // The workflow's run is the tool's span, with the tool call's
    // attributes, which its step doesn't carry.
    const [run] = attributesNamed('Workflow(@shipping-cost)');
    expect(toolAttributesOf(run ?? {})).toEqual({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'shipping-cost',
      'gen_ai.tool.call.id': 'toolu_cost',
    });
    expect(run).toMatchObject({ 'tessere.workflow.id': 'shipping-cost' });
    const [step] = attributesNamed('DataStep(cost)');
    expect(toolAttributesOf(step ?? {})).toEqual({});

    // A connector's call of a tool is the tool's span: the tool's name is the
    // server's, and with a prefix, the model's is tessere.tool.name. The
    // agent gave the call's id to the connector through the service's
    // executions, at run time.
    const [days] = attributesNamed('McpConnector(@shipping)', 'tools/call');
    expect(toolAttributesOf(days ?? {})).toEqual({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'delivery-time',
      'gen_ai.tool.call.id': 'toolu_days',
    });
    const [track] = attributesNamed('McpConnector(@carrier)', 'tools/call');
    expect(toolAttributesOf(track ?? {})).toEqual({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'track-parcel',
      'gen_ai.tool.call.id': 'toolu_track',
      'tessere.tool.name': 'carrier_track-parcel',
    });
    // A listing is no tool's call.
    const listings = [
      ...attributesNamed('McpConnector(@shipping)', 'tools/list'),
      ...attributesNamed('McpConnector(@carrier)', 'tools/list'),
    ];
    expect(listings.map(toolAttributesOf)).toEqual([{}, {}]);

    // Each call carried its own span's trace on to the server.
    const traceparentOf = (name: string): string => {
      const call = spans.find(
        (span) => span.name === name && attributesOf(span.attributes)['mcp.method.name'] === 'tools/call',
      );
      return `00-${call?.traceId ?? 'none'}-${call?.spanId ?? 'none'}-01`;
    };
    expect(Object.fromEntries(mcp.calls.map(({ name, meta }) => [name, meta?.traceparent]))).toEqual({
      'delivery-time': traceparentOf('McpConnector(@shipping)'),
      'track-parcel': traceparentOf('McpConnector(@carrier)'),
    });
  });

  it("refuses a listener's Telemetry value that reads a query parameter of OBS-012, or whose Mustache section hides what it reads", async () => {
    const telemetry = `    Telemetry
      requestId = {{ session.requestId }}
      client = {{ request.headers["x-client"] }}
`;
    if (!LISTENING.includes(telemetry)) {
      throw new Error("The script's Telemetry changed");
    }
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(
      script,
      LISTENING.replace(
        telemetry,
        `    Telemetry
      token = {{ request.query.Access_Token }}
      auth = (mus){{ {{#config}}{{request.headers.authorization}}{{/config}} }}
      page = {{ request.query.page }}
`,
      ),
    );
    const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', PORT: '8080' } });
    try {
      const { diagnostics } = await runtime.validate(script);
      expect(diagnostics.map(({ code, message }) => ({ code, message }))).toEqual([
        {
          code: 'DSL_NOT_ALLOWED',
          message:
            'This expression reads request.query.Access_Token, which is or holds a query parameter that holds credentials or a signature, such as token: a Telemetry value never reads one, nor all of request.query, so name another parameter, such as page',
        },
        {
          code: 'DSL_NOT_ALLOWED',
          message:
            "What this expression reads can't be told, as inside a template's section, so it may read what holds credentials at request.headers, request.query, and its span would record it as REDACTED: read each value where it can be told, such as outside a section",
        },
      ]);
    } finally {
      await runtime.close();
    }
  });

  it('refuses the old traced, a map and a list, with what to write instead and a fix (DSL-141)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-telemetry-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, OLD);
    const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', PORT: '8080' } });
    try {
      const { diagnostics } = await runtime.validate(script);
      expect(
        diagnostics.map(({ code, message, location, fixes }) => ({
          code,
          message,
          line: location?.line,
          fixes: (fixes ?? []).map(({ title, edits }) => ({ title, texts: edits.map(({ text }) => text) })),
        })),
      ).toEqual([
        {
          code: 'DSL_UNKNOWN_ATTRIBUTE',
          message:
            "HttpListener has no 'traced': its span no longer names the session's values, since every span of its run holds them all, as tessere.session.<name>. Remove it",
          line: 9,
          fixes: [{ title: "Remove 'traced'", texts: [''] }],
        },
        {
          code: 'DSL_UNKNOWN_ATTRIBUTE',
          message:
            "Route has no 'traced': it is now written Telemetry, a block of Tessere's, as Session is, with the same values below it",
          line: 16,
          fixes: [{ title: "Change to 'Telemetry'", texts: ['Telemetry'] }],
        },
        {
          code: 'DSL_UNKNOWN_ATTRIBUTE',
          message:
            "Workflow has no 'traced': it is now written Telemetry, a block of Tessere's, as Session is, with the same values below it",
          line: 31,
          fixes: [{ title: "Change to 'Telemetry'", texts: ['Telemetry'] }],
        },
      ]);
    } finally {
      await runtime.close();
    }
  });
});
