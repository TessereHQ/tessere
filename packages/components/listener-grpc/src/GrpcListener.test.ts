import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IEventEmitter,
  ILogger,
  IResolver,
  IWorkflow,
  ListenerContext,
  LogInput,
  Schema,
  Session,
  SourceLocation,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import type { ClientTlsSettings, MetadataEntries } from '@tessere/grpc';
import { GrpcClient, GrpcServer, loadProtos } from '@tessere/grpc';
import type { GrpcHandlerOptions } from './GrpcHandler';
import { GrpcHandler } from './GrpcHandler';
import type { GrpcListenerConfig } from './GrpcListener';
import { GrpcListener } from './GrpcListener';
import type { GrpcResponderOptions } from './GrpcResponder';
import { GrpcResponder } from './GrpcResponder';
import { GrpcRoute } from './GrpcRoute';
import { AgentCall, WorkflowCall } from './WorkflowCall';

// The listener serves on a free port, and a gRPC client of the test's own
// calls it (NFR-017), so that grpc-js runs on both ends as it does in a
// service. The runtime is a stand-in, which starts executions as it does.

// A test authority, and the server's and a client's certificates it signed,
// for localhost and 127.0.0.1, valid until 2126.
const CA = `-----BEGIN CERTIFICATE-----
MIIBijCCATGgAwIBAgIUOIk0op2ffqKwPhBdgL9IKK5AkkIwCgYIKoZIzj0EAwIw
GjEYMBYGA1UEAwwPVGVzc2VyZSBUZXN0IENBMCAXDTI2MTIwMjAzNTczMFoYDzIx
MjYxMTA4MDM1NzMwWjAaMRgwFgYDVQQDDA9UZXNzZXJlIFRlc3QgQ0EwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAASBuGlN14h+ISHpmKT9hWFol5XVvcQIQcVcmqDE
Nel1+gC57UZbteFn51PbXWVHZ1go9BGV70ehx+Lx3Yz0cZQlo1MwUTAdBgNVHQ4E
FgQUfw7E4NLGJpP+inLe1jM286HGlyswHwYDVR0jBBgwFoAUfw7E4NLGJpP+inLe
1jM286HGlyswDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiB3Y3DY
pvW2VeoDep4Ca6rZPRvpErNk4sPO+jrL/Btl0AIgGghuCFMouiGGODUwzT0JRWOc
3O8LPn5yQlczD33WCg8=
-----END CERTIFICATE-----`;
const SERVER_CERT = `-----BEGIN CERTIFICATE-----
MIIBpDCCAUugAwIBAgIUA2iA74yhlI6zTN9gjyZWcIGi1MswCgYIKoZIzj0EAwIw
GjEYMBYGA1UEAwwPVGVzc2VyZSBUZXN0IENBMCAXDTI2MTIwMjAzNTczMFoYDzIx
MjYxMTA4MDM1NzMwWjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAARGdgajKzyDajTAKjOeKNjfDamt14ENfsU52pQ3sXu3eaLL
hhguqzgZDTcvYAd+Eg8cQOBQWltl6h3S3ay9XXzio3MwcTAaBgNVHREEEzARggls
b2NhbGhvc3SHBH8AAAEwEwYDVR0lBAwwCgYIKwYBBQUHAwEwHQYDVR0OBBYEFDOx
8Pm8Dw8pVaEae+wz5iUp3Hg/MB8GA1UdIwQYMBaAFH8OxODSxiaT/opy3tYzNvOh
xpcrMAoGCCqGSM49BAMCA0cAMEQCIDenINj/waWq7legqV0c9XpnXPS+bEHMBYH8
dJqSorxjAiB6HIgAip5SeqNyk/TBSf2ihOcxKZ9fvm922IVcGdwhew==
-----END CERTIFICATE-----`;
const SERVER_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgBjmbX6rnGrlyaDR8
L7RByhdAHw46C2g4c4ZK4vPEi4ShRANCAARGdgajKzyDajTAKjOeKNjfDamt14EN
fsU52pQ3sXu3eaLLhhguqzgZDTcvYAd+Eg8cQOBQWltl6h3S3ay9XXzi
-----END PRIVATE KEY-----`;
const CLIENT_CERT = `-----BEGIN CERTIFICATE-----
MIIBjTCCATSgAwIBAgIUeNI2gz5AYBMG7JBtZu3bqYe23M0wCgYIKoZIzj0EAwIw
GjEYMBYGA1UEAwwPVGVzc2VyZSBUZXN0IENBMCAXDTI2MTIwMjAzNTczMFoYDzIx
MjYxMTA4MDM1NzMwWjAZMRcwFQYDVQQDDA50ZXNzZXJlLWNsaWVudDBZMBMGByqG
SM49AgEGCCqGSM49AwEHA0IABKdPb3uEHoVXEOa23sez4lAUaZ7T8IxIzbwmHpeC
bNYyC121qp2A/QCDbc61YmfyU9P59axsO7O4m/6i4QsOzlujVzBVMBMGA1UdJQQM
MAoGCCsGAQUFBwMCMB0GA1UdDgQWBBRS2Tm9/Xtds+yJcYwZ6J4btPoeXzAfBgNV
HSMEGDAWgBR/DsTg0sYmk/6Kct7WMzbzocaXKzAKBggqhkjOPQQDAgNHADBEAiAQ
seTEz5a5/LTXl+4wjcQ5k8MJUyhl6OyXk+XuhhzBxQIgaBVxDnit9UUegEdFmM/f
Q3rLp6KbjuH+uxvpsF7/SMg=
-----END CERTIFICATE-----`;
const CLIENT_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgq1JcamhbVM33QUla
u6GbN1py9mpePyTI8MAgz3rOvk6hRANCAASnT297hB6FVxDmtt7Hs+JQFGme0/CM
SM28Jh6XgmzWMgtdtaqdgP0Ag23OtWJn8lPT+fWsbDuzuJv+ouELDs5b
-----END PRIVATE KEY-----`;

const PROTO = `
syntax = "proto3";
package shop.v1;

import "google/protobuf/timestamp.proto";

enum OrderStatus {
  ORDER_STATUS_UNSPECIFIED = 0;
  ORDER_STATUS_PLACED = 1;
}

message Item {
  string sku = 1;
  int32 quantity = 2;
}

message PlaceOrderRequest {
  string customer_id = 1;
  repeated Item items = 2;
}

message Order {
  string order_id = 1;
  OrderStatus status = 2;
  google.protobuf.Timestamp placed_at = 3;
}

message GetOrderRequest {
  string order_id = 1;
}

service Orders {
  rpc PlaceOrder(PlaceOrderRequest) returns (Order);
  rpc GetOrder(GetOrderRequest) returns (Order);
  rpc CancelOrder(GetOrderRequest) returns (Order);
  rpc WatchOrders(GetOrderRequest) returns (stream Order);
}

service Admin {
  rpc Reset(GetOrderRequest) returns (GetOrderRequest);
}
`;

const HEALTH_PROTO = `
syntax = "proto3";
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

const schema = loadProtos(PROTO, 'The test');
const check = loadProtos(HEALTH_PROTO, 'The test').method('grpc.health.v1.Health/Check', 'The test');

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }
  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }
  data(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

type Run = { values: Record<string, unknown> };

// Executions as the runtime starts them: with the call's values, and the
// session the mapping gives. With `brokenStore`, an execution can't keep a
// result: a fault the script did not cause.
function contextOf(resolve: WorkflowResolver, brokenStore = false): ListenerContext & { runs: Run[] } {
  const runs: Run[] = [];
  const execute: ExecutionStarter = async (input, fn) => {
    const id = `s${String(runs.length + 1)}`;
    const base: ExecutionValues = { config: { region: 'eu' }, ...input.values, session: { id } };
    let session: Record<string, unknown> = { id };
    let sessionError: string | undefined;
    try {
      session = { id, ...((await input.session?.resolve(base)) as object | undefined) };
    } catch (error) {
      sessionError = (error as Error).message;
    }
    const run: Run = { values: { ...base, session } };
    runs.push(run);
    return fn({
      session: session as Session,
      ...(sessionError === undefined ? {} : { sessionError }),
      values: () => ({ ...run.values }),
      set: (name, value) => {
        if (brokenStore) {
          throw new Error('The store is gone');
        }
        run.values[name] = value;
      },
    });
  };
  return { config: { region: 'eu' }, execute, workflowResolver: resolve, runs };
}

function resolverOf(answer: (id: string, params: WorkflowRequest) => Promise<unknown>) {
  const calls: [string, WorkflowRequest][] = [];
  const resolve: WorkflowResolver = (id, params) => {
    calls.push([id, params]);
    return answer(id, params);
  };
  return { calls, resolve };
}

// A run-time expression, as the script's compiled ones are.
const expr = (fn: (values: Record<string, unknown>) => unknown): IResolver => ({
  resolve: (context) => Promise.resolve().then(() => fn(context)),
});
const failing = (message: string): IResolver => ({ resolve: () => Promise.reject(new Error(message)) });

type Values = Record<string, Record<string, unknown>>;

const placeOrder = (): WorkflowCall =>
  new WorkflowCall(
    'place-order',
    expr((values) => {
      const { request, metadata, config, session } = values as Values;
      return {
        customerId: request?.customerId,
        items: request?.items,
        requestId: metadata?.['x-request-id'],
        region: config?.region,
        session: session?.id,
      };
    }),
  );

const placed = (options: GrpcResponderOptions = {}): GrpcResponder =>
  new GrpcResponder({
    id: 'placed',
    body: expr((values) => ({
      orderId: (values as Values).workflow?.orderId,
      status: 'ORDER_STATUS_PLACED',
      placedAt: '2026-12-02T10:00:00Z',
    })),
    metadata: expr(() => ({ 'x-served-by': 'orders-1' })),
    ...options,
  });

const outOfStock = (): GrpcResponder =>
  new GrpcResponder({
    id: 'out-of-stock',
    condition: expr((values) => (values as Values).workflow?.outOfStock === true),
    code: 'FAILED_PRECONDITION',
    message: expr(() => 'Some items are out of stock'),
    metadata: expr(() => ({ 'x-retry': 'never' })),
  });

// A responder whose condition never holds, for a handler that only keeps
// values in vars, and lets the next one answer.
const never = (): GrpcResponder => new GrpcResponder({ condition: expr(() => false) });

// A route with one handler, which calls what `call` says, if anything, and
// answers with `responders`.
const routeOf = (
  id: string,
  method: string,
  responders: GrpcResponder[],
  call: Omit<GrpcHandlerOptions, 'responders'> = {},
): GrpcRoute => new GrpcRoute(id, method, [new GrpcHandler({ ...call, responders })]);

const placeRoute = (
  responders: GrpcResponder[] = [outOfStock(), placed()],
  call: WorkflowCall | undefined = placeOrder(),
): GrpcRoute => routeOf('place', 'shop.v1.Orders/PlaceOrder', responders, { workflow: call });

const getRoute = (): GrpcRoute =>
  routeOf('get', 'shop.v1.Orders/GetOrder', [
    new GrpcResponder({
      id: 'missing',
      code: 'NOT_FOUND',
      message: expr((values) => `No order ${String((values as Values).request?.orderId)}`),
    }),
  ]);

let events: Events;
let records: [string, string, Record<string, unknown> | undefined][];
let telemetry: RecordingTelemetry;
let started: GrpcListener[];
let clients: GrpcClient[];

function logger(): ILogger {
  const log = (level: string) => (message: string, event?: unknown) => {
    records.push([level, message, event as Record<string, unknown> | undefined]);
  };
  return {
    trace: log('trace'),
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    fatal: log('fatal'),
  };
}

beforeEach(() => {
  events = new Events();
  records = [];
  telemetry = new RecordingTelemetry();
  started = [];
  clients = [];
});

afterEach(async () => {
  for (const client of clients) {
    client.close();
  }
  for (const listener of started) {
    await listener.stop();
  }
});

function listenerOf(
  config: Partial<GrpcListenerConfig> = {},
  routes: GrpcRoute[] = [placeRoute(), getRoute()],
  options: {
    responders?: GrpcResponder[];
    handlers?: GrpcHandler[];
    session?: IResolver;
    traced?: readonly string[] | Readonly<Record<string, IResolver>>;
    debug?: RecordingDebugger;
    source?: SourceLocation;
  } = {},
): GrpcListener {
  const listener = new GrpcListener(
    'orders',
    { port: 0, host: '127.0.0.1', proto: PROTO, drainTimeout: 1_000, ...config },
    logger(),
    events,
    {
      description: 'The shop',
      session: options.session,
      traced: options.traced,
      telemetry: telemetry.handle('GrpcListener', 'orders'),
      debug: options.debug?.handle('GrpcListener', 'orders'),
      source: options.source,
    },
  );
  listener.setHandlers(options.handlers);
  listener.setResponders(options.responders);
  listener.setRoutes(routes);
  started.push(listener);
  return listener;
}

// Starts the listener, and gives a client of the port it listens on.
async function startOf(
  listener: GrpcListener,
  context: ListenerContext,
  tls: ClientTlsSettings = { tls: false },
): Promise<GrpcClient> {
  await listener.start(context);
  const port = records.filter(([, message]) => message === 'The gRPC listener started').at(-1)?.[2]?.port;
  const client = new GrpcClient({ address: `localhost:${String(port)}`, what: 'The test client', tls });
  clients.push(client);
  return client;
}

// Calls a method, with a request message as a value, and gives the
// response message as a value.
async function call(
  client: GrpcClient,
  name: string,
  body: unknown = {},
  metadata: MetadataEntries = [],
  timeout = 5_000,
): Promise<{ body: unknown; metadata: unknown }> {
  const method = schema.method(name, 'The test');
  const reply = await client.call(method, method.requestType.encode(body), metadata, timeout);
  return { body: method.responseType.decode(reply.bytes), metadata: reply.metadata };
}

const ORDER = { customerId: 'c-1', items: [{ sku: 'tea', quantity: 2 }] };

// Where a block of a test's script is written: the line counted from 0, as
// `$source` gives it.
const at = (line: number): SourceLocation => ({ file: '/app/index.tess', importChain: [], line, column: 6 });

// Each span, in the order they started, with the name of its parent, and how
// it failed, if it did.
function tree(): [string, string | undefined, unknown][] {
  return telemetry.spans.map((span) => [
    span.name,
    telemetry.spans.find(({ spanId }) => spanId === span.parentSpanId)?.name,
    span.failure,
  ]);
}

describe('GrpcListener', () => {
  it('has its id, type, description, config and routes', () => {
    const listener = listenerOf({ reflection: true });
    expect([listener.getId(), listener.getType(), listener.getDescription()]).toEqual([
      'orders',
      'GrpcListener',
      'The shop',
    ]);
    expect(listener.getConfig()).toMatchObject({ port: 0, reflection: true });
    expect(listener.getRoutes().map((route) => route.getId())).toEqual(['place', 'get']);
  });

  it.each([
    [{ port: -1 }, "GrpcListener 'orders': port must be a whole number from 1 to 65535, or 0 for any free port"],
    [{ port: 1.5 }, 'port must be a whole number'],
    [{ drainTimeout: -1 }, "GrpcListener 'orders': drainTimeout must be a whole number, 0 or more"],
    [{ maxMessageSize: 0 }, "GrpcListener 'orders': maxMessageSize must be a whole number, 1 or more"],
    [{ tlsCert: 'x' }, 'tlsCert and tlsKey go together'],
    [{ requireClientCert: true }, 'need tlsCert and tlsKey'],
    [{ proto: 42 }, "GrpcListener 'orders': proto must be the text of a .proto file"],
    [{ proto: 'service {' }, "GrpcListener 'orders': The .proto file can't be read"],
  ])('refuses the config %j', (config, message) => {
    expect(() => listenerOf(config as Partial<GrpcListenerConfig>)).toThrow(message);
  });

  it.each([
    [
      [routeOf('x', 'shop.v1.Orders/Nope', [placed()])],
      "GrpcListener 'orders', route 'x': the .proto files declare no method 'shop.v1.Orders/Nope'. They declare 'shop.v1.Orders/PlaceOrder'",
    ],
    [
      [routeOf('watch', 'shop.v1.Orders/WatchOrders', [placed()])],
      "GrpcListener 'orders', route 'watch': shop.v1.Orders/WatchOrders is a server-streaming method, which the listener can't serve yet",
    ],
    [
      [placeRoute(), routeOf('again', '/shop.v1.Orders/PlaceOrder', [placed()])],
      "GrpcListener 'orders': the routes 'place' and 'again' both serve shop.v1.Orders/PlaceOrder",
    ],
    [[placeRoute(), placeRoute()], "GrpcListener 'orders' has two routes with the id 'place'"],
  ])('refuses routes that serve no unary method, or the same one twice: %#', (routes, message) => {
    expect(() => listenerOf({}, routes)).toThrow(message);
  });

  it.each([
    [
      [new GrpcResponder({})],
      "GrpcListener 'orders': a responder of the listener needs an id, which names the answer it replaces, or by which handlers reuse it",
    ],
    [
      [new GrpcResponder({ id: 'internal' }), new GrpcResponder({ id: 'internal' })],
      "GrpcListener 'orders' has two responders with the id 'internal'",
    ],
    [
      [new GrpcResponder({ id: 'denied' }), new GrpcResponder({ id: 'denied' })],
      "GrpcListener 'orders' has two responders with the id 'denied'",
    ],
  ])('refuses responders of the listener without an id, or two with the same id: %#', (responders, message) => {
    expect(() => listenerOf({}, undefined, { responders })).toThrow(message);
  });

  it('answers a call with the workflow its route calls, and the first responder whose condition holds', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1', outOfStock: false }));
    const context = contextOf(resolve);
    const client = await startOf(listenerOf(), context);

    const reply = await call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [['x-request-id', 'r-1']]);

    expect(reply).toEqual({
      body: { orderId: 'o-1', status: 'ORDER_STATUS_PLACED', placedAt: '2026-12-02T10:00:00Z' },
      metadata: { 'x-served-by': 'orders-1' },
    });
    expect(calls).toEqual([
      [
        'place-order',
        { customerId: 'c-1', items: [{ sku: 'tea', quantity: 2 }], requestId: 'r-1', region: 'eu', session: 's1' },
      ],
    ]);
    expect(context.runs[0]?.values).toMatchObject({
      request: ORDER,
      metadata: { 'x-request-id': 'r-1' },
      workflow: { orderId: 'o-1' },
    });
    expect(events.emitted).toEqual([
      { name: 'request.received', data: { route: 'place', method: 'shop.v1.Orders/PlaceOrder' } },
      {
        name: 'request.completed',
        data: {
          route: 'place',
          method: 'shop.v1.Orders/PlaceOrder',
          workflow: 'place-order',
          responder: 'placed',
          code: 'OK',
          duration: expect.any(Number),
        },
      },
    ]);
  });

  it('answers with the status, message and trailers of a responder that sets a code', async () => {
    const { resolve } = resolverOf(() => Promise.resolve({ outOfStock: true }));
    const listener = listenerOf();
    const client = await startOf(listener, contextOf(resolve));

    await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).rejects.toMatchObject({
      code: 'GRPC_FAILED_PRECONDITION',
      message: 'The test client: shop.v1.Orders/PlaceOrder ended with FAILED_PRECONDITION: Some items are out of stock',
    });
    expect(events.data('request.completed')).toEqual([
      expect.objectContaining({ responder: 'out-of-stock', code: 'FAILED_PRECONDITION' }),
    ]);
    expect(await listener.inject(contextOf(resolve), { method: 'shop.v1.Orders/PlaceOrder', body: ORDER })).toEqual({
      code: 'FAILED_PRECONDITION',
      message: 'Some items are out of stock',
      metadata: { 'x-retry': 'never' },
    });
  });

  it('answers with its responders alone a route that calls nothing', async () => {
    const client = await startOf(listenerOf(), contextOf(resolverOf(() => Promise.reject(new Error('no'))).resolve));
    await expect(call(client, 'shop.v1.Orders/GetOrder', { orderId: 'o-9' })).rejects.toMatchObject({
      code: 'GRPC_NOT_FOUND',
      message: expect.stringContaining('NOT_FOUND: No order o-9'),
    });
    expect(events.names()).toEqual(['request.received', 'request.completed']);
    expect(events.data('request.received')).toEqual([{ route: 'get', method: 'shop.v1.Orders/GetOrder' }]);
  });

  it('calls an agent, whose result is kept as agent', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-2' }));
    const route = routeOf(
      'place',
      'shop.v1.Orders/PlaceOrder',
      [new GrpcResponder({ body: expr((values) => ({ orderId: (values as Values).agent?.orderId })) })],
      {
        agent: new AgentCall(
          'clerk',
          expr((values) => ({ customerId: (values as Values).request?.customerId })),
        ),
      },
    );
    const client = await startOf(listenerOf({}, [route]), contextOf(resolve));
    expect((await call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).body).toMatchObject({ orderId: 'o-2' });
    expect(calls).toEqual([['clerk', { customerId: 'c-1' }]]);
    expect(events.data('request.completed')).toEqual([expect.objectContaining({ agent: 'clerk' })]);
  });

  it('answers UNIMPLEMENTED a method of a service it serves that no route serves, and lets gRPC answer the others', async () => {
    const client = await startOf(listenerOf(), contextOf(resolverOf(() => Promise.resolve({})).resolve));

    await expect(call(client, 'shop.v1.Orders/CancelOrder', { orderId: 'o-1' })).rejects.toMatchObject({
      code: 'GRPC_UNIMPLEMENTED',
      message: expect.stringContaining('UNIMPLEMENTED: Method not implemented'),
    });
    expect(events.emitted).toEqual([
      {
        name: 'request.unmatched',
        data: { method: 'shop.v1.Orders/CancelOrder', code: 'UNIMPLEMENTED', duration: expect.any(Number) },
      },
    ]);

    await expect(call(client, 'shop.v1.Admin/Reset', { orderId: 'o-1' })).rejects.toMatchObject({
      code: 'GRPC_UNIMPLEMENTED',
    });
    expect(events.emitted).toHaveLength(1);
  });

  it('answers INVALID_ARGUMENT a request message it cannot read, and runs nothing', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({}));
    const client = await startOf(listenerOf(), contextOf(resolve));
    const method = schema.method('shop.v1.Orders/PlaceOrder', 'The test');

    await expect(client.call(method, new Uint8Array([0x0a, 0xff]), [], 5_000)).rejects.toMatchObject({
      code: 'GRPC_INVALID_ARGUMENT',
      message: expect.stringContaining('INVALID_ARGUMENT: Invalid argument'),
    });
    expect(calls).toEqual([]);
    expect(events.data('request.rejected')).toEqual([
      {
        route: 'place',
        method: 'shop.v1.Orders/PlaceOrder',
        reason: 'decoding',
        problems: [expect.stringContaining("the bytes aren't a shop.v1.PlaceOrderRequest")],
        code: 'INVALID_ARGUMENT',
        duration: expect.any(Number),
      },
    ]);
  });

  it('answers INTERNAL a call whose parameters cannot be mapped, or that the workflow rejects, mistakes in the script', async () => {
    const mapping = routeOf('place', 'shop.v1.Orders/PlaceOrder', [placed()], {
      workflow: new WorkflowCall('place-order', failing('request.items is not a list')),
    });
    const { resolve } = resolverOf(() =>
      Promise.reject(new WorkflowParamsError('get-order', [{ path: '/orderId', message: 'orderId is required' }])),
    );
    const rejecting = routeOf('get', 'shop.v1.Orders/GetOrder', [placed()], {
      workflow: new WorkflowCall('get-order', undefined),
    });
    const client = await startOf(listenerOf({}, [mapping, rejecting]), contextOf(resolve));

    await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).rejects.toMatchObject({
      code: 'GRPC_INTERNAL',
      message: expect.stringContaining('INTERNAL: Internal error'),
    });
    await expect(call(client, 'shop.v1.Orders/GetOrder', {})).rejects.toMatchObject({ code: 'GRPC_INTERNAL' });
    expect(events.data('request.rejected')).toEqual([]);
    expect(events.data('request.failed')).toEqual([
      expect.objectContaining({
        route: 'place',
        workflow: 'place-order',
        reason: 'mapping',
        error: 'request.items is not a list',
        code: 'INTERNAL',
      }),
      expect.objectContaining({
        route: 'get',
        workflow: 'get-order',
        reason: 'parameters',
        problems: [{ path: '/orderId', message: 'orderId is required' }],
        code: 'INTERNAL',
      }),
    ]);
  });

  it('answers INTERNAL, naming only the status, when the workflow fails, no responder answers, or one fails', async () => {
    const routes = [
      routeOf('place', 'shop.v1.Orders/PlaceOrder', [placed()], { workflow: placeOrder() }),
      routeOf('get', 'shop.v1.Orders/GetOrder', [new GrpcResponder({ id: 'never', condition: expr(() => false) })]),
      routeOf('cancel', 'shop.v1.Orders/CancelOrder', [
        new GrpcResponder({ id: 'broken', message: failing('no message') }),
      ]),
    ];
    const { resolve } = resolverOf(() => Promise.reject(new Error('The database is down')));
    const client = await startOf(listenerOf({}, routes), contextOf(resolve));

    for (const name of ['shop.v1.Orders/PlaceOrder', 'shop.v1.Orders/GetOrder', 'shop.v1.Orders/CancelOrder']) {
      await expect(call(client, name, {})).rejects.toMatchObject({
        code: 'GRPC_INTERNAL',
        message: expect.stringMatching(/INTERNAL: Internal error$/),
      });
    }
    expect(events.data('request.failed')).toEqual([
      expect.objectContaining({ route: 'place', workflow: 'place-order', reason: 'workflow', code: 'INTERNAL' }),
      expect.objectContaining({ route: 'get', reason: 'responder', code: 'INTERNAL' }),
      expect.objectContaining({ route: 'cancel', responder: 'broken', reason: 'responder', error: 'no message' }),
    ]);
    expect(JSON.stringify(events.emitted)).not.toContain('The database is down');
  });

  it("answers INTERNAL a body that doesn't fit the method's response type, saying what doesn't", async () => {
    const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
    const wrong = new GrpcResponder({ id: 'wrong', body: expr(() => ({ orderId: 7, total: 3 })) });
    const client = await startOf(listenerOf({}, [placeRoute([wrong])]), contextOf(resolve));

    await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).rejects.toMatchObject({ code: 'GRPC_INTERNAL' });
    expect(events.data('request.failed')).toEqual([
      expect.objectContaining({
        responder: 'wrong',
        reason: 'response',
        problems: ['body.orderId must be a text, not a number', "body.total isn't a field of shop.v1.Order"],
      }),
    ]);
  });

  it("answers INTERNAL when something the script didn't cause fails, and logs its error", async () => {
    const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
    const client = await startOf(listenerOf(), contextOf(resolve, true));

    await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).rejects.toMatchObject({ code: 'GRPC_INTERNAL' });
    expect(events.data('request.failed')).toEqual([
      expect.objectContaining({ route: 'place', reason: 'internal', code: 'INTERNAL' }),
    ]);
    expect(records.filter(([level]) => level === 'error')).toEqual([
      [
        'error',
        'A gRPC call failed unexpectedly',
        expect.objectContaining({
          listener: 'orders',
          route: 'place',
          error: 'The store is gone',
          stack: expect.any(String),
        }),
      ],
    ]);
  });

  it('answers with the responders of the listener in place of its own answers, where their condition holds', async () => {
    const responders = [
      new GrpcResponder({
        id: 'invalid-argument',
        message: expr((values) => `Check your request ${String((values as Values).session?.id)}`),
        metadata: expr(() => ({ 'x-help': 'docs' })),
      }),
      new GrpcResponder({ id: 'unimplemented', code: 'NOT_FOUND', message: expr(() => 'No such method') }),
      new GrpcResponder({ id: 'internal', condition: expr(() => false), message: expr(() => 'Never') }),
    ];
    const broken = routeOf('get', 'shop.v1.Orders/GetOrder', [new GrpcResponder({ condition: expr(() => false) })]);
    const listener = listenerOf({}, [placeRoute(), broken], { responders });
    const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
    const client = await startOf(listener, context);

    // A request message that can't be read.
    const place = schema.method('shop.v1.Orders/PlaceOrder', 'The test');
    await expect(client.call(place, new Uint8Array([0x0a, 0xff]), [], 5_000)).rejects.toMatchObject({
      code: 'GRPC_INVALID_ARGUMENT',
      message: expect.stringContaining('INVALID_ARGUMENT: Check your request s1'),
    });
    await expect(call(client, 'shop.v1.Orders/CancelOrder', {})).rejects.toMatchObject({
      code: 'GRPC_NOT_FOUND',
      message: expect.stringContaining('NOT_FOUND: No such method'),
    });
    await expect(call(client, 'shop.v1.Orders/GetOrder', {})).rejects.toMatchObject({
      message: expect.stringContaining('INTERNAL: Internal error'),
    });
    expect(events.data('request.rejected')).toEqual([
      expect.objectContaining({ responder: 'invalid-argument', code: 'INVALID_ARGUMENT' }),
    ]);
    expect(events.data('request.unmatched')).toEqual([
      expect.objectContaining({ responder: 'unimplemented', code: 'NOT_FOUND' }),
    ]);
    expect(events.data('request.failed')).toEqual([expect.not.objectContaining({ responder: 'internal' })]);
    expect(await listener.inject(context, { method: 'shop.v1.Orders/CancelOrder' })).toEqual({
      code: 'NOT_FOUND',
      message: 'No such method',
      metadata: {},
    });
  });

  it('gives its own answer, as a failure, when a responder of the listener fails', async () => {
    const responders = [
      new GrpcResponder({ id: 'unimplemented', message: failing('no text') }),
      new GrpcResponder({ id: 'internal', code: 'OK', body: expr(() => ({ nope: 1 })) }),
    ];
    const broken = routeOf('get', 'shop.v1.Orders/GetOrder', [new GrpcResponder({ condition: expr(() => false) })]);
    const listener = listenerOf({}, [broken], { responders });
    const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);

    expect(await listener.inject(context, { method: 'shop.v1.Orders/CancelOrder' })).toEqual({
      code: 'INTERNAL',
      message: 'Internal error',
      metadata: {},
    });
    expect(await listener.inject(context, { method: 'shop.v1.Orders/GetOrder' })).toEqual({
      code: 'INTERNAL',
      message: 'Internal error',
      metadata: {},
    });
    expect(events.data('request.failed')).toEqual([
      expect.objectContaining({ responder: 'unimplemented', reason: 'responder', error: 'no text' }),
      expect.objectContaining({
        responder: 'internal',
        reason: 'response',
        problems: ["body.nope isn't a field of shop.v1.Order"],
      }),
    ]);
  });

  it('says only why a responder of the listener failed, not why the answer it replaced was given', async () => {
    const responders = [
      new GrpcResponder({ id: 'invalid-argument', message: failing('broken replacement') }),
      new GrpcResponder({ id: 'internal', condition: failing('broken replacement') }),
    ];
    const { resolve } = resolverOf(() =>
      Promise.reject(new WorkflowParamsError('get-order', [{ path: '/orderId', message: 'orderId is required' }])),
    );
    const rejecting = routeOf('get', 'shop.v1.Orders/GetOrder', [placed()], {
      workflow: new WorkflowCall('get-order', undefined),
    });
    const client = await startOf(listenerOf({}, [placeRoute(), rejecting], { responders }), contextOf(resolve));

    // A request message that can't be read, then parameters the workflow rejects.
    const place = schema.method('shop.v1.Orders/PlaceOrder', 'The test');
    await expect(client.call(place, new Uint8Array([0x0a, 0xff]), [], 5_000)).rejects.toMatchObject({
      code: 'GRPC_INTERNAL',
      message: expect.stringContaining('INTERNAL: Internal error'),
    });
    await expect(call(client, 'shop.v1.Orders/GetOrder', {})).rejects.toMatchObject({ code: 'GRPC_INTERNAL' });
    expect(events.data('request.failed')).toEqual([
      {
        route: 'place',
        method: 'shop.v1.Orders/PlaceOrder',
        reason: 'responder',
        responder: 'invalid-argument',
        error: 'broken replacement',
        code: 'INTERNAL',
        duration: expect.any(Number),
      },
      {
        route: 'get',
        method: 'shop.v1.Orders/GetOrder',
        workflow: 'get-order',
        reason: 'responder',
        responder: 'internal',
        error: 'broken replacement',
        code: 'INTERNAL',
        duration: expect.any(Number),
      },
    ]);
  });

  it("doesn't keep the error of the answer a responder of the listener replaced when it gives a wrong body", async () => {
    const responders = [new GrpcResponder({ id: 'internal', code: 'OK', body: expr(() => ({ nope: 1 })) })];
    const broken = routeOf('get', 'shop.v1.Orders/GetOrder', [
      new GrpcResponder({ id: 'broken', message: failing('no message') }),
    ]);
    const listener = listenerOf({}, [broken], { responders });
    const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);

    expect(await listener.inject(context, { method: 'shop.v1.Orders/GetOrder' })).toMatchObject({ code: 'INTERNAL' });
    expect(events.data('request.failed')).toEqual([
      expect.objectContaining({
        responder: 'internal',
        reason: 'response',
        problems: ["body.nope isn't a field of shop.v1.Order"],
      }),
    ]);
    expect(events.data('request.failed')[0]).not.toHaveProperty('error');
  });

  describe('handlers', () => {
    // Refuses a caller that the metadata names as blocked, and keeps the
    // caller in vars for the handlers after it: a check that runs before the
    // route's own handler, as a token's would.
    const denied = (): GrpcResponder =>
      new GrpcResponder({
        id: 'denied',
        condition: expr((values) => (values as Values).metadata?.['x-caller'] === 'blocked'),
        code: 'PERMISSION_DENIED',
        message: expr(() => 'Not for you'),
      });
    const caller = (responder = denied()): GrpcHandler =>
      new GrpcHandler({
        id: 'caller',
        store: expr((values) => ({ caller: (values as Values).metadata?.['x-caller'] ?? 'anonymous' })),
        responders: [responder],
      });
    const placeHandler = (): GrpcHandler =>
      new GrpcHandler({
        workflow: new WorkflowCall(
          'place-order',
          expr((values) => ({
            customerId: (values as Values).request?.customerId,
            caller: (values as Values).vars?.caller,
          })),
        ),
        responders: [
          new GrpcResponder({
            id: 'placed',
            body: expr((values) => ({ orderId: (values as Values).workflow?.orderId })),
            metadata: expr((values) => ({ 'x-caller': String((values as Values).vars?.caller) })),
          }),
        ],
      });

    it('runs them in order until one answers, each seeing what those before it kept in vars', async () => {
      const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-5' }));
      const route = new GrpcRoute('place', 'shop.v1.Orders/PlaceOrder', [caller(), placeHandler()]);
      const context = contextOf(resolve);
      const client = await startOf(listenerOf({}, [route]), context);

      expect(await call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [['x-caller', 'c-9']])).toEqual({
        body: expect.objectContaining({ orderId: 'o-5' }),
        metadata: { 'x-caller': 'c-9' },
      });
      expect(await call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).toMatchObject({
        metadata: { 'x-caller': 'anonymous' },
      });
      expect(calls).toEqual([
        ['place-order', { customerId: 'c-1', caller: 'c-9' }],
        ['place-order', { customerId: 'c-1', caller: 'anonymous' }],
      ]);
      expect(context.runs[0]?.values.vars).toEqual({ caller: 'c-9' });
      expect(events.data('request.completed')).toEqual([
        {
          route: 'place',
          method: 'shop.v1.Orders/PlaceOrder',
          workflow: 'place-order',
          responder: 'placed',
          code: 'OK',
          duration: expect.any(Number),
        },
        expect.objectContaining({ responder: 'placed' }),
      ]);
    });

    it("answers with a handler's responder, and runs nothing after it", async () => {
      const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-5' }));
      const route = new GrpcRoute('place', 'shop.v1.Orders/PlaceOrder', [caller(), placeHandler()]);
      const client = await startOf(listenerOf({}, [route]), contextOf(resolve));

      await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [['x-caller', 'blocked']])).rejects.toMatchObject({
        code: 'GRPC_PERMISSION_DENIED',
        message: expect.stringContaining('PERMISSION_DENIED: Not for you'),
      });
      expect(calls).toEqual([]);
      expect(events.emitted).toEqual([
        { name: 'request.received', data: { route: 'place', method: 'shop.v1.Orders/PlaceOrder' } },
        {
          name: 'request.completed',
          data: {
            route: 'place',
            method: 'shop.v1.Orders/PlaceOrder',
            handler: 'caller',
            responder: 'denied',
            code: 'PERMISSION_DENIED',
            duration: expect.any(Number),
          },
        },
      ]);
      expect(telemetry.named('GrpcListener(orders)')).toEqual([
        expect.objectContaining({
          attributes: expect.objectContaining({ 'tessere.handler.id': 'caller', 'rpc.grpc.status_code': 7 }),
        }),
      ]);
    });

    it('reuses a responder of the listener that replaces nothing, and a handler, in several routes', async () => {
      const responder = denied();
      const shared = caller(responder);
      const routes = [
        new GrpcRoute('place', 'shop.v1.Orders/PlaceOrder', [shared, placeHandler()]),
        new GrpcRoute('get', 'shop.v1.Orders/GetOrder', [
          shared,
          new GrpcHandler({ responders: [new GrpcResponder({ body: expr(() => ({ orderId: 'o-1' })) })] }),
        ]),
      ];
      const listener = listenerOf({}, routes, { responders: [responder] });
      const context = contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-5' })).resolve);
      const blocked = { 'x-caller': 'blocked' };

      for (const method of ['shop.v1.Orders/PlaceOrder', 'shop.v1.Orders/GetOrder']) {
        expect(await listener.inject(context, { method, metadata: blocked })).toEqual({
          code: 'PERMISSION_DENIED',
          message: 'Not for you',
          metadata: {},
        });
      }
      // It replaces none of the listener's own answers.
      expect(await listener.inject(context, { method: 'shop.v1.Orders/CancelOrder', metadata: blocked })).toEqual({
        code: 'UNIMPLEMENTED',
        message: 'Method not implemented',
        metadata: {},
      });
    });

    it('keeps the values a store gives over those kept before, leaving out those that are undefined', async () => {
      const keep = (id: string, values: Record<string, unknown>): GrpcHandler =>
        new GrpcHandler({ id, store: expr(() => values), responders: [never()] });
      const route = new GrpcRoute('get', 'shop.v1.Orders/GetOrder', [
        keep('first', { tier: 'gold', region: 'eu', note: 'kept' }),
        keep('second', { tier: 'silver', region: undefined, none: null }),
        new GrpcHandler({
          responders: [
            new GrpcResponder({
              body: expr((values) => ({ orderId: JSON.stringify((values as Values).vars) })),
            }),
          ],
        }),
      ]);
      const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
      const reply = await listenerOf({}, [route]).inject(context, { method: 'shop.v1.Orders/GetOrder' });
      expect(JSON.parse((reply.body as { orderId: string }).orderId)).toEqual({
        tier: 'silver',
        region: 'eu',
        note: 'kept',
        none: null,
      });
    });

    it("answers INTERNAL when a handler's store fails or gives no object, without trying its responders", async () => {
      const always = new GrpcResponder({ id: 'never-tried', body: expr(() => ({})) });
      const routes = [
        new GrpcRoute('get', 'shop.v1.Orders/GetOrder', [
          new GrpcHandler({ id: 'keep', store: failing('no customer'), responders: [always] }),
        ]),
        new GrpcRoute('cancel', 'shop.v1.Orders/CancelOrder', [
          new GrpcHandler({ store: expr(() => 'tea'), responders: [always] }),
        ]),
      ];
      const listener = listenerOf({}, routes);
      const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);

      for (const method of ['shop.v1.Orders/GetOrder', 'shop.v1.Orders/CancelOrder']) {
        expect(await listener.inject(context, { method })).toEqual({
          code: 'INTERNAL',
          message: 'Internal error',
          metadata: {},
        });
      }
      expect(events.data('request.failed')).toEqual([
        expect.objectContaining({ route: 'get', handler: 'keep', reason: 'store', error: 'no customer' }),
        expect.objectContaining({
          route: 'cancel',
          reason: 'store',
          error: 'The store of a handler must give an object',
        }),
      ]);
      expect(events.data('request.completed')).toEqual([]);
    });

    it('answers INTERNAL a call that no handler answers, naming no handler', async () => {
      const route = new GrpcRoute('get', 'shop.v1.Orders/GetOrder', [
        caller(),
        new GrpcHandler({ id: 'silent', responders: [new GrpcResponder({ condition: expr(() => false) })] }),
      ]);
      const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
      expect(await listenerOf({}, [route]).inject(context, { method: 'shop.v1.Orders/GetOrder' })).toMatchObject({
        code: 'INTERNAL',
      });
      expect(events.data('request.failed')).toEqual([
        {
          route: 'get',
          method: 'shop.v1.Orders/GetOrder',
          reason: 'responder',
          code: 'INTERNAL',
          duration: expect.any(Number),
        },
      ]);
    });

    it('runs the next handler when none of the responders of a handler that calls answers, without its result', async () => {
      let seen: unknown;
      const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-5' }));
      const route = new GrpcRoute('place', 'shop.v1.Orders/PlaceOrder', [
        new GrpcHandler({
          id: 'check',
          workflow: placeOrder(),
          store: expr((values) => ({ checked: (values as Values).workflow?.orderId })),
          responders: [outOfStock()],
        }),
        new GrpcHandler({
          responders: [
            new GrpcResponder({
              condition: expr((values) => {
                seen = { workflow: values.workflow, agent: values.agent, vars: values.vars };
                return false;
              }),
            }),
          ],
        }),
        placeHandler(),
      ]);
      const reply = await listenerOf({}, [route]).inject(contextOf(resolve), {
        method: 'shop.v1.Orders/PlaceOrder',
        body: ORDER,
      });
      expect(reply).toMatchObject({ code: 'OK', body: { orderId: 'o-5' } });
      expect(calls.map(([id]) => id)).toEqual(['place-order', 'place-order']);
      expect(seen).toEqual({ workflow: undefined, agent: undefined, vars: { checked: 'o-5' } });
      expect(events.data('request.failed')).toEqual([]);
    });

    it('answers INTERNAL when none of the responders of the last handler answers, though it calls', async () => {
      const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-5' }));
      const route = new GrpcRoute('place', 'shop.v1.Orders/PlaceOrder', [
        new GrpcHandler({ id: 'check', workflow: placeOrder(), responders: [outOfStock()] }),
      ]);
      const reply = await listenerOf({}, [route]).inject(contextOf(resolve), {
        method: 'shop.v1.Orders/PlaceOrder',
        body: ORDER,
      });
      expect(reply).toMatchObject({ code: 'INTERNAL' });
      expect(calls.map(([id]) => id)).toEqual(['place-order']);
      expect(events.data('request.failed')).toEqual([
        {
          route: 'place',
          method: 'shop.v1.Orders/PlaceOrder',
          reason: 'responder',
          code: 'INTERNAL',
          duration: expect.any(Number),
        },
      ]);
    });
  });

  it('maps a session from the call, and reports a mapping that fails', async () => {
    const session = expr((values) => {
      const metadata = (values as Values).metadata ?? {};
      if (metadata['x-request-id'] === undefined) {
        throw new Error('no request id');
      }
      return { requestId: metadata['x-request-id'], customer: (values as Values).request?.customerId };
    });
    const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
    const route = placeRoute(
      undefined,
      new WorkflowCall(
        'place-order',
        expr((values) => ({ session: values.session })),
      ),
    );
    const client = await startOf(listenerOf({}, [route], { session }), contextOf(resolve));

    await call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [['x-request-id', 'r-7']]);
    await call(client, 'shop.v1.Orders/PlaceOrder', ORDER);

    expect(calls.map(([, params]) => params)).toEqual([
      { session: { id: 's1', requestId: 'r-7', customer: 'c-1' } },
      { session: { id: 's2' } },
    ]);
    expect(events.names()).toEqual([
      'request.received',
      'request.completed',
      'session.unmapped',
      'request.received',
      'request.completed',
    ]);
    expect(events.data('session.unmapped')).toEqual([
      { route: 'place', method: 'shop.v1.Orders/PlaceOrder', error: 'no request id' },
    ]);
  });

  it("records a server span for each call, named for the listener, which continues the caller's trace, and its duration", async () => {
    const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
    const client = await startOf(listenerOf({}, undefined, { source: at(2) }), contextOf(resolve));
    const traceId = '0af7651916cd43dd8448eb211c80319c';

    await call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [['traceparent', `00-${traceId}-b7ad6b7169203331-01`]]);
    await expect(call(client, 'shop.v1.Orders/GetOrder', {})).rejects.toMatchObject({ code: 'GRPC_NOT_FOUND' });
    await expect(call(client, 'shop.v1.Orders/CancelOrder', {})).rejects.toMatchObject({
      code: 'GRPC_UNIMPLEMENTED',
    });

    expect(telemetry.named('GrpcListener(orders)')).toEqual([
      expect.objectContaining({
        name: 'GrpcListener(orders)',
        kind: 'server',
        traceId,
        parentSpanId: 'b7ad6b7169203331',
        remoteParent: true,
        attributes: expect.objectContaining({
          'tessere.component.type': 'GrpcListener',
          'tessere.component.id': 'orders',
          'tessere.block.type': 'GrpcListener',
          'tessere.block.id': 'orders',
          'code.file.path': '/app/index.tess',
          'code.line.number': 3,
          'rpc.system': 'grpc',
          'rpc.service': 'shop.v1.Orders',
          'rpc.method': 'PlaceOrder',
          'rpc.grpc.status_code': 0,
          'server.port': expect.any(Number),
          'tessere.session.id': 's1',
          'tessere.route.id': 'place',
        }),
        failure: undefined,
      }),
      // NOT_FOUND is the client's to handle: the server didn't fail.
      expect.objectContaining({
        attributes: expect.objectContaining({ 'rpc.grpc.status_code': 5 }),
        failure: undefined,
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({ 'rpc.grpc.status_code': 12 }),
        failure: { type: 'UNIMPLEMENTED' },
      }),
    ]);
    expect(telemetry.spans.every((span) => span.endTime !== undefined)).toBe(true);
    expect(telemetry.measurements.map((measurement) => [measurement.instrument, measurement.attributes])).toEqual([
      ['rpc.server.call.duration', expect.objectContaining({ 'rpc.method': 'PlaceOrder', 'rpc.grpc.status_code': 0 })],
      ['rpc.server.call.duration', expect.not.objectContaining({ 'error.type': expect.anything() })],
      ['rpc.server.call.duration', expect.objectContaining({ 'error.type': 'UNIMPLEMENTED' })],
    ]);
  });

  it('puts the session values traced names on the span, and only those (LSN-011)', async () => {
    const session = expr((values) => ({
      correlationId: (values as Values).metadata?.['x-correlation-id'],
      customer: 'Ada',
    }));
    const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
    const client = await startOf(listenerOf({}, undefined, { session, traced: ['correlationId'] }), contextOf(resolve));

    await call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [['x-correlation-id', 'c-1']]);

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1', 'tessere.session.correlationId': 'c-1' });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
    expect(telemetry.measurements.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain(
      'tessere.session.correlationId',
    );
  });

  it('records no telemetry while it is off', async () => {
    // Its handles still record what they are asked for, so any span or measurement shows.
    telemetry = new RecordingTelemetry(false);
    const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
    const handler = new GrpcHandler({ id: 'lookup', workflow: placeOrder(), responders: [outOfStock(), placed()] });
    const unimplemented = new GrpcResponder({ id: 'unimplemented', condition: expr(() => true) });
    const listener = listenerOf({}, [new GrpcRoute('place', 'shop.v1.Orders/PlaceOrder', [handler])], {
      handlers: [handler],
      responders: [unimplemented],
      source: at(2),
    });
    const client = await startOf(listener, contextOf(resolve));
    const traceId = '0af7651916cd43dd8448eb211c80319c';

    const reply = await call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [
      ['traceparent', `00-${traceId}-b7ad6b7169203331-01`],
    ]);
    await expect(call(client, 'shop.v1.Orders/CancelOrder', {})).rejects.toMatchObject({
      code: 'GRPC_UNIMPLEMENTED',
    });

    expect(reply.body).toMatchObject({ orderId: 'o-1', status: 'ORDER_STATUS_PLACED' });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('sends nothing to a client that went away, and says so', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { resolve } = resolverOf(
      () =>
        new Promise((resolve_) => {
          finish = resolve_;
        }),
    );
    const client = await startOf(listenerOf(), contextOf(resolve));

    await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [], 100)).rejects.toMatchObject({
      code: 'GRPC_DEADLINE_EXCEEDED',
    });
    // The server sees the deadline pass a moment after the client does.
    await new Promise((resolve_) => setTimeout(resolve_, 200));
    finish({ orderId: 'late' });
    await new Promise((resolve_) => setTimeout(resolve_, 50));
    expect(events.names()).toEqual(['request.received', 'request.cancelled']);
    expect(events.data('request.cancelled')).toEqual([
      { route: 'place', method: 'shop.v1.Orders/PlaceOrder', workflow: 'place-order', duration: expect.any(Number) },
    ]);
  });

  it("serves gRPC's health service while it is started, unless told not to", async () => {
    const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
    const client = await startOf(listenerOf(), context);
    for (const service of ['', 'shop.v1.Orders']) {
      const reply = await client.call(check, check.requestType.encode({ service }), [], 5_000);
      expect(check.responseType.decode(reply.bytes)).toEqual({ status: 'SERVING' });
    }
    await expect(
      client.call(check, check.requestType.encode({ service: 'shop.v1.Admin' }), [], 5_000),
    ).rejects.toMatchObject({ code: 'GRPC_NOT_FOUND' });
    expect(events.emitted).toEqual([]);

    const without = await startOf(listenerOf({ health: false }), context);
    await expect(without.call(check, check.requestType.encode({ service: '' }), [], 5_000)).rejects.toMatchObject({
      code: 'GRPC_UNIMPLEMENTED',
    });
  });

  it('serves reflection of the services it serves, only when told to', async () => {
    const serveReflection = jest.spyOn(GrpcServer.prototype, 'serveReflection');
    try {
      const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
      await startOf(listenerOf(), context);
      expect(serveReflection).not.toHaveBeenCalled();
      await startOf(listenerOf({ reflection: true }), context);
      expect(serveReflection).toHaveBeenCalledWith(expect.anything(), ['shop.v1.Orders']);
    } finally {
      serveReflection.mockRestore();
    }
  });

  it('serves TLS, and takes only the clients whose certificate its authority signed, with requireClientCert', async () => {
    const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-tls' }));
    const listener = listenerOf({ tlsCert: SERVER_CERT, tlsKey: SERVER_KEY, tlsCa: CA, requireClientCert: true });
    const client = await startOf(listener, contextOf(resolve), { tlsCa: CA, tlsCert: CLIENT_CERT, tlsKey: CLIENT_KEY });
    expect((await call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).body).toMatchObject({ orderId: 'o-tls' });
    expect(records.find(([, message]) => message === 'The gRPC listener started')?.[2]).toMatchObject({ tls: true });

    const port = records.find(([, message]) => message === 'The gRPC listener started')?.[2]?.port;
    const stranger = new GrpcClient({ address: `localhost:${String(port)}`, what: 'A stranger', tls: { tlsCa: CA } });
    clients.push(stranger);
    await expect(call(stranger, 'shop.v1.Orders/PlaceOrder', ORDER)).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });
  });

  it('logs when it starts and stops, and refuses to start twice', async () => {
    const listener = listenerOf();
    const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
    await startOf(listener, context);
    await expect(listener.start(context)).rejects.toThrow("GrpcListener 'orders' is already started");
    await listener.stop();
    await listener.stop();
    expect(records.map(([level, message, data]) => [level, message, data])).toEqual([
      [
        'info',
        'The gRPC listener started',
        { listener: 'orders', host: '127.0.0.1', port: expect.any(Number), services: ['shop.v1.Orders'] },
      ],
      ['info', 'The gRPC listener stopped', { listener: 'orders' }],
    ]);
  });

  it('fails to start, naming the address, on a port it cannot listen on, and leaves nothing running', async () => {
    const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
    await startOf(listenerOf(), context);
    const port = records[0]?.[2]?.port as number;
    const second = listenerOf({ port });
    await expect(second.start(context)).rejects.toThrow(
      `GrpcListener 'orders' can't listen on 127.0.0.1:${String(port)}`,
    );
    await second.stop();
    expect(records.filter(([, message]) => message === 'The gRPC listener stopped')).toEqual([]);
  });

  it('lets the calls in progress finish when it stops, and cancels them after the drain timeout', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { resolve } = resolverOf(
      () =>
        new Promise((resolve_) => {
          finish = resolve_;
        }),
    );
    const listener = listenerOf({ drainTimeout: 5_000 });
    const client = await startOf(listener, contextOf(resolve));
    const pending = call(client, 'shop.v1.Orders/PlaceOrder', ORDER);
    await new Promise((resolve_) => setTimeout(resolve_, 50));
    const stopping = listener.stop();
    finish({ orderId: 'o-drained' });
    expect((await pending).body).toMatchObject({ orderId: 'o-drained' });
    await stopping;
    expect(records.filter(([level]) => level === 'warn')).toEqual([]);

    const slow = listenerOf({ drainTimeout: 50 });
    const slowClient = await startOf(slow, contextOf(resolverOf(() => new Promise(() => undefined)).resolve));
    // The stop ends once the connections are closed, which the call learns first.
    const abandoned = call(slowClient, 'shop.v1.Orders/PlaceOrder', ORDER).catch((error: unknown) => error);
    await new Promise((resolve_) => setTimeout(resolve_, 50));
    await slow.stop();
    expect(await abandoned).toMatchObject({ status: expect.stringMatching(/CANCELLED|UNAVAILABLE/) });
    expect(records.filter(([level]) => level === 'warn')).toEqual([
      [
        'warn',
        'Calls still in progress were cancelled after the drain timeout',
        { listener: 'orders', drainTimeout: 50 },
      ],
    ]);
  });

  describe('inject', () => {
    it('handles a call as one it receives, without listening, and gives its answer', async () => {
      const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-3' }));
      const listener = listenerOf();
      const reply = await listener.inject(contextOf(resolve), {
        method: 'shop.v1.Orders/PlaceOrder',
        body: ORDER,
        metadata: { 'x-request-id': 'r-1', 'x-tags': ['a', 'b'] },
      });
      expect(reply).toEqual({
        code: 'OK',
        body: { orderId: 'o-3', status: 'ORDER_STATUS_PLACED', placedAt: '2026-12-02T10:00:00Z' },
        metadata: { 'x-served-by': 'orders-1' },
      });
      expect(events.names()).toEqual(['request.received', 'request.completed']);
      expect(await listener.inject(contextOf(resolve), { method: 'shop.v1.Orders/CancelOrder' })).toEqual({
        code: 'UNIMPLEMENTED',
        message: 'Method not implemented',
        metadata: {},
      });
      expect(await listener.inject(contextOf(resolve), { method: 'shop.v1.Orders/WatchOrders' })).toMatchObject({
        code: 'UNIMPLEMENTED',
      });
    });

    // Node's HTTP/2 joins a text name's values, and grpc-js splits a binary
    // name's, so an injected call joins and splits them as a call would.
    it('gives a name sent twice as a call would, both ways', async () => {
      const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-3' }));
      const echo = placed({
        metadata: expr((values) => {
          const metadata = (values as Values).metadata ?? {};
          return { 'x-seen': metadata['x-tag'], 'seen-bin': metadata['trace-bin'], 'x-out': ['c', 'd'] };
        }),
      });
      const answered = {
        'x-seen': 'a, b',
        'seen-bin': ['AQ==', 'Ag=='],
        'x-out': 'c, d',
      };
      const listener = listenerOf({}, [placeRoute([echo])]);
      const client = await startOf(listener, contextOf(resolve));

      const reply = await call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [
        ['x-tag', 'a'],
        ['x-tag', 'b'],
        ['trace-bin', Buffer.from([1])],
        ['trace-bin', Buffer.from([2])],
      ]);
      expect(reply.metadata).toEqual(answered);
      const injected = await listener.inject(contextOf(resolve), {
        method: 'shop.v1.Orders/PlaceOrder',
        body: ORDER,
        metadata: { 'x-tag': ['a', 'b'], 'trace-bin': ['AQ==', 'Ag=='] },
      });
      expect(injected.metadata).toEqual(answered);
    });

    it.each([
      [undefined, 'takes a call with its method'],
      [{ body: {} }, 'takes a call with its method'],
      [{ method: 'shop.v1.Orders/Nope' }, "the .proto files declare no method 'shop.v1.Orders/Nope'"],
      [{ method: 'shop.v1.Admin/Reset' }, "GrpcListener 'orders' doesn't serve shop.v1.Admin"],
      [
        { method: 'shop.v1.Orders/PlaceOrder', body: { items: 'tea' } },
        "GrpcListener 'orders' can't send the call: body.items must be a list, not a text",
      ],
      [
        { method: 'shop.v1.Orders/PlaceOrder', metadata: { 'grpc-status': '0' } },
        "can't send the call: metadata.grpc-status: grpc-status is gRPC's own",
      ],
    ])('refuses %j', async (event, message) => {
      const listener = listenerOf();
      await expect(listener.inject(contextOf(resolverOf(() => Promise.resolve({})).resolve), event)).rejects.toThrow(
        message,
      );
    });
  });
});

describe('spans that mirror the script (OBS-011)', () => {
  const component = { 'tessere.component.type': 'GrpcListener', 'tessere.component.id': 'orders' };
  const PLACE = { method: 'shop.v1.Orders/PlaceOrder', body: ORDER };

  it('has a span for the route, each handler and each responder tried, with the result of its condition, and none for those not tried', async () => {
    const inside: (string | undefined)[] = [];
    const { resolve } = resolverOf(() => {
      inside.push(telemetry.current()?.spanId);
      return Promise.resolve({ orderId: 'o-1' });
    });
    const route = new GrpcRoute(
      'place',
      'shop.v1.Orders/PlaceOrder',
      [
        new GrpcHandler({
          id: 'check',
          responders: [new GrpcResponder({ id: 'denied', condition: expr(() => false), code: 'PERMISSION_DENIED' })],
          source: at(6),
        }),
        new GrpcHandler({
          workflow: placeOrder(),
          responders: [outOfStock(), placed({ source: at(12) }), new GrpcResponder({ id: 'fallback' })],
        }),
        new GrpcHandler({ id: 'never', responders: [placed()] }),
      ],
      { source: at(4) },
    );
    const reply = await listenerOf({}, [route], { source: at(2) }).inject(contextOf(resolve), PLACE);
    expect(reply.code).toBe('OK');

    expect(tree()).toEqual([
      ['GrpcListener(orders)', undefined, undefined],
      ['Route(place)', 'GrpcListener(orders)', undefined],
      ['Handler(check)', 'Route(place)', undefined],
      ['Responder(denied)', 'Handler(check)', undefined],
      ['Handler', 'Route(place)', undefined],
      ['Responder(out-of-stock)', 'Handler', undefined],
      ['Responder(placed)', 'Handler', undefined],
    ]);
    expect(telemetry.spans.map(({ attributes }) => attributes['tessere.condition'])).toEqual([
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      false,
      undefined,
    ]);
    const [call, taken, check] = telemetry.spans;
    const main = telemetry.named('Handler')[0];
    expect(call?.attributes).toMatchObject({
      'tessere.block.type': 'GrpcListener',
      'tessere.block.id': 'orders',
      'code.line.number': 3,
      'rpc.service': 'shop.v1.Orders',
      'rpc.method': 'PlaceOrder',
      'tessere.route.id': 'place',
    });
    expect(taken).toEqual(
      expect.objectContaining({
        kind: 'internal',
        parentSpanId: call?.spanId,
        attributes: {
          ...component,
          'tessere.block.type': 'Route',
          'tessere.block.id': 'place',
          'code.file.path': '/app/index.tess',
          'code.line.number': 5,
        },
      }),
    );
    expect(check).toEqual(
      expect.objectContaining({
        kind: 'internal',
        attributes: {
          ...component,
          'tessere.block.type': 'Handler',
          'tessere.block.id': 'check',
          'code.file.path': '/app/index.tess',
          'code.line.number': 7,
        },
      }),
    );
    // A block without an id or a source gives only its type.
    expect(main?.attributes).toEqual({ ...component, 'tessere.block.type': 'Handler' });
    // Without a condition, it has no tessere.condition.
    expect(telemetry.named('Responder(placed)')[0]).toEqual(
      expect.objectContaining({
        kind: 'internal',
        parentSpanId: main?.spanId,
        attributes: {
          ...component,
          'tessere.block.type': 'Responder',
          'tessere.block.id': 'placed',
          'code.file.path': '/app/index.tess',
          'code.line.number': 13,
        },
      }),
    );
    // The workflow runs in its handler's span, so that its own is a child of it.
    expect(inside).toEqual([main?.spanId]);
    // Every span has ended: one whose condition is false at once.
    expect(telemetry.spans.filter(({ endTime }) => endTime === undefined)).toEqual([]);
    expect(call?.endTime).toBeGreaterThanOrEqual(taken?.endTime ?? Infinity);
  });

  it("names the listener's own handlers and responders that a route reaches through an alias with their @, where they are defined", async () => {
    const denied = new GrpcResponder({
      id: 'denied',
      condition: expr((values) => (values as Values).metadata?.['x-caller'] === 'blocked'),
      code: 'PERMISSION_DENIED',
      source: at(30),
    });
    const found = new GrpcResponder({ id: 'found', body: expr(() => ({ orderId: 'o-1' })), source: at(24) });
    const lookup = new GrpcHandler({ id: 'lookup', responders: [denied, found], source: at(20) });
    const routes = [
      new GrpcRoute('get', 'shop.v1.Orders/GetOrder', [lookup]),
      new GrpcRoute('cancel', 'shop.v1.Orders/CancelOrder', [lookup]),
    ];
    const listener = listenerOf({}, routes, { handlers: [lookup], responders: [denied] });
    const context = contextOf(resolverOf(() => Promise.resolve({})).resolve);
    expect(await listener.inject(context, { method: 'shop.v1.Orders/GetOrder' })).toMatchObject({ code: 'OK' });
    expect(
      await listener.inject(context, { method: 'shop.v1.Orders/CancelOrder', metadata: { 'x-caller': 'blocked' } }),
    ).toMatchObject({ code: 'PERMISSION_DENIED' });

    // One name and one line for each alias, in each route that reaches it. A
    // responder of the listener's handler that isn't the listener's own is
    // named as its handler writes it.
    expect(tree()).toEqual([
      ['GrpcListener(orders)', undefined, undefined],
      ['Route(get)', 'GrpcListener(orders)', undefined],
      ['Handler(@lookup)', 'Route(get)', undefined],
      ['Responder(@denied)', 'Handler(@lookup)', undefined],
      ['Responder(found)', 'Handler(@lookup)', undefined],
      ['GrpcListener(orders)', undefined, undefined],
      ['Route(cancel)', 'GrpcListener(orders)', undefined],
      ['Handler(@lookup)', 'Route(cancel)', undefined],
      ['Responder(@denied)', 'Handler(@lookup)', undefined],
    ]);
    expect(telemetry.named('Handler(@lookup)')[0]?.attributes).toMatchObject({
      'tessere.block.type': 'Handler',
      'tessere.block.id': 'lookup',
      'code.line.number': 21,
    });
    expect(telemetry.named('Responder(@denied)').map(({ attributes }) => attributes)).toEqual([
      {
        ...component,
        'tessere.block.type': 'Responder',
        'tessere.block.id': 'denied',
        'code.file.path': '/app/index.tess',
        'code.line.number': 31,
        'tessere.condition': false,
      },
      expect.objectContaining({ 'tessere.condition': true }),
    ]);
  });

  it("has a span for a responder that replaces an answer of the listener's own where the listener gives it, named without @", async () => {
    const unimplemented = new GrpcResponder({ id: 'unimplemented', message: expr(() => 'Not here'), source: at(50) });
    const invalid = new GrpcResponder({ id: 'invalid-argument', message: expr(() => 'Check the request') });
    const internal = new GrpcResponder({
      id: 'internal',
      condition: expr((values) => (values as Values).metadata?.['x-replace'] === 'yes'),
      code: 'UNAVAILABLE',
      source: at(60),
    });
    const routes = [
      placeRoute(),
      // A handler reaches the replacement through an alias too.
      routeOf('get', 'shop.v1.Orders/GetOrder', [internal]),
    ];
    const context = contextOf(resolverOf(() => Promise.reject(new Error('the workflow failed'))).resolve);
    const client = await startOf(listenerOf({}, routes, { responders: [unimplemented, invalid, internal] }), context);

    await expect(call(client, 'shop.v1.Orders/CancelOrder')).rejects.toMatchObject({ code: 'GRPC_UNIMPLEMENTED' });
    await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [['x-replace', 'yes']])).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });
    await expect(call(client, 'shop.v1.Orders/PlaceOrder', ORDER)).rejects.toMatchObject({
      code: 'GRPC_INTERNAL',
    });
    await expect(call(client, 'shop.v1.Orders/GetOrder', {}, [['x-replace', 'yes']])).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });
    // A request message it can't read: a field of the wrong type.
    const method = schema.method('shop.v1.Orders/PlaceOrder', 'The test');
    await expect(client.call(method, new Uint8Array([0x0a, 0xff]), [], 5_000)).rejects.toMatchObject({
      code: 'GRPC_INVALID_ARGUMENT',
    });

    const failed = { type: 'Error', message: 'the workflow failed' };
    expect(tree()).toEqual([
      // A call that no route takes: the replacement is the child of the call's span.
      ['GrpcListener(orders)', undefined, { type: 'UNIMPLEMENTED' }],
      ['Responder(unimplemented)', 'GrpcListener(orders)', undefined],
      // One for a call that failed is the child of the handler that called it.
      ['GrpcListener(orders)', undefined, { type: 'UNAVAILABLE' }],
      ['Route(place)', 'GrpcListener(orders)', { type: 'UNAVAILABLE' }],
      ['Handler', 'Route(place)', failed],
      ['Responder(internal)', 'Handler', undefined],
      // Its condition doesn't hold: the listener's own INTERNAL answers.
      ['GrpcListener(orders)', undefined, { type: 'INTERNAL' }],
      ['Route(place)', 'GrpcListener(orders)', { type: 'INTERNAL' }],
      ['Handler', 'Route(place)', failed],
      ['Responder(internal)', 'Handler', undefined],
      // Reached through an alias, it is the handler's responder.
      ['GrpcListener(orders)', undefined, { type: 'UNAVAILABLE' }],
      ['Route(get)', 'GrpcListener(orders)', { type: 'UNAVAILABLE' }],
      ['Handler', 'Route(get)', undefined],
      ['Responder(@internal)', 'Handler', undefined],
      // A request message it can't read: the child of the route's, before any handler.
      ['GrpcListener(orders)', undefined, undefined],
      ['Route(place)', 'GrpcListener(orders)', undefined],
      ['Responder(invalid-argument)', 'Route(place)', undefined],
    ]);
    const [replacing] = telemetry.named('Responder(unimplemented)');
    expect(replacing?.attributes).toMatchObject({
      'tessere.block.type': 'Responder',
      'tessere.block.id': 'unimplemented',
      'code.line.number': 51,
    });
    expect(replacing?.attributes).not.toHaveProperty(['tessere.condition']);
    expect(telemetry.named('Responder(internal)').map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ 'tessere.condition': true, 'code.line.number': 61 }),
      expect.objectContaining({ 'tessere.condition': false }),
    ]);
  });

  it('starts the span of a call on the performance clock, which the spans under it start by', async () => {
    // A wall clock a minute ahead of the performance clock, as after its
    // host was suspended.
    const wall = jest.spyOn(Date, 'now').mockImplementation(() => performance.timeOrigin + performance.now() + 60_000);
    try {
      const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
      const before = performance.timeOrigin + performance.now();
      expect((await listenerOf().inject(contextOf(resolve), PLACE)).code).toBe('OK');

      const [call] = telemetry.named('GrpcListener(orders)');
      const [place] = telemetry.named('Route(place)');
      expect(call?.startTime).toBeGreaterThanOrEqual(before);
      expect(call?.startTime).toBeLessThanOrEqual(place?.startTime ?? -Infinity);
    } finally {
      wall.mockRestore();
    }
  });

  it('records an error on the span of the block where it occurred, and fails the spans it passes through', async () => {
    const rejected = new WorkflowParamsError('place-order', [{ path: '/customerId', message: 'is required' }]);
    const cases: [string, GrpcRoute, WorkflowResolver, [string, string | undefined, unknown][]][] = [
      [
        'a responder',
        placeRoute([placed({ body: failing('body') })]),
        resolverOf(() => Promise.resolve({})).resolve,
        [
          ['Handler', 'Route(place)', { type: 'Error', message: 'body' }],
          ['Responder(placed)', 'Handler', { type: 'Error', message: 'body' }],
        ],
      ],
      [
        'an answer that does not fit',
        placeRoute([placed({ body: expr(() => ({ nope: 1 })) })]),
        resolverOf(() => Promise.resolve({})).resolve,
        [
          ['Handler', 'Route(place)', { type: 'Error', message: "body.nope isn't a field of shop.v1.Order" }],
          ['Responder(placed)', 'Handler', { type: 'Error', message: "body.nope isn't a field of shop.v1.Order" }],
        ],
      ],
      [
        "a handler's store",
        routeOf('place', 'shop.v1.Orders/PlaceOrder', [placed()], { store: failing('store') }),
        resolverOf(() => Promise.resolve({})).resolve,
        [['Handler', 'Route(place)', { type: 'Error', message: 'store' }]],
      ],
      [
        "a call's parameters",
        placeRoute(undefined, new WorkflowCall('place-order', failing('params'))),
        resolverOf(() => Promise.resolve({})).resolve,
        [['Handler', 'Route(place)', { type: 'Error', message: 'params' }]],
      ],
      [
        'parameters the workflow refuses',
        placeRoute(),
        resolverOf(() => Promise.reject(rejected)).resolve,
        [['Handler', 'Route(place)', { type: 'WORKFLOW_INVALID_PARAMS', message: rejected.message }]],
      ],
      [
        'the run',
        placeRoute(),
        resolverOf(() => Promise.reject(new Error('the workflow failed'))).resolve,
        [['Handler', 'Route(place)', { type: 'Error', message: 'the workflow failed' }]],
      ],
    ];
    for (const [what, route, resolve, inside] of cases) {
      telemetry = new RecordingTelemetry();
      const reply = await listenerOf({}, [route]).inject(contextOf(resolve), PLACE);
      expect([what, reply.code]).toEqual([what, 'INTERNAL']);
      // The listener answers it with INTERNAL, which fails its span and its route's.
      expect([what, tree()]).toEqual([
        what,
        [
          ['GrpcListener(orders)', undefined, { type: 'INTERNAL' }],
          ['Route(place)', 'GrpcListener(orders)', { type: 'INTERNAL' }],
          ...inside,
        ],
      ]);
    }
  });

  it('fails the spans of the route and the call for an error that escapes them, such as one of a debug point', async () => {
    const debug = new RecordingDebugger();
    const handle = debug.handle.bind(debug);
    // The reply's point, after the listener's own answers, which hold what fails before.
    debug.handle = (type, id) => {
      const given = handle(type, id);
      return {
        ...given,
        point: (point) =>
          point.name === 'reply' ? Promise.reject(new Error('the debugger is gone')) : given.point(point),
      };
    };
    const listener = listenerOf({}, undefined, { debug });
    const context = contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve);
    await expect(listener.inject(context, PLACE)).rejects.toThrow('the debugger is gone');
    const failed = { type: 'Error', message: 'the debugger is gone' };
    expect(tree().slice(0, 2)).toEqual([
      ['GrpcListener(orders)', undefined, failed],
      ['Route(place)', 'GrpcListener(orders)', failed],
    ]);
  });

  it('fails the span of a replacement that fails, and of a fault the script did not cause, on the route and the call', async () => {
    const unimplemented = new GrpcResponder({ id: 'unimplemented', message: failing('message') });
    const listener = listenerOf({}, undefined, { responders: [unimplemented] });
    const context = contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve, true);
    expect(await listener.inject(context, { method: 'shop.v1.Orders/CancelOrder' })).toMatchObject({
      code: 'INTERNAL',
    });
    // An execution that can't keep the workflow's result: a fault the script did not cause.
    expect(await listener.inject(context, PLACE)).toMatchObject({ code: 'INTERNAL' });
    expect(tree()).toEqual([
      ['GrpcListener(orders)', undefined, { type: 'INTERNAL' }],
      ['Responder(unimplemented)', 'GrpcListener(orders)', { type: 'Error', message: 'message' }],
      ['GrpcListener(orders)', undefined, { type: 'INTERNAL' }],
      ['Route(place)', 'GrpcListener(orders)', { type: 'INTERNAL' }],
      ['Handler', 'Route(place)', { type: 'Error', message: 'The store is gone' }],
    ]);
  });

  it("emits the listener's own events in the call's span, and what the route's blocks do in theirs", async () => {
    const { resolve } = resolverOf(() => Promise.resolve({ orderId: 'o-1' }));
    const listener = listenerOf(
      {},
      [placeRoute([placed({ body: expr(() => ({ orderId: telemetry.current()?.spanId })) })])],
      {
        session: failing('no session'),
      },
    );
    // The span each event is emitted in, which its record carries.
    const emittedIn: [string, string | undefined][] = [];
    const emit = events.emit.bind(events);
    events.emit = (name, data) => {
      emittedIn.push([name, telemetry.current()?.spanId]);
      emit(name, data);
    };
    const reply = await listener.inject(contextOf(resolve), PLACE);
    expect(reply.body).toMatchObject({ orderId: telemetry.named('Responder(placed)')[0]?.spanId });
    await listener.inject(contextOf(resolve), { method: 'shop.v1.Orders/CancelOrder' });

    const [taken, unmatched] = telemetry.named('GrpcListener(orders)');
    expect(emittedIn).toEqual([
      ['session.unmapped', taken?.spanId],
      ['request.received', taken?.spanId],
      ['request.completed', taken?.spanId],
      ['session.unmapped', unmatched?.spanId],
      ['request.unmatched', unmatched?.spanId],
    ]);
  });

  it('logs a fault the script did not cause in the span of the call', async () => {
    const context = contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve, true);
    const logged: (string | undefined)[] = [];
    const listener = new GrpcListener(
      'orders',
      { port: 0, proto: PROTO },
      {
        ...logger(),
        error: () => {
          logged.push(telemetry.current()?.spanId);
        },
      },
      events,
      { telemetry: telemetry.handle('GrpcListener', 'orders') },
    );
    listener.setRoutes([placeRoute()]);
    expect(await listener.inject(context, PLACE)).toMatchObject({ code: 'INTERNAL' });
    expect(logged).toEqual([telemetry.named('GrpcListener(orders)')[0]?.spanId]);
  });
});

// A resolver that says what it reads, as the builder's do, for a traced map
// whose masks depend on it.
const reading = (reads: readonly string[], fn: (values: Record<string, unknown>) => unknown): IResolver => ({
  ...expr(fn),
  reads,
  readsComplete: true,
});

describe('detail in traces (OBS-012 to OBS-014)', () => {
  const PLACE = { method: 'shop.v1.Orders/PlaceOrder', body: ORDER };
  // What a call carries that its span may capture: metadata the operator
  // names, and metadata that holds credentials.
  const METADATA = { 'x-request-id': 'r-1', authorization: 'Bearer s3cret' };
  const outOfStockRun = () => resolverOf(() => Promise.resolve({ outOfStock: true }));

  it("captures what a call that its route refuses received and answered, under 'failed', on its span, which it doesn't fail", async () => {
    telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      headers: ['X-Request-Id', 'authorization', 'x-retry'],
    });
    const client = await startOf(listenerOf(), contextOf(outOfStockRun().resolve));

    await expect(
      call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [
        ['x-request-id', 'r-1'],
        ['authorization', 'Bearer s3cret'],
      ]),
    ).rejects.toMatchObject({ code: 'GRPC_FAILED_PRECONDITION' });

    const [span] = telemetry.named('GrpcListener(orders)');
    expect(span?.failure).toBeUndefined();
    expect(span?.refused).toBe(true);
    expect(telemetry.named('Route(place)')[0]?.refused).toBe(true);
    expect(span?.attributes).toMatchObject({
      'rpc.grpc.request.metadata.x-request-id': ['r-1'],
      'rpc.grpc.response.metadata.x-retry': ['never'],
      'tessere.rpc.status_message': 'Some items are out of stock',
    });
    expect(JSON.parse(String(span?.attributes['tessere.rpc.request.body']))).toEqual(ORDER);
    expect(span?.attributes).not.toHaveProperty(['tessere.rpc.response.body']);
    // Credentials never, even when the operator names them (OBS-012).
    expect(JSON.stringify(span?.attributes)).not.toMatch(/s3cret|authorization/);
    // The route's span captures nothing of its own.
    expect(telemetry.named('Route(place)')[0]?.captured).toEqual([]);
  });

  it("captures nothing of a call answered OK under 'failed', and builds nothing for it", async () => {
    telemetry = new RecordingTelemetry(true, { capture: 'all' });
    const listener = listenerOf();
    const reply = await listener.inject(contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve), {
      ...PLACE,
      metadata: METADATA,
    });

    expect(reply.code).toBe('OK');
    expect(telemetry.spans.map(({ refused }) => refused)).not.toContain(true);
    // The call's requests, and what its responder's condition read.
    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
  });

  it("captures a call answered OK under 'always', with its response message and metadata as they were sent", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'], when: 'always', headers: ['x-served-by'] });
    const listener = listenerOf();
    await listener.inject(contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve), PLACE);

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'rpc.grpc.response.metadata.x-served-by': ['orders-1'] });
    expect(JSON.parse(String(span?.attributes['tessere.rpc.response.body']))).toMatchObject({
      orderId: 'o-1',
      status: 'ORDER_STATUS_PLACED',
    });
    expect(span?.attributes).not.toHaveProperty(['tessere.rpc.status_message']);
  });

  it('refuses a call whose request message it cannot read, and captures the message by its size', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    const client = await startOf(listenerOf(), contextOf(resolverOf(() => Promise.resolve({})).resolve));
    const method = schema.method('shop.v1.Orders/PlaceOrder', 'The test');
    await expect(client.call(method, new Uint8Array([0x0a, 0xff]), [], 5_000)).rejects.toMatchObject({
      code: 'GRPC_INVALID_ARGUMENT',
    });

    const [span] = telemetry.spans;
    expect(span?.refused).toBe(true);
    expect(span?.attributes).toMatchObject({
      'tessere.rpc.request.body': '‹binary 2 bytes›',
      'tessere.rpc.status_message': 'Invalid argument',
    });
  });

  it('never refuses a call that no route takes, nor one answered with a fault of its own', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    const listener = listenerOf();
    const context = contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve);
    expect(await listener.inject(context, { method: 'shop.v1.Orders/CancelOrder' })).toMatchObject({
      code: 'UNIMPLEMENTED',
    });
    expect(await listener.inject(context, PLACE)).toMatchObject({ code: 'INTERNAL' });

    expect(telemetry.spans.some(({ refused }) => refused)).toBe(false);
    // UNIMPLEMENTED is the server's fault, by OpenTelemetry's conventions, so
    // a call that no route takes fails its span, as it always has.
    expect(telemetry.named('GrpcListener(orders)').map(({ failure }) => failure?.type)).toEqual([
      'UNIMPLEMENTED',
      'INTERNAL',
    ]);
  });

  it("keeps nothing, and makes no closure, while it doesn't capture requests, or telemetry is off", async () => {
    for (const recording of [
      new RecordingTelemetry(true, { capture: ['params', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      telemetry = recording;
      const listener = listenerOf();
      await listener.inject(contextOf(outOfStockRun().resolve), { ...PLACE, metadata: METADATA });
      expect(recording.captureCalls).toBe(0);
    }
  });

  it('keeps putting the session values that a list names on the span, as tessere.session.<name> (LSN-011)', async () => {
    const session = expr((values) => ({ requestId: (values as Values).metadata?.['x-request-id'] }));
    const listener = listenerOf({}, undefined, { session, traced: ['requestId'] });
    await listener.inject(contextOf(outOfStockRun().resolve), { ...PLACE, metadata: METADATA });

    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'tessere.session.requestId': 'r-1' });
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).some((name) => name.startsWith('tessere.traced.'))).toBe(
      false,
    );
  });

  it("puts the values of the listener's map on its span, from the call as it came in and the session, and of a route's on the route's span", async () => {
    const route = new GrpcRoute(
      'place',
      'shop.v1.Orders/PlaceOrder',
      [new GrpcHandler({ workflow: placeOrder(), responders: [outOfStock(), placed()] })],
      {
        traced: {
          customer: reading(['request.customerId'], ({ request }) => (request as { customerId: string }).customerId),
          order: reading(['workflow.orderId'], ({ workflow }) => (workflow as { orderId: string }).orderId),
          keys: reading(['config', 'session', 'vars', 'workflow'], (context) => Object.keys(context).sort().join(',')),
          vars: reading(['vars'], ({ vars }) => vars === undefined),
        },
      },
    );
    const listener = listenerOf({}, [route], {
      session: expr((values) => ({ requestId: (values as Values).metadata?.['x-request-id'] })),
      traced: {
        client: reading(['metadata.x-client'], ({ metadata }) => (metadata as Record<string, string>)['x-client']),
        requestId: reading(['session.requestId'], ({ session }) => (session as Session).requestId),
        method: reading(['request'], ({ request }) => Object.keys(request as object).join(',')),
      },
    });
    const context = contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve);
    await listener.inject(context, { ...PLACE, metadata: { 'x-request-id': 'r-1', 'x-client': 'shop' } });
    await listener.inject(context, { method: 'shop.v1.Orders/CancelOrder', metadata: { 'x-client': 'app' } });

    const [placedCall, unmatched] = telemetry.named('GrpcListener(orders)');
    expect(placedCall?.attributes).toMatchObject({
      'tessere.traced.client': 'shop',
      'tessere.traced.requestId': 'r-1',
      'tessere.traced.method': 'customerId,items',
    });
    // No list, so no session values but its id.
    expect(placedCall?.attributes).not.toHaveProperty(['tessere.session.requestId']);
    expect(telemetry.named('Route(place)')[0]?.attributes).toMatchObject({
      'tessere.traced.customer': 'c-1',
      'tessere.traced.order': 'o-1',
      // What a route's responders read, without what vars holds.
      'tessere.traced.keys': 'config,metadata,request,session,vars,workflow',
      'tessere.traced.vars': true,
    });
    // A call that no route takes has the listener's values too.
    expect(unmatched?.attributes['tessere.traced.client']).toBe('app');
    expect(events.names()).not.toContain('traced.failed');
  });

  it('records metadata that holds credentials, or all of it, that a value of a map reads as REDACTED', async () => {
    const header = (name: string) => (values: Record<string, unknown>) => (values as Values).metadata?.[name];
    const listener = listenerOf({}, undefined, {
      traced: {
        auth: reading(['metadata.Authorization'], header('authorization')),
        all: reading(['metadata'], ({ metadata }) => metadata),
        client: reading(['metadata.x-client'], header('x-client')),
      },
    });
    await listener.inject(contextOf(outOfStockRun().resolve), {
      ...PLACE,
      metadata: { authorization: 'Bearer s3cret', 'x-client': 'shop' },
    });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.traced.auth': 'REDACTED',
      'tessere.traced.all': 'REDACTED',
      'tessere.traced.client': 'shop',
    });
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name, counting each', async () => {
    const broken = failing('no such metadata');
    const route = new GrpcRoute(
      'place',
      'shop.v1.Orders/PlaceOrder',
      [new GrpcHandler({ workflow: placeOrder(), responders: [placed()] })],
      { traced: { order: broken } },
    );
    const listener = listenerOf({}, [route], { traced: { client: broken } });
    const context = contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve);
    for (let count = 0; count < 2; count += 1) {
      expect(await listener.inject(context, PLACE)).toMatchObject({ code: 'OK' });
    }

    // Its data is built only if the event is written.
    expect(events.data('traced.failed').map((data) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Route(place)', name: 'order', error: { message: 'no such metadata' } },
      { block: 'GrpcListener(orders)', name: 'client', error: { message: 'no such metadata' } },
    ]);
    expect(telemetry.values('tessere.traced.failures').map(({ attributes }) => attributes)).toEqual([
      { 'tessere.block.type': 'Route', 'tessere.block.id': 'place', 'tessere.traced.name': 'order' },
      { 'tessere.block.type': 'GrpcListener', 'tessere.block.id': 'orders', 'tessere.traced.name': 'client' },
      { 'tessere.block.type': 'Route', 'tessere.block.id': 'place', 'tessere.traced.name': 'order' },
      { 'tessere.block.type': 'GrpcListener', 'tessere.block.id': 'orders', 'tessere.traced.name': 'client' },
    ]);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  it('evaluates no map while telemetry is off (OBS-006)', async () => {
    telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const counting = expr(() => {
      evaluated += 1;
      return 1;
    });
    const route = new GrpcRoute(
      'place',
      'shop.v1.Orders/PlaceOrder',
      [new GrpcHandler({ workflow: placeOrder(), responders: [placed()] })],
      { traced: { order: counting } },
    );
    const listener = listenerOf({}, [route], { traced: { client: counting } });
    await listener.inject(contextOf(resolverOf(() => Promise.resolve({ orderId: 'o-1' })).resolve), PLACE);

    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });

  describe('conditions', () => {
    // A workflow whose Result marks the card sensitive, and a responder whose
    // condition reads what it gave, the metadata, vars and the request.
    const PAID: Schema = {
      type: 'object',
      properties: [
        { name: 'outOfStock', schema: { type: 'boolean' } },
        { name: 'card', schema: { type: 'string', sensitive: true } },
      ],
    };
    const paid: IWorkflow = {
      getId: () => 'place-order',
      getDescription: () => undefined,
      getSignature: () => ({ id: 'place-order', result: PAID }),
      run: () => Promise.resolve({}),
    };
    const checked = (condition: IResolver) =>
      routeOf(
        'place',
        'shop.v1.Orders/PlaceOrder',
        [new GrpcResponder({ id: 'refused', condition, code: 'FAILED_PRECONDITION' }), placed()],
        {
          workflow: new WorkflowCall('place-order', undefined, undefined, paid),
        },
      );
    const reads = (...paths: string[]) => reading(paths, (values) => (values as Values).workflow?.outOfStock === true);
    const answer = () => resolverOf(() => Promise.resolve({ outOfStock: true, card: '4111' }));
    const readsOf = (name: string) => {
      const value = telemetry.named(name)[0]?.attributes['tessere.condition.reads'];
      return typeof value === 'string' && value !== 'REDACTED' ? (JSON.parse(value) as unknown) : value;
    };

    it("captures what a responder's condition read on its span, masked, under always", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const condition = reads(
        'workflow.outOfStock',
        'workflow.card',
        'metadata.authorization',
        'metadata.x-client',
        'vars.token',
        'request.customerId',
      );
      const listener = listenerOf({}, [checked(condition)]);
      await listener.inject(contextOf(answer().resolve), {
        ...PLACE,
        metadata: { authorization: 'Bearer s3cret', 'x-client': 'shop' },
      });

      expect(readsOf('Responder(refused)')).toEqual({
        'workflow.outOfStock': true,
        'workflow.card': '‹sensitive›',
        'metadata.authorization': 'REDACTED',
        'metadata.x-client': 'shop',
        'vars.token': 'REDACTED',
        'request.customerId': 'c-1',
      });
      expect(JSON.stringify(telemetry.spans)).not.toMatch(/s3cret|4111/);
      // A responder without a condition captures nothing.
      expect(telemetry.named('Responder(placed)')).toEqual([]);
    });

    it('records REDACTED, whole, for a condition whose reads are incomplete', async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const condition: IResolver = { ...reads('workflow.outOfStock'), readsComplete: false };
      await listenerOf({}, [checked(condition)]).inject(contextOf(answer().resolve), PLACE);

      expect(readsOf('Responder(refused)')).toBe('REDACTED');
    });

    it("captures under 'failed' only on a responder's span that answered with the client's status, or failed, also a listener's that replaces an answer", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      const inStock = resolverOf(() => Promise.resolve({ outOfStock: false, card: '4111' }));
      await listenerOf({}, [checked(reads('workflow.outOfStock'))]).inject(contextOf(inStock.resolve), PLACE);
      expect(telemetry.captureCalls).toBe(1);
      expect(telemetry.capturesBuilt).toBe(0);

      // A responder that answers FAILED_PRECONDITION, the client's, is
      // refused, as the route's span is, and captures.
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await listenerOf({}, [checked(reads('workflow.outOfStock'))]).inject(contextOf(answer().resolve), PLACE);
      expect(telemetry.named('Responder(refused)')[0]?.refused).toBe(true);
      expect(readsOf('Responder(refused)')).toEqual({ 'workflow.outOfStock': true });

      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      const broken: IResolver = {
        resolve: () => Promise.reject(new Error('no such field')),
        reads: ['metadata.x-client', 'workflow.card'],
        readsComplete: true,
      };
      const internal = new GrpcResponder({ id: 'internal', condition: broken });
      const listener = listenerOf({}, [checked(broken)], { responders: [internal] });
      await listener.inject(contextOf(answer().resolve), { ...PLACE, metadata: { 'x-client': 'shop' } });

      expect(telemetry.named('Responder(refused)')[0]?.failure).toBeDefined();
      expect(readsOf('Responder(refused)')).toEqual({ 'metadata.x-client': 'shop', 'workflow.card': '‹sensitive›' });
      // The listener's responder may answer for any route: masked by what
      // every route's handlers call.
      expect(readsOf('Responder(internal)')).toEqual({ 'metadata.x-client': 'shop', 'workflow.card': '‹sensitive›' });
      expect(JSON.stringify(telemetry.spans)).not.toContain('4111');
    });

    it("keeps nothing while it doesn't capture conditions, or telemetry is off", async () => {
      for (const recording of [
        new RecordingTelemetry(true, { capture: ['requests', 'params'], when: 'always' }),
        new RecordingTelemetry(false, { capture: 'all', when: 'always' }),
      ]) {
        telemetry = recording;
        await listenerOf({}, [checked(reads('workflow.outOfStock'))]).inject(contextOf(answer().resolve), PLACE);
        expect(recording.spans.some(({ captured }) => captured.some(({ kind }) => kind === 'conditions'))).toBe(false);
        expect(JSON.stringify(recording.spans)).not.toContain('tessere.condition.reads');
      }
    });
  });
});

describe('GrpcRoute', () => {
  it.each([
    [
      'PlaceOrder',
      [new GrpcHandler({ responders: [never()] })],
      "The route 'r': method must be <package>.<Service>/<Method>",
    ],
    ['shop.v1.Orders/PlaceOrder', [], "The route 'r' has no handlers: a route answers with one or more"],
  ])('refuses %s with %#', (method, handlers, message) => {
    expect(() => new GrpcRoute('r', method, handlers)).toThrow(message);
  });

  it('has its id, description and handlers', () => {
    const handlers = [new GrpcHandler({ responders: [never()] })];
    const route = new GrpcRoute('r', 'shop.v1.Orders/PlaceOrder', handlers, { description: 'Places orders' });
    expect([route.getId(), route.getDescription(), route.getHandlers()]).toEqual(['r', 'Places orders', handlers]);
  });
});

describe('GrpcHandler', () => {
  it.each([
    ['h', "The handler 'h' calls a workflow and an agent: a handler calls at most one"],
    [undefined, 'A handler calls a workflow and an agent'],
  ])('refuses one with the id %s that calls a workflow and an agent', (id, message) => {
    expect(
      () =>
        new GrpcHandler({
          id,
          workflow: placeOrder(),
          agent: new AgentCall('clerk', undefined),
          responders: [never()],
        }),
    ).toThrow(message);
  });

  it.each([
    ['h', "The handler 'h' has no responders: a handler answers the call, or says when it doesn't"],
    [undefined, 'A handler has no responders'],
  ])('refuses one with the id %s that has no responders', (id, message) => {
    expect(() => new GrpcHandler({ id, workflow: placeOrder(), responders: [] })).toThrow(message);
  });

  it('has its id, call and responders, or no call', () => {
    const call = placeOrder();
    const responders = [placed()];
    const handler = new GrpcHandler({ id: 'h', workflow: call, responders });
    expect([handler.getId(), handler.getCall(), handler.getResponders()]).toEqual(['h', call, responders]);
    const agent = new AgentCall('clerk', undefined);
    expect(new GrpcHandler({ agent, responders }).getCall()).toBe(agent);
    const guard = new GrpcHandler({ responders });
    expect([guard.getId(), guard.getCall(), guard.getResponders()]).toEqual([undefined, undefined, responders]);
  });

  it('gives what its store keeps, and refuses one that is not an object', async () => {
    expect(await new GrpcHandler({ responders: [never()] }).getStore({})).toBeUndefined();
    expect(await new GrpcHandler({ store: expr(() => ({ a: 1 })), responders: [never()] }).getStore({})).toEqual({
      a: 1,
    });
    for (const value of [null, 'tea', [1]]) {
      await expect(
        new GrpcHandler({ id: 'h', store: expr(() => value), responders: [never()] }).getStore({}),
      ).rejects.toThrow("The store of the handler 'h' must give an object");
    }
  });
});

describe('GrpcResponder', () => {
  it.each([
    [{ code: 'NOPE' }, 'A responder: code must be one of OK, CANCELLED'],
    [{ id: 'x', code: 'NOT_FOUND', body: expr(() => ({})) }, "The responder 'x' gives a body with the code NOT_FOUND"],
  ])('refuses %j', (options, message) => {
    expect(() => new GrpcResponder(options as GrpcResponderOptions)).toThrow(message);
  });

  it('answers with the status it replaces when it sets none, and refuses a message that is not a text', async () => {
    const responder = new GrpcResponder({ message: expr(() => 'Try later') });
    expect(responder.getCode()).toBeUndefined();
    expect(await responder.respond({}, 'UNAVAILABLE')).toEqual({ status: 'UNAVAILABLE', message: 'Try later' });
    await expect(new GrpcResponder({ id: 'n', message: expr(() => 42) }).respond({})).rejects.toThrow(
      "The message of the responder 'n' must be a text",
    );
    await expect(new GrpcResponder({ message: expr(() => 42) }).respond({})).rejects.toThrow(
      'The message of a responder must be a text',
    );
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  const placing = { method: 'shop.v1.Orders/PlaceOrder', body: ORDER, metadata: { 'x-request-id': 'r-1' } };
  const params = expr((values) => ({ customerId: (values as Values).request?.customerId }));

  // The route `place`, at line 3, whose handler, at line 4, calls place-order,
  // at line 5, and answers with `responders`, the first at line 7.
  const place = (handler: Partial<GrpcHandlerOptions> = {}, responders = [placed({ source: at(7) })]): GrpcRoute =>
    new GrpcRoute(
      'place',
      'shop.v1.Orders/PlaceOrder',
      [
        new GrpcHandler({
          workflow: new WorkflowCall('place-order', params, at(5)),
          responders,
          source: at(4),
          ...handler,
        }),
      ],
      { source: at(3) },
    );

  const answering = (result: Promise<unknown>) => contextOf(resolverOf(() => result).resolve);

  it('runs each call a route takes in a frame at the route, with points at its request, its call and its reply', async () => {
    const recording = new RecordingDebugger();
    await listenerOf({}, [place()], { debug: recording }).inject(
      answering(Promise.resolve({ orderId: 'o-1' })),
      placing,
    );

    expect(recording.frames).toMatchObject([
      { name: 'Route(place)', source: at(3), parent: undefined, threadName: 'shop.v1.Orders/PlaceOrder' },
    ]);
    expect(recording.trace()).toEqual(['event Route(place)', 'call Route(place)', 'reply Route(place)']);
    const [event, called, reply] = recording.points;
    expect(event).toMatchObject({ source: at(3), values: { request: ORDER, metadata: { 'x-request-id': 'r-1' } } });
    expect(called).toMatchObject({ source: at(5), values: { params: { customerId: 'c-1' } } });
    expect(called?.values).toHaveProperty('request');
    expect(called?.values).not.toHaveProperty('config');
    expect(reply).toMatchObject({
      source: at(7),
      values: {
        workflow: { orderId: 'o-1' },
        response: {
          code: 'OK',
          body: { orderId: 'o-1', status: 'ORDER_STATUS_PLACED' },
          metadata: { 'x-served-by': 'orders-1' },
        },
      },
    });
    expect(reply?.note).toBeUndefined();
  });

  it('reports a failure of the script at the definition that holds it, before the listener answers', async () => {
    const recording = new RecordingDebugger();
    const ok = answering(Promise.resolve({ orderId: 'o-1' }));
    const unmapped = new Error('No such name');
    await listenerOf(
      {},
      [place({ workflow: new WorkflowCall('place-order', { resolve: () => Promise.reject(unmapped) }, at(5)) })],
      { debug: recording },
    ).inject(ok, placing);
    const rejected = new WorkflowParamsError('place-order', []);
    await listenerOf({}, [place()], { debug: recording }).inject(answering(Promise.reject(rejected)), placing);
    await listenerOf({}, [place({ store: failing('No store') })], { debug: recording }).inject(ok, placing);
    // A responder that fails, and one of the listener's that replaces INTERNAL and fails too.
    await listenerOf(
      {},
      [place({}, [new GrpcResponder({ code: 'NOT_FOUND', message: failing('No message'), source: at(7) })])],
      {
        debug: recording,
        responders: [new GrpcResponder({ id: 'internal', message: failing('Nor this'), source: at(9) })],
      },
    ).inject(ok, placing);

    expect(recording.trace()).toEqual([
      'event Route(place)',
      'failure Route(place)',
      'reply Route(place)',
      'event Route(place)',
      'call Route(place)',
      'failure Route(place)',
      'reply Route(place)',
      'event Route(place)',
      'call Route(place)',
      'failure Route(place)',
      'reply Route(place)',
      'event Route(place)',
      'call Route(place)',
      'failure Route(place)',
      'failure Route(place)',
      'reply Route(place)',
    ]);
    const failures = recording.named('failure');
    expect(failures.map(({ source }) => source?.line)).toEqual([5, 5, 4, 7, 9]);
    expect(failures[0]?.error).toBe(unmapped);
    expect(failures[1]).toMatchObject({ error: rejected, values: { params: { customerId: 'c-1' } } });
    // The listener's own answer is at the route.
    expect(recording.named('reply').map(({ source, values }) => [source, values.response])).toEqual(
      Array.from({ length: 4 }, () => [at(3), { code: 'INTERNAL', message: 'Internal error' }]),
    );
  });

  it("gives the reply at a responder that replaces the listener's own answer, and no frame to a call no route takes", async () => {
    const recording = new RecordingDebugger();
    const listener = listenerOf({}, [place({ store: failing('No store') })], {
      debug: recording,
      responders: [new GrpcResponder({ id: 'internal', message: expr(() => 'Try again later'), source: at(9) })],
    });
    await listener.inject(answering(Promise.resolve({})), placing);
    await listener.inject(answering(Promise.resolve({})), { method: 'shop.v1.Orders/CancelOrder' });

    expect(recording.frames).toHaveLength(1);
    expect(recording.named('reply')).toMatchObject([
      { source: at(9), values: { response: { code: 'INTERNAL', message: 'Try again later' } } },
    ]);
  });

  it('notes a reply that is not sent, since its call was cancelled while it was paused', async () => {
    const recording = new RecordingDebugger();
    recording.pauseAt(({ name }) => name === 'event');
    const listener = listenerOf({}, [place()], { debug: recording });
    const client = await startOf(listener, answering(Promise.resolve({ orderId: 'o-1' })));
    const calling = call(client, 'shop.v1.Orders/PlaceOrder', ORDER, [], 100);
    await recording.nextPause();
    await expect(calling).rejects.toMatchObject({ code: 'GRPC_DEADLINE_EXCEEDED' });
    // The server sees the deadline pass a moment after the client does.
    await new Promise((resolve_) => setTimeout(resolve_, 200));
    recording.resume();
    await listener.stop();

    expect(recording.trace()).toEqual(['event Route(place)', 'call Route(place)', 'reply Route(place)']);
    expect(recording.named('reply')[0]?.note).toBe('not sent: the call was cancelled');
    expect(events.names()).toEqual(['request.received', 'request.cancelled']);
  });

  it('reports nothing while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    await listenerOf({}, [place()], { debug: recording }).inject(answering(Promise.resolve({})), placing);
    expect(recording.points).toEqual([]);
  });
});
