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
// trace's ids. The other service is the test's own too. The script is
// written to a directory of the test's own (NFR-018).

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
// from a header. `traced` puts it on the span of each request, and the
// layout on each log record, under the same name; the customer, which
// neither names, stays in the process (LSN-011, SOTEL-008).
const CORRELATED = `Service
  name = "Orders"

  Config
    port = %env(PORT, "8080")%

  Logger
    level = "info"

    layout
      message = {{ log.message }}
      "tessere.session.correlationId" = {{ session?.correlationId }}

    Sinks
      OpenTelemetrySink

  HttpListener(api)
    Session
      correlationId = {{ request.headers["x-correlation-id"] }}
      customer = "Ada"
    traced = ["correlationId"]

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

  it("puts the Session values a script chooses on a request's span, through traced, and on its log records, through the layout", async () => {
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
    expect(Object.keys(onSpan).filter((name) => name.startsWith('tessere.session.'))).toEqual(
      expect.not.arrayContaining(['tessere.session.customer']),
    );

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
      message: 'The request was answered',
    });
    expect(Object.values(onRecord)).not.toContain('Ada');
    expect(completed).toMatchObject({ traceId: server?.traceId, spanId: server?.spanId });
  });
});
