import net from 'node:net';
import { jest } from '@jest/globals';
import { GrpcClient, checkClientTls } from './Client';
import { GrpcError } from './Errors';
import type { Grpc } from './Libraries';
import { grpc } from './Libraries';
import { loadProtos } from './Protos';

// The client's tests call a server of grpc-js's own, on a port of the
// test's own (NFR-017), which answers as each test says.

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
service Greeter { rpc Greet(Req) returns (Res); }
`;

const greet = loadProtos(PROTO, 'The test').method('test.v1.Greeter/Greet', 'The test');

type Handler = (call: Grpc.ServerUnaryCall<Buffer, Uint8Array>, callback: Grpc.sendUnaryData<Uint8Array>) => void;

describe('GrpcClient', () => {
  let server: Grpc.Server | undefined;
  let client: GrpcClient | undefined;

  afterEach(() => {
    client?.close();
    client = undefined;
    server?.forceShutdown();
    server = undefined;
  });

  async function serve(handler: Handler, credentials = grpc.ServerCredentials.createInsecure()): Promise<number> {
    const created = new grpc.Server();
    server = created;
    created.addService(
      {
        Greet: {
          path: greet.path,
          requestStream: false,
          responseStream: false,
          requestSerialize: (value: Uint8Array) => Buffer.from(value),
          requestDeserialize: (value: Buffer) => value,
          responseSerialize: (value: Uint8Array) => Buffer.from(value),
          responseDeserialize: (value: Buffer) => value,
        },
      },
      { Greet: handler },
    );
    return new Promise((resolve, reject) => {
      created.bindAsync('127.0.0.1:0', credentials, (error, port) => {
        if (error === null) {
          resolve(port);
        } else {
          reject(error);
        }
      });
    });
  }

  function connect(port: number, tls: ConstructorParameters<typeof GrpcClient>[0]['tls'] = { tls: false }): GrpcClient {
    client = new GrpcClient({ address: `localhost:${String(port)}`, what: 'The test', tls });
    return client;
  }

  it('sends the bytes and metadata of a call, and gives the response with its headers and trailers', async () => {
    const received: { name?: unknown; metadata?: Grpc.MetadataValue[] } = {};
    const port = await serve((call, callback) => {
      received.name = (greet.requestType.decode(call.request) as { name: string }).name;
      received.metadata = call.metadata.get('x-request-id');
      const headers = new grpc.Metadata();
      headers.add('x-header', 'h');
      headers.add('x-both', 'header');
      call.sendMetadata(headers);
      const trailers = new grpc.Metadata();
      trailers.add('x-trailer', 't');
      trailers.add('x-both', 'trailer');
      callback(null, greet.responseType.encode({ greeting: 'Hello' }), trailers);
    });
    const reply = await connect(port).call(
      greet,
      greet.requestType.encode({ name: 'Ann' }),
      [['x-request-id', 'r1']],
      2000,
    );
    expect(greet.responseType.decode(reply.bytes)).toEqual({ greeting: 'Hello' });
    expect(reply.metadata).toEqual({ 'x-header': 'h', 'x-trailer': 't', 'x-both': 'trailer' });
    expect(received).toEqual({ name: 'Ann', metadata: ['r1'] });
  });

  it('fails with the code of the status a call ended with, the server message, and the metadata', async () => {
    const port = await serve((call, callback) => {
      const headers = new grpc.Metadata();
      headers.add('x-header', 'h');
      call.sendMetadata(headers);
      const trailers = new grpc.Metadata();
      trailers.add('x-trailer', 't');
      callback({ code: grpc.status.NOT_FOUND, details: 'No such greeting', metadata: trailers });
    });
    const failure = connect(port).call(greet, new Uint8Array(), [], 2000);
    await expect(failure).rejects.toBeInstanceOf(GrpcError);
    await expect(failure).rejects.toMatchObject({
      code: 'GRPC_NOT_FOUND',
      status: 'NOT_FOUND',
      message: 'The test: test.v1.Greeter/Greet ended with NOT_FOUND: No such greeting',
      details: 'No such greeting',
      metadata: { 'x-header': 'h', 'x-trailer': 't' },
    });
  });

  it('fails with GRPC_DEADLINE_EXCEEDED for a call that takes longer than its timeout', async () => {
    const port = await serve(() => undefined);
    await expect(connect(port).call(greet, new Uint8Array(), [], 100)).rejects.toMatchObject({
      code: 'GRPC_DEADLINE_EXCEEDED',
      status: 'DEADLINE_EXCEEDED',
    });
  });

  it('fails with GRPC_UNAVAILABLE for a server it cannot reach', async () => {
    const port = await serve(() => undefined);
    server?.forceShutdown();
    server = undefined;
    await expect(connect(port).call(greet, new Uint8Array(), [], 2000)).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });
  });

  it('waits until it is connected, or fails with GRPC_UNAVAILABLE', async () => {
    const port = await serve(() => undefined);
    await connect(port).waitForReady(2000);
    client?.close();
    server?.forceShutdown();
    server = undefined;
    await expect(connect(port).waitForReady(200)).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
      message: expect.stringContaining(`The test can't connect to localhost:${String(port)} within 200 ms`) as string,
    });
  });

  it('stops waiting, and connecting, when it is closed', async () => {
    let connections = 0;
    const refusing = net.createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => refusing.listen(0, '127.0.0.1', resolve));
    try {
      const created = connect((refusing.address() as net.AddressInfo).port);
      const waiting = created.waitForReady(60_000);
      await new Promise((resolve) => refusing.once('connection', resolve));
      created.close();
      await expect(waiting).rejects.toMatchObject({
        code: 'GRPC_UNAVAILABLE',
        message: expect.stringContaining('The channel has been closed') as string,
      });
      expect(connections).toBe(1);
    } finally {
      refusing.close();
    }
  });

  it('connects again soon after a connection it could not make, and every 2 seconds or so in a long outage', async () => {
    // Five minutes of a fake clock, without a network: each connection is
    // refused at once. `net.connect` is the process's own, which other
    // connections call too: grpc-js keeps the subchannel of a closed client
    // of an earlier test, which may connect again once more on a timer of
    // the real clock, so the test takes only those to its own address, and
    // lets the others connect as they would.
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    const tried: number[] = [];
    const connect = net.connect;
    const connecting = jest.spyOn(net, 'connect').mockImplementation((...args: unknown[]) => {
      const [options] = args as [net.TcpNetConnectOpts | undefined];
      if (options?.host !== '127.0.0.1' || options.port !== 1) {
        return (connect as (...args: unknown[]) => net.Socket)(...args);
      }
      tried.push(Date.now());
      const socket = new net.Socket();
      process.nextTick(() => socket.destroy(new Error('connect ECONNREFUSED')));
      return socket;
    });
    try {
      client = new GrpcClient({ address: '127.0.0.1:1', what: 'The test', tls: { tls: false } });
      const waiting = client.waitForReady(300_000);
      const ended = expect(waiting).rejects.toMatchObject({ code: 'GRPC_UNAVAILABLE' });
      const start = Date.now();
      while (Date.now() < start + 300_000) {
        // The connection is tried, and refused, before the clock goes on.
        await new Promise((resolve) => setImmediate(resolve));
        jest.advanceTimersToNextTimer();
      }
      await ended;
      const waits = tried.slice(1).map((time, index) => time - (tried[index] ?? 0));
      expect(waits[0]).toBe(150);
      expect(Math.max(...waits)).toBeLessThanOrEqual(2_400);
      expect(Math.min(...waits.slice(10))).toBeGreaterThanOrEqual(1_600);
    } finally {
      connecting.mockRestore();
      jest.useRealTimers();
    }
  });

  it("checks the server's certificate against tlsCa, and fails for one it doesn't trust", async () => {
    const port = await serve(
      (_call, callback) => {
        callback(null, new Uint8Array());
      },
      grpc.ServerCredentials.createSsl(null, [
        { private_key: Buffer.from(SERVER_KEY), cert_chain: Buffer.from(SERVER_CERT) },
      ]),
    );
    await connect(port, { tlsCa: CA }).call(greet, new Uint8Array(), [], 2000);
    client?.close();
    await expect(connect(port, {}).call(greet, new Uint8Array(), [], 2000)).rejects.toMatchObject({
      code: 'GRPC_UNAVAILABLE',
    });
  });

  it('shows its certificate to a server that asks for one, and checks the name serverName gives', async () => {
    const port = await serve(
      (_call, callback) => {
        callback(null, new Uint8Array());
      },
      grpc.ServerCredentials.createSsl(
        Buffer.from(CA),
        [{ private_key: Buffer.from(SERVER_KEY), cert_chain: Buffer.from(SERVER_CERT) }],
        true,
      ),
    );
    client = new GrpcClient({
      address: `127.0.0.1:${String(port)}`,
      what: 'The test',
      tls: { tlsCa: CA, tlsCert: CLIENT_CERT, tlsKey: CLIENT_KEY, serverName: 'localhost' },
    });
    await client.call(greet, new Uint8Array(), [], 2000);
  });
});

describe('checkClientTls', () => {
  it.each([
    [
      { tls: false, tlsCa: 'x' },
      'The test: tlsCa, tlsCert, tlsKey and serverName are for TLS, which tls = false turns off',
    ],
    [{ tlsCert: 'x' }, 'The test: tlsCert and tlsKey go together, for a server that asks for a client certificate'],
  ])('refuses %j', (tls, message) => {
    expect(() => {
      checkClientTls(tls, 'The test');
    }).toThrow(message);
  });
});
