import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { GrpcClient, loadProtos } from '@tessere/grpc';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The gRPC listener and connector end to end (NFR-019). A script of the
// test's own serves a catalogue over gRPC, with its GrpcListener, whose
// handler of its own refuses some callers before the route's handler runs,
// and an HTTP API whose workflow calls the catalogue through its
// GrpcConnector, as another service would. A request to the API makes one trace, from the HTTP
// request through the connector's call into the listener's workflow, which
// the OpenTelemetry engine exports to a receiver of the test's own that
// speaks OTLP over HTTP (NFR-017). A gRPC client of the test's own calls the
// catalogue too. The script and its .proto file are written to a directory
// of the test's own (NFR-018).

const PROTO = `syntax = "proto3";
package shop.v1;

service Catalog {
  rpc GetProduct(GetProductRequest) returns (Product) {
    option idempotency_level = NO_SIDE_EFFECTS;
  }
  rpc Quote(GetProductRequest) returns (Product);
}

message GetProductRequest {
  string sku = 1;
}

message Product {
  string sku = 1;
  string name = 2;
  int64 price_cents = 3;
}
`;

const HEALTH_PROTO = `syntax = "proto3";
package grpc.health.v1;
message HealthCheckRequest { string service = 1; }
message HealthCheckResponse {
  enum ServingStatus { UNKNOWN = 0; SERVING = 1; NOT_SERVING = 2; SERVICE_UNKNOWN = 3; }
  ServingStatus status = 1;
}
service Health {
  rpc Check(HealthCheckRequest) returns (HealthCheckResponse);
}
`;

const SCRIPT = `Service
  name = "A catalogue on gRPC"

  Config
    port = %env(PORT)%
    grpc_port = %env(GRPC_PORT)%

  GrpcListener(catalog)
    Config
      port = {{ Number(config.grpc_port) }}
      host = "127.0.0.1"
      proto = %file("catalog.proto")%

    Session
      requestId = {{ metadata["x-request-id"] }}

    Handlers
      Handler(caller)
        store
          caller = {{ metadata["x-caller"] ?? "anonymous" }}

        Responders
          Responder(@denied)

    Responders
      Responder(denied)
        condition = {{ metadata["x-caller"] === "blocked" }}
        code = "PERMISSION_DENIED"
        message = "Not for you"

    Routes
      Route(get-product)
        method = "shop.v1.Catalog/GetProduct"

        Handlers
          Handler(@caller)
          Handler
            Workflow(@find-product)
              params
                sku = {{ request.sku }}

            Responders
              Responder(not-found)
                condition = {{ workflow.product === null }}
                code = "NOT_FOUND"
                message = {{ "No product " + request.sku }}
                metadata
                  x-request-id = {{ session.requestId ?? "none" }}
              Responder(found)
                body = {{ workflow.product }}
                metadata
                  x-request-id = {{ session.requestId ?? "none" }}
                  x-caller = {{ vars.caller }}

  GrpcConnector(catalog-client)
    Config
      address = {{ "127.0.0.1:" + config.grpc_port }}
      tls = false
      proto = %file("catalog.proto")%
      service = "shop.v1.Catalog"
      timeout = 5000

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}

    Routes
      Route(product)
        method = "GET"
        path = "/products/{sku}"

        Handlers
          Handler
            Workflow(@show-product)
              params
                sku = {{ request.params.sku }}
                requestId = {{ session.id }}

            Responders
              Responder(not-found)
                condition = {{ !workflow.found }}
                statusCode = 404
                body = {{ workflow }}
              Responder
                body = {{ workflow }}

  Workflow(find-product)
    Params
      sku: string

    Result
      product:
        nullable = true
        sku: string
        name: string
        priceCents: integer

    Steps
      DataStep(found)
        resolver = {{ ({ product: params.sku === "tea" ? { sku: "tea", name: "Earl Grey", priceCents: 650 } : null }) }}

  Workflow(show-product)
    Params
      sku: string
      requestId: string

    Result
      found: boolean
      name?: string
      priceCents?: string
      message?: string
      requestId: string
      resolver = {{
        const requestId = state.product.metadata["x-request-id"]
        return state.product.code === "OK"
          ? { found: true, name: state.product.body.name, priceCents: state.product.body.priceCents, requestId }
          : { found: false, message: state.product.code + ": " + state.product.message, requestId }
      }}

    Steps
      ConnectorStep(product)
        connector = @catalog-client
        options
          method = "GetProduct"
          body
            sku = {{ params.sku }}
          metadata
            x-request-id = {{ params.requestId }}
`;

type KeyValue = { key: string; value: { stringValue?: string; intValue?: number | string } };
type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  attributes: KeyValue[];
};
type Traces = { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };

const INTERNAL = 1;
const SERVER = 2;
const CLIENT = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function attributesOf(attributes: KeyValue[]): Record<string, unknown> {
  return Object.fromEntries(
    attributes.map(({ key, value }) => [
      key,
      value.stringValue ?? (value.intValue === undefined ? undefined : Number(value.intValue)),
    ]),
  );
}

// A receiver of OTLP over HTTP, which keeps the traces it is sent.
async function collector(): Promise<{ server: Server; url: string; traces: Traces[] }> {
  const traces: Traces[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.url === '/v1/traces') {
        traces.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Traces);
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, traces };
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
});

describe('a gRPC listener and connector', () => {
  it('serve a catalogue, which an HTTP API calls, in one trace, and answer its own gRPC clients', async () => {
    const receiver = await collector();
    closing.push(
      () =>
        new Promise((resolve) =>
          receiver.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-grpc-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, SCRIPT);
    await writeFile(join(dir, 'catalog.proto'), PROTO);

    // OpenTelemetry's variables are read from the process's environment, as
    // its exporters read them.
    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = receiver.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const [port, [grpcPort, runtime]] = await onFreePort(async (port) => {
      const grpcPort = await freePort();
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'fatal', TESSERE_TELEMETRY: 'true', PORT: String(port), GRPC_PORT: String(grpcPort) },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return [grpcPort, runtime] as const;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });

    const schema = loadProtos(PROTO, 'The test');
    const getProduct = schema.method('shop.v1.Catalog/GetProduct', 'The test');
    const quote = schema.method('shop.v1.Catalog/Quote', 'The test');
    const check = loadProtos(HEALTH_PROTO, 'The test').method('grpc.health.v1.Health/Check', 'The test');
    const client = new GrpcClient({ address: `127.0.0.1:${String(grpcPort)}`, what: 'The test', tls: { tls: false } });
    try {
      const get = async (sku: string) => {
        const response = await fetch(`http://127.0.0.1:${String(port)}/products/${sku}`);
        return { status: response.status, body: await response.json() };
      };

      // The API's workflow calls GetProduct, whose int64 it reads as a text,
      // and the response's metadata, which the listener's responder sends
      // from the session its mapping gave, from the call's metadata.
      const found = await get('tea');
      expect(found).toEqual({
        status: 200,
        body: { found: true, name: 'Earl Grey', priceCents: '650', requestId: expect.stringMatching(UUID) },
      });

      // NOT_FOUND is the listener's answer, which the step stores, with the
      // status's message and the trailers, for the workflow to decide on
      // (CONN-009): the route answers 404.
      expect(await get('kettle')).toEqual({
        status: 404,
        body: { found: false, message: 'NOT_FOUND: No product kettle', requestId: expect.stringMatching(UUID) },
      });

      // A client of the test's own gets the statuses themselves, and the
      // caller that the listener's handler kept in vars.
      const reply = await client.call(
        getProduct,
        getProduct.requestType.encode({ sku: 'tea' }),
        [['x-caller', 'tester']],
        5_000,
      );
      expect(getProduct.responseType.decode(reply.bytes)).toEqual({ sku: 'tea', name: 'Earl Grey', priceCents: '650' });
      expect(reply.metadata).toEqual({ 'x-request-id': 'none', 'x-caller': 'tester' });
      // That handler answers a blocked caller with the listener's responder,
      // before the route's own handler runs.
      await expect(
        client.call(getProduct, getProduct.requestType.encode({ sku: 'tea' }), [['x-caller', 'blocked']], 5_000),
      ).rejects.toMatchObject({ code: 'GRPC_PERMISSION_DENIED', message: expect.stringContaining('Not for you') });
      await expect(
        client.call(getProduct, getProduct.requestType.encode({ sku: 'kettle' }), [], 5_000),
      ).rejects.toMatchObject({ code: 'GRPC_NOT_FOUND', message: expect.stringContaining('No product kettle') });
      await expect(client.call(quote, quote.requestType.encode({}), [], 5_000)).rejects.toMatchObject({
        code: 'GRPC_UNIMPLEMENTED',
      });
      const health = await client.call(check, check.requestType.encode({ service: 'shop.v1.Catalog' }), [], 5_000);
      expect(check.responseType.decode(health.bytes)).toEqual({ status: 'SERVING' });
    } finally {
      client.close();
      await runtime.close();
    }

    // One trace, from the HTTP request down to the listener's workflow: the
    // connector's call carried it on in its metadata.
    const spans = receiver.traces.flatMap(({ resourceSpans }) =>
      resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans: own }) => own)),
    );
    const request = spans.find(
      ({ name, attributes }) =>
        name === 'HttpListener(api)' && attributesOf(attributes)['url.path'] === '/products/tea',
    );
    expect(request).toMatchObject({ kind: SERVER });
    expect(attributesOf(request?.attributes ?? [])).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/products/{sku}',
    });
    const trace = spans.filter(({ traceId }) => traceId === request?.traceId);
    // Both services' spans mirror their scripts (OBS-011): the API's, from
    // its listener down to the connector's call, whose direct child is the
    // catalogue's listener, with the route, handlers and responders it
    // tried. A span for each block that acted, the responders whose
    // condition was false among them; the route's handler of the listener's
    // own, and its responder, are aliases, named with their @.
    const byId = new Map(trace.map((span) => [span.spanId, span]));
    const pathOf = (span: OtlpSpan): string => {
      const parent = byId.get(span.parentSpanId ?? '');
      return parent === undefined ? span.name : `${pathOf(parent)} > ${span.name}`;
    };
    const handler = 'HttpListener(api) > Route(product) > Handler';
    const step = `${handler} > Workflow(@show-product) > ConnectorStep(product)`;
    const listener = `${step} > GrpcConnector(@catalog-client) > GrpcListener(catalog)`;
    const route = `${listener} > Route(get-product)`;
    const tree = trace.map((span): [string, number] => [pathOf(span), span.kind]);
    expect(tree.sort(([a], [b]) => (a < b ? -1 : 1))).toEqual([
      ['HttpListener(api)', SERVER],
      ['HttpListener(api) > Route(product)', INTERNAL],
      [handler, INTERNAL],
      [`${handler} > Responder`, INTERNAL],
      [`${handler} > Responder(not-found)`, INTERNAL],
      [`${handler} > Workflow(@show-product)`, INTERNAL],
      [step, INTERNAL],
      [`${step} > GrpcConnector(@catalog-client)`, CLIENT],
      [listener, SERVER],
      [route, INTERNAL],
      [`${route} > Handler`, INTERNAL],
      [`${route} > Handler > Responder(found)`, INTERNAL],
      [`${route} > Handler > Responder(not-found)`, INTERNAL],
      [`${route} > Handler > Workflow(@find-product)`, INTERNAL],
      [`${route} > Handler > Workflow(@find-product) > DataStep(found)`, INTERNAL],
      [`${route} > Handler(@caller)`, INTERNAL],
      [`${route} > Handler(@caller) > Responder(@denied)`, INTERNAL],
    ]);
    const call = trace.find(({ name }) => name === 'GrpcConnector(@catalog-client)');
    const served = trace.find(({ name }) => name === 'GrpcListener(catalog)');
    expect(served?.parentSpanId).toBe(call?.spanId);
    expect(attributesOf(call?.attributes ?? [])).toMatchObject({
      'rpc.system': 'grpc',
      'rpc.service': 'shop.v1.Catalog',
      'rpc.method': 'GetProduct',
      'rpc.grpc.status_code': 0,
      'tessere.component.id': 'catalog-client',
    });
    expect(attributesOf(served?.attributes ?? [])).toMatchObject({
      'rpc.system': 'grpc',
      'rpc.service': 'shop.v1.Catalog',
      'rpc.method': 'GetProduct',
      'rpc.grpc.status_code': 0,
      'tessere.route.id': 'get-product',
      'tessere.component.id': 'catalog',
    });
  });
});
