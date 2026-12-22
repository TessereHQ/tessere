import type { AddressInfo, Server, Socket } from 'node:net';
import { createConnection, createServer } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IEventEmitter, ILogger } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import type { ServerAnswer, ServerCall, ServerTlsSettings } from '@tessere/grpc';
import { GrpcError, GrpcServer, loadProtos } from '@tessere/grpc';
import { GrpcConnector } from './GrpcConnector';

// The connector's tests call a server of the test's own, on a free port,
// which answers as each test says (NFR-017), so that grpc-js runs as it
// does in a service.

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
package stock.v1;

import "google/protobuf/timestamp.proto";

message ReserveRequest {
  repeated string skus = 1;
  int64 quantity = 2;
}

message Reservation {
  string reservation_id = 1;
  google.protobuf.Timestamp expires_at = 2;
}

service Inventory {
  rpc Reserve(ReserveRequest) returns (Reservation);
  rpc Lookup(ReserveRequest) returns (Reservation) {
    option idempotency_level = NO_SIDE_EFFECTS;
  }
  rpc Watch(ReserveRequest) returns (stream Reservation);
}

service Other {
  rpc Ping(ReserveRequest) returns (ReserveRequest);
}
`;

const schema = loadProtos(PROTO, 'The test');
const inventory = schema.service('stock.v1.Inventory', 'The test');
const reserve = schema.method('stock.v1.Inventory/Reserve', 'The test');

type Config = ConstructorParameters<typeof GrpcConnector>[1];
type Emitted = [string, unknown][];
type Handler = (call: ServerCall) => ServerAnswer | Promise<ServerAnswer>;

function emitter(emitted: Emitted): IEventEmitter<'call.completed' | 'call.failed'> {
  return {
    emit: (name, data) => {
      emitted.push([name, data]);
    },
  };
}

function logger(records: [string, string, unknown][] = []): ILogger {
  const log = (level: string) => (message: string, event?: unknown) => {
    records.push([level, message, event]);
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

let emitted: Emitted;
let telemetry: RecordingTelemetry;
let server: GrpcServer | undefined;
let gate: Server | undefined;
let made: GrpcConnector[];
let calls: ServerCall[];

beforeEach(() => {
  emitted = [];
  telemetry = new RecordingTelemetry();
  made = [];
  calls = [];
});

afterEach(async () => {
  for (const connector of made) {
    await connector.close();
  }
  gate?.close();
  gate = undefined;
  await server?.shutdown(100);
  server = undefined;
  jest.restoreAllMocks();
});

// A server of the test's own, whose calls the handler answers.
async function serve(handler: Handler, tls?: ServerTlsSettings): Promise<number> {
  server = new GrpcServer({ what: 'The test server', tls });
  server.serve([...inventory.methods.values()], () => async (call) => {
    calls.push(call);
    return handler(call);
  });
  return server.listen('127.0.0.1', 0);
}

// The way to a server that goes away and comes back. The gate keeps the port
// meanwhile, so that no other test takes it, and closes the connections that a
// server that is down refuses. `goAway` drops the open ones, and refuses the
// next `count`.
async function serveBehindGate(handler: Handler): Promise<{ port: number; goAway: (count: number) => void }> {
  const serverPort = await serve(handler);
  const open = new Set<Socket>();
  let refusals = 0;
  const created = createServer((socket) => {
    socket.on('error', () => undefined);
    if (refusals > 0) {
      refusals -= 1;
      socket.destroy();
      return;
    }
    const onward = createConnection(serverPort, '127.0.0.1');
    onward.on('error', () => undefined);
    onward.on('close', () => socket.destroy());
    socket.on('close', () => {
      open.delete(socket);
      onward.destroy();
    });
    open.add(socket);
    socket.pipe(onward).pipe(socket);
  });
  gate = created;
  await new Promise<void>((resolve) => created.listen(0, '127.0.0.1', resolve));
  return {
    port: (created.address() as AddressInfo).port,
    goAway: (count) => {
      refusals = count;
      for (const socket of open) {
        socket.destroy();
      }
    },
  };
}

function connector(config: Partial<Config> = {}, records?: [string, string, unknown][]): GrpcConnector {
  const made_ = new GrpcConnector(
    'inventory',
    { address: 'localhost:1', proto: PROTO, service: 'stock.v1.Inventory', tls: false, ...config },
    logger(records),
    emitter(emitted),
    {
      description: 'Stock levels',
      telemetry: telemetry.handle('GrpcConnector', 'inventory'),
      // Line 7 of the script, as an editor counts.
      source: { file: 'shop.tess', importChain: [], line: 6, column: 2 },
    },
  );
  made.push(made_);
  return made_;
}

const reservation = (id: string): ServerAnswer => ({
  status: 'OK',
  body: reserve.responseType.encode({ reservationId: id, expiresAt: '2026-12-02T10:00:00Z' }),
});

describe('GrpcConnector', () => {
  it('has its id, type, description and config', () => {
    const made_ = connector({ timeout: 5_000 });
    expect([made_.getId(), made_.getType(), made_.getDescription()]).toEqual([
      'inventory',
      'GrpcConnector',
      'Stock levels',
    ]);
    expect(made_.getConfig()).toMatchObject({ address: 'localhost:1', timeout: 5_000 });
    expect(
      new GrpcConnector(
        'quiet',
        { address: 'x:1', proto: PROTO, service: 'stock.v1.Other' },
        logger(),
        emitter(emitted),
      ).getDescription(),
    ).toBeUndefined();
  });

  it.each([
    [{ address: '' }, "GrpcConnector 'inventory' has no address"],
    [
      { address: 'http://inventory:50051' },
      "GrpcConnector 'inventory': address must be host:port, not the URL 'http://inventory:50051'",
    ],
    [{ address: 'HTTPS://inventory:443' }, "address must be host:port, not the URL 'HTTPS://inventory:443'"],
    [{ service: '' }, "GrpcConnector 'inventory' has no service"],
    [{ timeout: 0 }, "GrpcConnector 'inventory': timeout must be a whole number, 1 or more"],
    [{ retryCount: 1.5 }, "GrpcConnector 'inventory': retryCount must be a whole number, 0 or more"],
    [{ retryDelay: -1 }, "GrpcConnector 'inventory': retryDelay must be a whole number, 0 or more"],
    [{ maxMessageSize: 0 }, "GrpcConnector 'inventory': maxMessageSize must be a whole number, 1 or more"],
    [{ service: 'Inventory' }, "GrpcConnector 'inventory': the .proto files declare no service 'Inventory'"],
    [{ proto: 'message {' }, "GrpcConnector 'inventory': The .proto file can't be read"],
    [{ metadata: { 'grpc-x': 'a' } }, "GrpcConnector 'inventory': metadata.grpc-x: grpc-x is gRPC's own"],
    [{ tls: false, tlsCa: 'x' }, "GrpcConnector 'inventory': tlsCa, tlsCert, tlsKey and serverName are for TLS"],
  ])('refuses %j', (config, message) => {
    expect(() => connector(config)).toThrow(message);
  });

  it('warns that its metadata is sent unencrypted without TLS', () => {
    const records: [string, string, unknown][] = [];
    connector({ metadata: { authorization: 'Bearer x' } }, records);
    expect(records).toEqual([
      ['warn', 'The connector sends its metadata unencrypted, since tls is false', { connector: 'inventory' }],
    ]);
  });

  it('calls a method with its request message and metadata, and gives the response message and metadata', async () => {
    const port = await serve(() => ({ ...reservation('r-1'), metadata: [['x-served-by', 'stock-1']] }));
    const made_ = connector({
      address: `localhost:${String(port)}`,
      metadata: { 'x-tenant': 'acme', 'x-both': 'config' },
    });

    const response = await made_.do({
      method: 'Reserve',
      body: { skus: ['a', 'b'], quantity: '9007199254740993' },
      metadata: { 'x-request-id': 'r1', 'x-both': 'step' },
    });

    expect(response).toEqual({
      code: 'OK',
      message: '',
      body: { reservationId: 'r-1', expiresAt: '2026-12-02T10:00:00Z' },
      metadata: { 'x-served-by': 'stock-1' },
    });
    expect(calls).toHaveLength(1);
    expect(reserve.requestType.decode(calls[0]?.bytes ?? new Uint8Array())).toEqual({
      skus: ['a', 'b'],
      quantity: '9007199254740993',
    });
    expect(calls[0]?.metadata).toEqual({
      'x-tenant': 'acme',
      'x-both': 'step',
      'x-request-id': 'r1',
      traceparent: expect.any(String),
    });
    expect(emitted).toEqual([['call.completed', { method: 'Reserve', code: 'OK', duration: expect.any(Number) }]]);
  });

  it('sends the empty message without a body', async () => {
    const port = await serve(() => reservation('r-2'));
    await connector({ address: `localhost:${String(port)}` }).do({ method: 'Reserve' });
    expect(reserve.requestType.decode(calls[0]?.bytes ?? new Uint8Array())).toEqual({ skus: [], quantity: '0' });
  });

  it("carries the trace on in the metadata, in place of a step's own, and records a client span named for the connector as the script reaches it, and its duration", async () => {
    const port = await serve(() => reservation('r-3'));
    const made_ = connector({ address: `localhost:${String(port)}` });
    await telemetry
      .handle('ConnectorStep', 'reserve')
      .span('ConnectorStep(reserve)', {}, () => made_.do({ method: 'Reserve', metadata: { traceparent: 'mine' } }));

    const traceparent = calls[0]?.metadata.traceparent;
    expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    const [step, span] = telemetry.spans;
    expect(span).toMatchObject({
      name: 'GrpcConnector(@inventory)',
      kind: 'client',
      parentSpanId: step?.spanId,
      attributes: {
        'tessere.component.type': 'GrpcConnector',
        'tessere.component.id': 'inventory',
        'tessere.block.type': 'GrpcConnector',
        'tessere.block.id': 'inventory',
        'code.file.path': 'shop.tess',
        'code.line.number': 7,
        'rpc.system': 'grpc',
        'rpc.service': 'stock.v1.Inventory',
        'rpc.method': 'Reserve',
        'rpc.grpc.status_code': 0,
        'server.address': 'localhost',
        'server.port': port,
      },
      failure: undefined,
    });
    expect(traceparent).toContain(span?.spanId);
    expect(telemetry.measurements).toEqual([
      expect.objectContaining({
        instrument: 'rpc.client.call.duration',
        attributes: expect.objectContaining({ 'rpc.method': 'Reserve', 'rpc.grpc.status_code': 0 }),
      }),
    ]);
  });

  it('records no telemetry while it is off', async () => {
    // Handles that are off still record what they are asked for.
    telemetry = new RecordingTelemetry(false);
    const port = await serve(() => reservation('r-4'));
    const response = await connector({ address: `localhost:${String(port)}` }).do({ method: 'Reserve' });

    expect(response).toMatchObject({ code: 'OK', body: { reservationId: 'r-4' } });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('gives a status other than OK as the answer, with its message and trailers, and fails only the span', async () => {
    const port = await serve(() => ({
      status: 'FAILED_PRECONDITION',
      message: 'Out of stock',
      metadata: [['x-restock', '2026-12-09']],
    }));

    const response = await connector({ address: `localhost:${String(port)}` }).do({ method: 'Reserve' });

    expect(response).toEqual({
      code: 'FAILED_PRECONDITION',
      message: 'Out of stock',
      body: null,
      metadata: { 'x-restock': '2026-12-09' },
    });
    expect(emitted).toEqual([
      ['call.completed', { method: 'Reserve', code: 'FAILED_PRECONDITION', duration: expect.any(Number) }],
    ]);
    // As OpenTelemetry's conventions for RPC say: a client's span fails for every status but OK.
    expect(telemetry.spans[0]).toMatchObject({
      attributes: { 'rpc.grpc.status_code': 9 },
      failure: { type: 'FAILED_PRECONDITION' },
    });
    expect(telemetry.measurements[0]?.attributes).toMatchObject({ 'error.type': 'FAILED_PRECONDITION' });
  });

  it.each(['NOT_FOUND', 'PERMISSION_DENIED', 'UNIMPLEMENTED', 'UNKNOWN', 'INTERNAL'] as const)(
    'gives %s as the answer, without trying the call again',
    async (status) => {
      const port = await serve(() => ({ status, message: 'No' }));
      const made_ = connector({ address: `localhost:${String(port)}`, retryDelay: 1 });
      expect(await made_.do({ method: 'Lookup' })).toEqual({ code: status, message: 'No', body: null, metadata: {} });
      expect(calls).toHaveLength(1);
    },
  );

  it.each(['DEADLINE_EXCEEDED', 'CANCELLED'] as const)(
    'fails for %s, which a call that got no answer ends with, from the server too, and reports it',
    async (status) => {
      const port = await serve(() => ({ status, message: 'Gave up' }));
      const failure = connector({ address: `localhost:${String(port)}` }).do({ method: 'Reserve' });

      await expect(failure).rejects.toBeInstanceOf(GrpcError);
      await expect(failure).rejects.toMatchObject({
        code: `GRPC_${status}`,
        status,
        message: `GrpcConnector 'inventory': stock.v1.Inventory/Reserve ended with ${status}: Gave up`,
      });
      expect(emitted).toEqual([
        [
          'call.failed',
          {
            method: 'Reserve',
            code: `GRPC_${status}`,
            status,
            error: `GrpcConnector 'inventory': stock.v1.Inventory/Reserve ended with ${status}: Gave up`,
            duration: expect.any(Number),
          },
        ],
      ]);
    },
  );

  it("fails with GRPC_DEADLINE_EXCEEDED for a call longer than its timeout, or the step's", async () => {
    const port = await serve(() => new Promise(() => undefined));
    const made_ = connector({ address: `localhost:${String(port)}`, timeout: 60_000 });
    await expect(made_.do({ method: 'Reserve', timeout: 100 })).rejects.toMatchObject({
      code: 'GRPC_DEADLINE_EXCEEDED',
    });
    const quick = connector({ address: `localhost:${String(port)}`, timeout: 100 });
    await expect(quick.do({ method: 'Reserve' })).rejects.toMatchObject({ code: 'GRPC_DEADLINE_EXCEEDED' });
  });

  it('tries a method marked safe to repeat again after UNAVAILABLE, and says how many times it called', async () => {
    let answered = 0;
    const port = await serve(() => {
      answered += 1;
      return answered < 3 ? { status: 'UNAVAILABLE', message: 'Busy' } : reservation('r-4');
    });
    const made_ = connector({ address: `localhost:${String(port)}`, retryDelay: 1 });
    expect(await made_.do({ method: 'Lookup' })).toMatchObject({ body: { reservationId: 'r-4' } });
    expect(answered).toBe(3);
    expect(emitted).toEqual([['call.completed', expect.objectContaining({ attempts: 3 })]]);
    expect(telemetry.spans.map((span) => [span.name, span.attributes['tessere.attempt']])).toEqual([
      ['GrpcConnector(@inventory)', undefined],
      ['GrpcConnector(@inventory)', 2],
      ['GrpcConnector(@inventory)', 3],
    ]);
  });

  it('gives up after retryCount retries, and never tries again a method that is not marked', async () => {
    const port = await serve(() => ({ status: 'UNAVAILABLE', message: 'Busy' }));
    const made_ = connector({ address: `localhost:${String(port)}`, retryDelay: 1, retryCount: 1 });
    await expect(made_.do({ method: 'Lookup' })).rejects.toMatchObject({ code: 'GRPC_UNAVAILABLE' });
    expect(calls).toHaveLength(2);
    calls = [];
    await expect(made_.do({ method: 'Reserve' })).rejects.toMatchObject({ code: 'GRPC_UNAVAILABLE' });
    expect(calls).toHaveLength(1);
  });

  it('reaches a server that went away, and is back before the last retry', async () => {
    const { port, goAway } = await serveBehindGate(() => reservation('r-6'));
    const made_ = connector({ address: `127.0.0.1:${String(port)}` });
    await made_.do({ method: 'Lookup' });
    goAway(1);
    expect(await made_.do({ method: 'Lookup' })).toMatchObject({ body: { reservationId: 'r-6' } });
  });

  it('waits for the connection before the last retry, when the server refused several in a row', async () => {
    // The longest waits between connections: it makes them after 0, 150, 438
    // and 991 ms, and the last retry comes after 600.
    jest.spyOn(Math, 'random').mockReturnValue(0.999);
    const { port, goAway } = await serveBehindGate(() => reservation('r-7'));
    goAway(3);
    const made_ = connector({ address: `127.0.0.1:${String(port)}` });
    expect(await made_.do({ method: 'Lookup' })).toMatchObject({ body: { reservationId: 'r-7' } });
    expect(emitted).toEqual([['call.completed', expect.objectContaining({ attempts: 3 })]]);
  });

  it('fails with GRPC_UNAVAILABLE when the server stays away', async () => {
    const { port, goAway } = await serveBehindGate(() => reservation('never'));
    goAway(Infinity);
    const made_ = connector({ address: `127.0.0.1:${String(port)}`, retryDelay: 1 });
    await expect(made_.do({ method: 'Lookup' })).rejects.toMatchObject({ code: 'GRPC_UNAVAILABLE' });
    expect(telemetry.spans).toHaveLength(3);
    expect(calls).toEqual([]);
  });

  it.each([
    [{}, 'the request has no method'],
    [{ method: 'Nope' }, "stock.v1.Inventory has no method 'Nope'. It has Reserve, Lookup, Watch"],
    [{ method: 'Watch' }, "stock.v1.Inventory/Watch is a server-streaming method, which the connector can't call yet"],
    [{ method: 'Reserve', body: { skus: 'a' } }, 'body.skus must be a list, not a text'],
    [{ method: 'Reserve', body: { sku: ['a'] } }, "body.sku isn't a field of stock.v1.ReserveRequest"],
    [{ method: 'Reserve', metadata: { 'a b': 'x' } }, 'metadata.a b: a name of metadata is letters'],
    [{ method: 'Reserve', timeout: 0 }, 'timeout must be a whole number, 1 or more'],
  ])('refuses %j before anything is sent', async (request, message) => {
    const port = await serve(() => reservation('never'));
    const failure = connector({ address: `localhost:${String(port)}` }).do(request as never);
    await expect(failure).rejects.toMatchObject({ code: 'GRPC_INVALID_REQUEST' });
    await expect(failure).rejects.toThrow(message);
    expect(calls).toEqual([]);
    expect(emitted).toEqual([['call.failed', expect.objectContaining({ code: 'GRPC_INVALID_REQUEST' })]]);
    expect(telemetry.spans).toEqual([]);
  });

  it("fails with GRPC_INVALID_RESPONSE for a response that isn't the method's type", async () => {
    const port = await serve(() => ({ status: 'OK', body: new Uint8Array([0xff, 0xff]) }));
    await expect(connector({ address: `localhost:${String(port)}` }).do({ method: 'Reserve' })).rejects.toMatchObject({
      code: 'GRPC_INVALID_RESPONSE',
    });
  });

  it('connects when the service starts with verify, and fails when it cannot', async () => {
    const port = await serve(() => reservation('r-5'));
    await connector({ address: `localhost:${String(port)}`, verify: true }).connect();
    await connector({ address: 'localhost:1' }).connect();
    await expect(connector({ address: 'localhost:1', verify: true, timeout: 200 }).connect()).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });
  });

  it("connects with TLS, checking the server's certificate against tlsCa, and shows its own", async () => {
    const port = await serve(() => reservation('r-tls'), {
      tlsCert: SERVER_CERT,
      tlsKey: SERVER_KEY,
      tlsCa: CA,
      requireClientCert: true,
    });
    const options = { address: `127.0.0.1:${String(port)}`, tls: true, tlsCa: CA, serverName: 'localhost' };
    const made_ = connector({ ...options, tlsCert: CLIENT_CERT, tlsKey: CLIENT_KEY });
    expect(await made_.do({ method: 'Reserve' })).toMatchObject({ body: { reservationId: 'r-tls' } });
    await expect(connector(options).do({ method: 'Reserve' })).rejects.toMatchObject({ code: 'GRPC_UNAVAILABLE' });
    await expect(connector({ ...options, tlsCa: undefined }).do({ method: 'Reserve' })).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });
  });

  it('cancels the calls still going when it closes', async () => {
    const port = await serve(() => new Promise(() => undefined));
    const made_ = connector({ address: `localhost:${String(port)}` });
    const pending = made_.do({ method: 'Reserve' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await made_.close();
    await expect(pending).rejects.toMatchObject({ code: 'GRPC_CANCELLED' });
  });
});

describe('capture of calls (OBS-012, OBS-014)', () => {
  // The operator names credential metadata too, which is never captured.
  const HEADERS = ['x-request-id', 'trace-bin', 'x-served-by', 'x-restock', 'authorization', 'x-api-key'];

  const RESERVE = {
    method: 'Reserve',
    body: { skus: ['sku-7'], quantity: 2 },
    metadata: { 'x-request-id': 'call-1', 'trace-bin': Buffer.from('ab').toString('base64'), 'x-api-key': 'k3y' },
  };

  it('captures what each attempt sent and got back, the metadata by name, and never a credential', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always', headers: HEADERS });
    const port = await serve(() => ({ ...reservation('r-1'), metadata: [['x-served-by', 'stock-1']] }));
    await connector({ address: `localhost:${String(port)}`, metadata: { authorization: 'Bearer t0k3n' } }).do(RESERVE);

    const [span] = telemetry.spans;
    expect(span?.attributes).toEqual(
      expect.objectContaining({
        'rpc.grpc.request.metadata.x-request-id': ['call-1'],
        'rpc.grpc.request.metadata.trace-bin': ['YWI='],
        'tessere.rpc.request.body': '{"skus":["sku-7"],"quantity":2}',
        'rpc.grpc.response.metadata.x-served-by': ['stock-1'],
        'tessere.rpc.response.body': '{"reservationId":"r-1","expiresAt":"2026-12-02T10:00:00Z"}',
      }),
    );
    const names = Object.keys(span?.attributes ?? {});
    expect(names.filter((name) => /authorization|api-key/.test(name))).toEqual([]);
    expect(JSON.stringify(span?.attributes)).not.toMatch(/t0k3n|k3y/);
    expect(span?.captured.map(({ kind }) => kind)).toEqual(['calls']);
  });

  it("captures under 'failed' only on an attempt that failed, with the status's message and trailers", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], headers: HEADERS });
    let answer: ServerAnswer = reservation('r-2');
    const port = await serve(() => answer);
    const made_ = connector({ address: `localhost:${String(port)}` });
    await made_.do(RESERVE);
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);

    answer = { status: 'FAILED_PRECONDITION', message: 'Out of stock', metadata: [['x-restock', '2026-12-09']] };
    await made_.do(RESERVE);

    const [succeeded, failed] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['tessere.rpc.request.body']);
    expect(failed?.attributes).toEqual(
      expect.objectContaining({
        'tessere.rpc.request.body': '{"skus":["sku-7"],"quantity":2}',
        'rpc.grpc.response.metadata.x-restock': ['2026-12-09'],
        'tessere.rpc.status_message': 'Out of stock',
      }),
    );
    expect(failed?.attributes).not.toHaveProperty(['tessere.rpc.response.body']);
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    const port = await serve(() => reservation('r-3'));
    telemetry = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await connector({ address: `localhost:${String(port)}` }).do(RESERVE);
    expect(telemetry.captureCalls).toBe(0);
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty(['tessere.rpc.request.body']);

    telemetry = new RecordingTelemetry(false, { capture: 'all', when: 'always', headers: HEADERS });
    await connector({ address: `localhost:${String(port)}` }).do(RESERVE);
    expect(telemetry.captureCalls).toBe(0);
    expect(telemetry.capturesBuilt).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });

  it('captures the causes of the error a call that got no answer failed with', async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    await expect(connector({ address: 'localhost:1', retryCount: 0 }).do(RESERVE)).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });

    expect(telemetry.spans[0]?.attributes['tessere.error.causes']).toEqual([expect.any(String)]);
  });

  it("captures the size of a response message it can't read", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
    const port = await serve(() => ({ status: 'OK', body: Uint8Array.from([0x0a, 0xff]) }));
    await expect(connector({ address: `localhost:${String(port)}` }).do(RESERVE)).rejects.toMatchObject({
      code: 'GRPC_INVALID_RESPONSE',
    });

    expect(telemetry.spans[0]?.attributes['tessere.rpc.response.body']).toBe('‹binary 2 bytes›');
  });
});
