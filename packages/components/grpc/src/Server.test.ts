import { connect as netConnect } from 'node:net';
import type { Socket } from 'node:net';
import type { Grpc } from './Libraries';
import { grpc } from './Libraries';
import { readMetadata } from './Metadata';
import { loadProtos } from './Protos';
import type { GrpcMethod } from './Protos';
import type { ServerAnswer, ServerCall } from './Server';
import { GrpcServer, checkServerTls } from './Server';

// The server's tests call it with grpc-js's own client, over a port of the
// test's own (NFR-017), so that what it sends is what any client gets.

// A test authority, and a server's certificate for localhost and a client's,
// that it signed, valid until 2126.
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
package test.v1;

message Req { string name = 1; }
message Res { string greeting = 1; }

service Greeter {
  rpc Greet(Req) returns (Res);
  rpc Watch(Req) returns (stream Res);
  rpc Upload(stream Req) returns (Res);
  rpc Chat(stream Req) returns (stream Res);
}
`;

const schema = loadProtos(PROTO, 'The test');
const greeter = schema.service('test.v1.Greeter', 'The test');
const methods = [...greeter.methods.values()];
const greet = schema.method('test.v1.Greeter/Greet', 'The test');

const passBytes = { serialize: (value: Uint8Array) => Buffer.from(value), deserialize: (value: Buffer) => value };

type Reply = { error: Grpc.ServiceError | null; bytes?: Buffer; headers?: Grpc.Metadata; status?: Grpc.StatusObject };

// Calls a unary method with grpc-js's client.
function call(
  client: Grpc.Client,
  method: GrpcMethod,
  bytes: Uint8Array,
  metadata = new grpc.Metadata(),
  options: Grpc.CallOptions = {},
): Promise<Reply> {
  return new Promise((resolve) => {
    let headers: Grpc.Metadata | undefined;
    let result: Pick<Reply, 'error' | 'bytes'> | undefined;
    const done = (status: Grpc.StatusObject): void => {
      resolve({ ...(result ?? { error: null }), ...(headers === undefined ? {} : { headers }), status });
    };
    const request = client.makeUnaryRequest(
      method.path,
      passBytes.serialize,
      passBytes.deserialize,
      bytes,
      metadata,
      options,
      (error, response) => {
        result = { error, ...(response === undefined ? {} : { bytes: response }) };
      },
    );
    request.on('metadata', (received: Grpc.Metadata) => {
      headers = received;
    });
    request.on('status', done);
  });
}

describe('GrpcServer', () => {
  let server: GrpcServer | undefined;
  let client: Grpc.Client | undefined;

  afterEach(async () => {
    client?.close();
    client = undefined;
    await server?.shutdown(100);
    server = undefined;
  });

  async function serve(
    handler: (call: ServerCall) => ServerAnswer | Promise<ServerAnswer>,
    options: { tls?: Parameters<typeof checkServerTls>[0]; maxMessageSize?: number } = {},
  ): Promise<number> {
    server = new GrpcServer({ what: 'The test', ...options });
    server.serve(methods, () => async (call) => handler(call));
    return server.listen('127.0.0.1', 0);
  }

  function connect(port: number, credentials = grpc.credentials.createInsecure()): Grpc.Client {
    client = new grpc.Client(`localhost:${String(port)}`, credentials);
    return client;
  }

  it('gives a unary call to its handler, with its bytes and metadata, and sends the answer, with its headers', async () => {
    const calls: ServerCall[] = [];
    const port = await serve((received) => {
      calls.push(received);
      return {
        status: 'OK',
        body: greet.responseType.encode({ greeting: 'Hello' }),
        metadata: [['x-served-by', 'test']],
      } satisfies ServerAnswer;
    });
    const metadata = new grpc.Metadata();
    metadata.add('x-request-id', 'r1');
    const reply = await call(connect(port), greet, greet.requestType.encode({ name: 'Ann' }), metadata);

    expect(reply.error).toBeNull();
    expect(greet.responseType.decode(reply.bytes ?? new Uint8Array())).toEqual({ greeting: 'Hello' });
    expect(reply.headers?.get('x-served-by')).toEqual(['test']);
    expect(calls).toHaveLength(1);
    const [received] = calls;
    expect(received?.method).toBe(greet);
    expect(greet.requestType.decode(received?.bytes ?? new Uint8Array())).toEqual({ name: 'Ann' });
    expect(received?.metadata).toEqual({ 'x-request-id': 'r1' });
    expect(received?.signal.aborted).toBe(false);
    expect(received?.arrivedAt).toBeLessThanOrEqual(performance.timeOrigin + performance.now());
  });

  // Node's HTTP/2 joins a text name's values, and grpc-js splits a binary
  // name's, both ways.
  it('gives a name sent twice as one text, its values joined, and a binary one as a list, both ways', async () => {
    const calls: ServerCall[] = [];
    const port = await serve((received) => {
      calls.push(received);
      return {
        status: 'OK',
        metadata: [
          ['x-out', 'c'],
          ['x-out', 'd'],
          ['out-bin', Buffer.from([3])],
          ['out-bin', Buffer.from([4])],
        ],
      } satisfies ServerAnswer;
    });
    const metadata = new grpc.Metadata();
    metadata.add('x-tag', 'a');
    metadata.add('x-tag', 'b');
    metadata.add('trace-bin', Buffer.from([1]));
    metadata.add('trace-bin', Buffer.from([2]));
    const reply = await call(connect(port), greet, new Uint8Array(), metadata);

    expect(reply.error).toBeNull();
    expect(calls[0]?.metadata).toEqual({ 'x-tag': 'a, b', 'trace-bin': ['AQ==', 'Ag=='] });
    expect(readMetadata(reply.headers)).toEqual({ 'x-out': 'c, d', 'out-bin': ['Aw==', 'BA=='] });
  });

  it('sends the empty message for an OK without a body', async () => {
    const port = await serve(() => ({ status: 'OK' }));
    const reply = await call(connect(port), greet, new Uint8Array());
    expect(reply.error).toBeNull();
    expect(reply.bytes?.length).toBe(0);
  });

  it('sends another status with its message, and its metadata as trailers', async () => {
    const port = await serve(() => ({
      status: 'NOT_FOUND',
      message: 'No such greeting',
      metadata: [['x-reason', 'unknown-name']],
    }));
    const reply = await call(connect(port), greet, new Uint8Array());
    expect(reply.error).toMatchObject({ code: grpc.status.NOT_FOUND, details: 'No such greeting' });
    expect(reply.status?.metadata.get('x-reason')).toEqual(['unknown-name']);
  });

  it('answers INTERNAL, saying nothing more, when its handler throws', async () => {
    const port = await serve(() => {
      throw new Error('The secret is 42');
    });
    const reply = await call(connect(port), greet, new Uint8Array());
    expect(reply.error).toMatchObject({ code: grpc.status.INTERNAL, details: 'Internal error' });
  });

  it("aborts a call's signal when its deadline passes before it is answered, and sends nothing then", async () => {
    let signal: AbortSignal | undefined;
    let answer: (value: ServerAnswer) => void = () => undefined;
    const port = await serve(
      (received) =>
        new Promise((resolve) => {
          signal = received.signal;
          answer = resolve;
        }),
    );
    const reply = await call(connect(port), greet, new Uint8Array(), undefined, { deadline: Date.now() + 100 });
    expect(reply.error?.code).toBe(grpc.status.DEADLINE_EXCEEDED);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(signal?.aborted).toBe(true);
    answer({ status: 'OK' });
  });

  it.each([
    ['Watch', 'server-streaming'],
    ['Upload', 'client-streaming'],
    ['Chat', 'bidi-streaming'],
  ])('answers %s, a %s method, with the status its handler gives', async (name) => {
    const method = schema.method(`test.v1.Greeter/${name}`, 'The test');
    const kinds: string[] = [];
    const port = await serve((received) => {
      kinds.push(received.method.kind);
      return { status: 'UNIMPLEMENTED', message: 'Not here' };
    });
    const status = await new Promise<Grpc.StatusObject>((resolve) => {
      const stub = connect(port);
      const options = { deadline: Date.now() + 2000 };
      if (method.kind === 'server-streaming') {
        const stream = stub.makeServerStreamRequest(
          method.path,
          passBytes.serialize,
          passBytes.deserialize,
          new Uint8Array(),
          new grpc.Metadata(),
          options,
        );
        stream.on('error', () => undefined);
        stream.on('status', resolve);
      } else if (method.kind === 'client-streaming') {
        const stream = stub.makeClientStreamRequest(
          method.path,
          passBytes.serialize,
          passBytes.deserialize,
          new grpc.Metadata(),
          options,
          () => undefined,
        );
        stream.on('status', resolve);
        stream.end();
      } else {
        const stream = stub.makeBidiStreamRequest(
          method.path,
          passBytes.serialize,
          passBytes.deserialize,
          new grpc.Metadata(),
          options,
        );
        stream.on('error', () => undefined);
        stream.on('status', resolve);
        stream.end();
      }
    });
    expect(status).toMatchObject({ code: grpc.status.UNIMPLEMENTED, details: 'Not here' });
    expect(kinds).toEqual([method.kind]);
  });

  it('refuses a request message larger than maxMessageSize', async () => {
    const port = await serve(() => ({ status: 'OK' }), { maxMessageSize: 10 });
    const reply = await call(connect(port), greet, greet.requestType.encode({ name: 'x'.repeat(100) }));
    expect(reply.error?.code).toBe(grpc.status.RESOURCE_EXHAUSTED);
  });

  it('serves TLS, which a client that trusts its authority reaches', async () => {
    const port = await serve(() => ({ status: 'OK' }), { tls: { tlsCert: SERVER_CERT, tlsKey: SERVER_KEY } });
    const reply = await call(connect(port, grpc.credentials.createSsl(Buffer.from(CA))), greet, new Uint8Array());
    expect(reply.error).toBeNull();
  });

  it('requires a client certificate that its authority signed, with requireClientCert', async () => {
    const port = await serve(() => ({ status: 'OK' }), {
      tls: { tlsCert: SERVER_CERT, tlsKey: SERVER_KEY, tlsCa: CA, requireClientCert: true },
    });
    const withCert = grpc.credentials.createSsl(Buffer.from(CA), Buffer.from(CLIENT_KEY), Buffer.from(CLIENT_CERT));
    expect((await call(connect(port, withCert), greet, new Uint8Array())).error).toBeNull();
    client?.close();
    const without = await call(
      connect(port, grpc.credentials.createSsl(Buffer.from(CA))),
      greet,
      new Uint8Array(),
      undefined,
      {
        deadline: Date.now() + 2000,
      },
    );
    expect(without.error?.code).toBe(grpc.status.UNAVAILABLE);
  });

  it('serves the health service: SERVING once told, NOT_FOUND for a service it does not know, and NOT_SERVING when it shuts down', async () => {
    server = new GrpcServer({ what: 'The test' });
    server.serve(methods, () => () => Promise.resolve({ status: 'OK' }));
    const health = server.serveHealth(['test.v1.Greeter']);
    const port = await server.listen('127.0.0.1', 0);
    const healthSchema = loadProtos(
      `syntax = "proto3"; package grpc.health.v1;
       message HealthCheckRequest { string service = 1; }
       message HealthCheckResponse { enum ServingStatus { UNKNOWN = 0; SERVING = 1; NOT_SERVING = 2; SERVICE_UNKNOWN = 3; } ServingStatus status = 1; }
       service Health { rpc Check(HealthCheckRequest) returns (HealthCheckResponse); rpc Watch(HealthCheckRequest) returns (stream HealthCheckResponse); }`,
      'The test',
    );
    const check = healthSchema.method('grpc.health.v1.Health/Check', 'The test');
    const watch = healthSchema.method('grpc.health.v1.Health/Watch', 'The test');
    const stub = connect(port);
    const ask = async (service: string): Promise<unknown> => {
      const reply = await call(stub, check, check.requestType.encode({ service }));
      return reply.error === null
        ? (check.responseType.decode(reply.bytes ?? new Uint8Array()) as { status: string }).status
        : reply.error.code;
    };

    expect(await ask('')).toBe('NOT_SERVING');
    const watched: unknown[] = [];
    const stream = stub.makeServerStreamRequest(
      watch.path,
      passBytes.serialize,
      passBytes.deserialize,
      watch.requestType.encode({ service: 'test.v1.Greeter' }),
      new grpc.Metadata(),
      {},
    );
    const ended = new Promise((resolve) => stream.on('status', resolve));
    stream.on('data', (bytes: Buffer) => watched.push((watch.responseType.decode(bytes) as { status: string }).status));
    stream.on('error', () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    health.set(true);
    expect(await ask('')).toBe('SERVING');
    expect(await ask('test.v1.Greeter')).toBe('SERVING');
    expect(await ask('test.v1.Nope')).toBe(grpc.status.NOT_FOUND);

    const unknown = stub.makeServerStreamRequest(
      watch.path,
      passBytes.serialize,
      passBytes.deserialize,
      watch.requestType.encode({ service: 'nope' }),
      new grpc.Metadata(),
      {},
    );
    unknown.on('error', () => undefined);
    const first = await new Promise((resolve) =>
      unknown.on('data', (bytes: Buffer) => {
        resolve((watch.responseType.decode(bytes) as { status: string }).status);
      }),
    );
    unknown.cancel();
    expect(first).toBe('SERVICE_UNKNOWN');

    await server.shutdown(1000);
    server = undefined;
    await ended;
    expect(watched).toEqual(['NOT_SERVING', 'SERVING', 'NOT_SERVING']);
  });

  it('serves reflection, which lists the services it describes', async () => {
    server = new GrpcServer({ what: 'The test' });
    server.serve(methods, () => () => Promise.resolve({ status: 'OK' }));
    server.serveReflection(schema, ['test.v1.Greeter']);
    const port = await server.listen('127.0.0.1', 0);
    const reflectionSchema = loadProtos(
      `syntax = "proto3"; package grpc.reflection.v1;
       message ServerReflectionRequest { string host = 1; oneof message_request { string list_services = 7; } }
       message ServiceResponse { string name = 1; }
       message ListServiceResponse { repeated ServiceResponse service = 1; }
       message ServerReflectionResponse { string valid_host = 1; oneof message_response { ListServiceResponse list_services_response = 6; } }
       service ServerReflection { rpc ServerReflectionInfo(stream ServerReflectionRequest) returns (stream ServerReflectionResponse); }`,
      'The test',
    );
    const info = reflectionSchema.method('grpc.reflection.v1.ServerReflection/ServerReflectionInfo', 'The test');
    const stream = connect(port).makeBidiStreamRequest(
      info.path,
      passBytes.serialize,
      passBytes.deserialize,
      new grpc.Metadata(),
      {},
    );
    const response = new Promise((resolve) =>
      stream.on('data', (bytes: Buffer) => {
        resolve(info.responseType.decode(bytes));
      }),
    );
    stream.on('error', () => undefined);
    stream.write(info.requestType.encode({ listServices: '*' }));
    expect(await response).toMatchObject({ listServicesResponse: { service: [{ name: 'test.v1.Greeter' }] } });
    stream.end();
  });

  it("can't listen on a port that is taken, and says so", async () => {
    const port = await serve(() => ({ status: 'OK' }));
    const other = new GrpcServer({ what: 'The other' });
    other.serve(methods, () => () => Promise.resolve({ status: 'OK' }));
    await expect(other.listen('127.0.0.1', port)).rejects.toThrow(
      `The other can't listen on 127.0.0.1:${String(port)}`,
    );
  });

  it('lets a call in progress finish when it shuts down, and cancels it after the drain timeout', async () => {
    let answer: (value: ServerAnswer) => void = () => undefined;
    const port = await serve(() => new Promise((resolve) => (answer = resolve)));
    const pending = call(connect(port), greet, new Uint8Array());
    await new Promise((resolve) => setTimeout(resolve, 50));
    const shutdown = server?.shutdown(5000);
    answer({ status: 'OK' });
    expect((await pending).error).toBeNull();
    expect(await shutdown).toBe(true);

    server = undefined;
    const late = await serve(() => new Promise(() => undefined));
    const cancelled = call(connect(late), greet, new Uint8Array());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await (server as GrpcServer | undefined)?.shutdown(50)).toBe(false);
    expect((await cancelled).error?.code).toBe(grpc.status.CANCELLED);
    server = undefined;
  });
});

describe('GrpcServer shutting down', () => {
  const servers: GrpcServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.shutdown(0)));
  });

  async function serving(): Promise<{ server: GrpcServer; port: number }> {
    const server = new GrpcServer({ what: 'The test' });
    server.serve(methods, () => () => Promise.resolve({ status: 'OK' }));
    servers.push(server);
    return { server, port: await server.listen('127.0.0.1', 0) };
  }

  // A connection of plain TCP, which sends what it is given, and tells when
  // it closes, which it learns only once it reads what the server sent.
  async function opened(
    port: number,
    sent?: string,
    reading = true,
  ): Promise<{ socket: Socket; closed: Promise<unknown> }> {
    const socket = netConnect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    if (reading) {
      socket.resume();
    }
    const closed = new Promise((resolve) => socket.once('close', resolve));
    await new Promise((resolve) => socket.once('connect', resolve));
    if (sent !== undefined) {
      socket.write(sent);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { socket, closed };
  }

  it('closes a connection that has sent nothing at once, rather than wait for it', async () => {
    const { server, port } = await serving();
    // A gRPC client's, idle after its call, and one that has sent nothing and
    // reads nothing, whose session grpc-js can't close, which held the
    // process even after the drain timeout.
    const client = new grpc.Client(`127.0.0.1:${String(port)}`, grpc.credentials.createInsecure());
    expect((await call(client, greet, new Uint8Array())).error).toBeNull();
    const { socket, closed } = await opened(port, undefined, false);
    const shutdown = server.shutdown(60_000);
    const draining = new Promise((resolve) => setTimeout(resolve, 2_000, 'still draining').unref());
    expect(await Promise.race([shutdown, draining])).toBe(true);
    socket.resume();
    await closed;
    client.close();
  });

  it('closes every connection after the drain timeout, such as one that sent part of the preface', async () => {
    const { server, port } = await serving();
    // It reads nothing, so that its session can't close: only the shutdown
    // closes its connection.
    const { socket, closed } = await opened(port, 'PRI * HTTP/2.0\r\n', false);
    expect(await server.shutdown(50)).toBe(false);
    socket.resume();
    await closed;
  });
});

describe('checkServerTls', () => {
  it.each([
    [{ tlsCert: 'x' }, 'The test: tlsCert and tlsKey go together, to serve TLS'],
    [
      { tlsCa: 'x' },
      'The test: tlsCa and requireClientCert need tlsCert and tlsKey, since client certificates need TLS',
    ],
    [
      { tlsCert: 'x', tlsKey: 'y', requireClientCert: true },
      'The test: requireClientCert needs tlsCa, the authority whose client certificates it takes',
    ],
  ])('refuses %j', (tls, message) => {
    expect(() => {
      checkServerTls(tls, 'The test');
    }).toThrow(message);
  });

  it('takes none, or a certificate and its key', () => {
    checkServerTls(undefined, 'The test');
    checkServerTls({ tlsCert: 'x', tlsKey: 'y', tlsCa: 'z', requireClientCert: true }, 'The test');
  });
});
