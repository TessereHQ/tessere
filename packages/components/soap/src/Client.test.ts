import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server as HttpServer, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BasicAuth, checkClientTls, SoapClient } from './Client';
import type { IHttpAuth, SoapClientOptions, SoapRequest } from './Client';
import { SoapError } from './Errors';
import { NS } from './Names';
import { passwordDigest } from './Processors';
import { SoapServer } from './Server';
import type { ISoapHandler, SoapCall, SoapReply, SoapServerOptions } from './Server';
import { readWsdl } from './Wsdl';
import type { Contract, Endpoint, SoapVersion } from './Wsdl';

// The client's tests call a SoapServer, and servers of plain node:http that
// answer as a test needs, on ports of the test's own (NFR-017).

// A test authority, and a server's certificate for localhost and 127.0.0.1
// and a client's, that it signed, valid until 2126.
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

function binding(name: string, soap: string): string {
  return `<wsdl:binding name="${name}" type="tns:Orders"><${soap}:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="PlaceOrder"><${soap}:operation soapAction="urn:PlaceOrder"/>
      <wsdl:input><${soap}:body use="literal" parts="parameters"/><${soap}:header message="tns:PlaceOrderIn" part="correlation" use="literal"/></wsdl:input>
      <wsdl:output><${soap}:body use="literal" parts="parameters"/><${soap}:header message="tns:PlaceOrderOut" part="correlation" use="literal"/></wsdl:output>
      <wsdl:fault name="OutOfStock"><${soap}:fault name="OutOfStock" use="literal"/></wsdl:fault>
    </wsdl:operation>
    <wsdl:operation name="Notify"><${soap}:operation soapAction="urn:Notify"/><wsdl:input><${soap}:body use="literal"/></wsdl:input></wsdl:operation>
  </wsdl:binding>`;
}

const ORDERS = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:tns="urn:orders" xmlns:xs="http://www.w3.org/2001/XMLSchema"
    targetNamespace="urn:orders">
  <wsdl:types><xs:schema targetNamespace="urn:orders" elementFormDefault="qualified">
    <xs:element name="PlaceOrder"><xs:complexType><xs:sequence>
      <xs:element name="sku" type="xs:string"/><xs:element name="quantity" type="xs:int"/>
    </xs:sequence></xs:complexType></xs:element>
    <xs:element name="PlaceOrderResponse"><xs:complexType><xs:sequence><xs:element name="orderId" type="xs:long"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Notify"><xs:complexType><xs:sequence><xs:element name="message" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="OutOfStock"><xs:complexType><xs:sequence><xs:element name="sku" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Correlation" type="xs:string"/>
  </xs:schema></wsdl:types>
  <wsdl:message name="PlaceOrderIn"><wsdl:part name="parameters" element="tns:PlaceOrder"/><wsdl:part name="correlation" element="tns:Correlation"/></wsdl:message>
  <wsdl:message name="PlaceOrderOut"><wsdl:part name="parameters" element="tns:PlaceOrderResponse"/><wsdl:part name="correlation" element="tns:Correlation"/></wsdl:message>
  <wsdl:message name="NotifyIn"><wsdl:part name="parameters" element="tns:Notify"/></wsdl:message>
  <wsdl:message name="OutOfStockFault"><wsdl:part name="detail" element="tns:OutOfStock"/></wsdl:message>
  <wsdl:portType name="Orders">
    <wsdl:operation name="PlaceOrder"><wsdl:input message="tns:PlaceOrderIn"/><wsdl:output message="tns:PlaceOrderOut"/>
      <wsdl:fault name="OutOfStock" message="tns:OutOfStockFault"/></wsdl:operation>
    <wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn"/></wsdl:operation>
  </wsdl:portType>
  ${binding('Soap11', 'soap')}
  ${binding('Soap12', 'soap12')}
  <wsdl:service name="OrderService">
    <wsdl:port name="Soap11" binding="tns:Soap11"><soap:address location="http://internal:9000/orders"/></wsdl:port>
    <wsdl:port name="Soap12" binding="tns:Soap12"><soap12:address location="http://internal:9000/orders"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

const contract: Contract = readWsdl([ORDERS]);
const WSA = 'http://www.w3.org/2005/08/addressing';
const ORDER: SoapRequest = {
  operation: 'PlaceOrder',
  body: { sku: 'A', quantity: 2 },
  headers: { Correlation: 'c-1' },
};
const ORDERED: SoapReply = { body: { orderId: '7' }, headers: { Correlation: 'c-1' } };

function endpointOf(version: SoapVersion): Endpoint {
  const endpoint = contract.service.endpoints.find((candidate) => candidate.version === version);
  if (endpoint === undefined) {
    throw new Error(`no endpoint of SOAP ${version}`);
  }
  return endpoint;
}

function envelope(version: SoapVersion, body: string, header = ''): string {
  const ns = version === '1.1' ? NS.soap11 : NS.soap12;
  return `<s:Envelope xmlns:s="${ns}">${header === '' ? '' : `<s:Header>${header}</s:Header>`}<s:Body>${body}</s:Body></s:Envelope>`;
}

const RESPONSE = '<PlaceOrderResponse xmlns="urn:orders"><orderId>7</orderId></PlaceOrderResponse>';

async function expectError(promise: Promise<unknown>, code: string, message?: string | RegExp): Promise<SoapError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(SoapError);
  const error = caught as SoapError;
  expect(error.code).toBe(code);
  if (message !== undefined) {
    expect(error.message).toMatch(message);
  }
  return error;
}

type Received = { readonly headers: IncomingHttpHeaders; readonly body: string };

const servers: HttpServer[] = [];
const soapServers: SoapServer[] = [];
const clients: SoapClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  await Promise.all(soapServers.splice(0).map((server) => server.stop()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

// A server of plain node:http, which answers each request as `answer` says, and keeps what it received.
async function rawServer(
  answer: (received: Received, response: ServerResponse, index: number) => void,
): Promise<{ port: number; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const entry = { headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
      received.push(entry);
      answer(entry, response, received.length - 1);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, received };
}

function answering(
  status: number,
  body: string,
  contentType = 'text/xml; charset=utf-8',
): (received: Received, response: ServerResponse) => void {
  return (_received, response) => {
    response.writeHead(status, { 'content-type': contentType });
    response.end(body);
  };
}

function replying(reply: SoapReply | ((call: SoapCall) => SoapReply)): ISoapHandler & { readonly calls: SoapCall[] } {
  const calls: SoapCall[] = [];
  return {
    calls,
    call: (call: SoapCall): Promise<SoapReply> => {
      calls.push(call);
      return Promise.resolve(typeof reply === 'function' ? reply(call) : reply);
    },
  };
}

async function soapServer(handler: ISoapHandler, options: Partial<SoapServerOptions> = {}): Promise<number> {
  const server = new SoapServer({
    what: 'SoapListener(orders)',
    contract,
    port: 0,
    host: '127.0.0.1',
    handler,
    ...options,
  });
  await server.start();
  soapServers.push(server);
  return server.port ?? 0;
}

function clientOf(port: number, options: Partial<SoapClientOptions> = {}, version: SoapVersion = '1.1'): SoapClient {
  const client = new SoapClient({
    what: 'SoapConnector(orders)',
    contract,
    endpoint: endpointOf(version),
    address: `http://127.0.0.1:${String(port)}/orders`,
    retryDelay: 1,
    ...options,
  });
  clients.push(client);
  return client;
}

// A port nothing listens on: one a server had, and gave up.
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}

describe('SoapClient calling a SoapServer', () => {
  it.each(['1.1', '1.2'] as const)('calls an operation of SOAP %s, and reads its response', async (version) => {
    const handler = replying(ORDERED);
    const client = clientOf(
      await soapServer(handler),
      { httpHeaders: { 'X-Client': 'a', 'X-Both': 'client' } },
      version,
    );
    const response = await client.call({ ...ORDER, httpHeaders: { 'X-Both': 'call' } });
    expect(response).toMatchObject({
      status: 200,
      headers: { Correlation: 'c-1' },
      body: { orderId: '7' },
      fault: null,
      attempts: 1,
      ignored: [],
    });
    expect(response.httpHeaders['content-type']).toBe(
      version === '1.1' ? 'text/xml; charset=utf-8' : 'application/soap+xml; charset=utf-8',
    );
    expect(handler.calls[0]).toMatchObject({
      version,
      action: 'urn:PlaceOrder',
      request: { sku: 'A', quantity: 2 },
      headers: { Correlation: 'c-1' },
      httpHeaders: { 'x-client': 'a', 'x-both': 'call' },
    });
    expect([client.secure, client.address]).toEqual([
      false,
      `http://127.0.0.1:${String(handler.calls[0] === undefined ? 0 : new URL(client.address).port)}/orders`,
    ]);
  });

  it('sends a call through its transport, in place of HTTP, to a server that handles it', async () => {
    const handler = replying(ORDERED);
    const server = new SoapServer({ what: 'SoapListener(orders)', contract, port: 0, handler });
    const sent: string[] = [];
    const client = clientOf(1, {
      transport: async (request) => {
        sent.push(request.url);
        return server.handle({
          method: 'POST',
          url: '/orders',
          headers: request.headers,
          body: request.body,
          tls: null,
        });
      },
    });
    expect(await client.call(ORDER)).toMatchObject({ status: 200, body: { orderId: '7' }, fault: null });
    expect(sent).toEqual(['http://127.0.0.1:1/orders']);
    expect(handler.calls[0]).toMatchObject({ request: { sku: 'A', quantity: 2 } });
  });

  it("adds its own header blocks, which a call's replace", async () => {
    const handler = replying(ORDERED);
    const client = clientOf(await soapServer(handler), { headers: { Correlation: 'from-client' } });
    await client.call({ operation: 'PlaceOrder', body: { sku: 'A', quantity: 1 } });
    await client.call(ORDER);
    expect(handler.calls.map((call) => call.headers.Correlation)).toEqual(['from-client', 'c-1']);
  });

  it("stores a fault of the operation's, its detail a value of its element", async () => {
    const client = clientOf(await soapServer(replying({ fault: { name: 'OutOfStock', detail: { sku: 'A' } } })));
    expect(await client.call(ORDER)).toMatchObject({
      status: 500,
      headers: {},
      body: null,
      fault: {
        name: 'OutOfStock',
        code: 'Receiver',
        subcodes: [],
        reason: 'OutOfStock',
        lang: 'en',
        role: null,
        node: null,
        detail: { sku: 'A' },
      },
    });
  });

  it("stores a fault of the server's own, its detail as XML, or null without one", async () => {
    const client = clientOf(
      await soapServer(
        replying((call) => ({
          fault: {
            code: 'Sender',
            reason: 'No',
            role: 'urn:r',
            detail: call.request === undefined ? undefined : '<why xmlns="urn:x">x</why>',
          },
        })),
      ),
      {},
      '1.2',
    );
    expect(await client.call(ORDER)).toMatchObject({
      status: 400,
      fault: { name: null, code: 'Sender', reason: 'No', role: 'urn:r', detail: '<why xmlns="urn:x">x</why>' },
    });
    const plain = clientOf(await soapServer(replying({ fault: { reason: 'Down' } })));
    expect((await plain.call(ORDER)).fault).toMatchObject({ code: 'Receiver', reason: 'Down', detail: null });
  });

  it('calls a one-way operation, whose answer has no envelope', async () => {
    const handler = replying({});
    const client = clientOf(await soapServer(handler));
    expect(await client.call({ operation: 'Notify', body: { message: 'hi' } })).toMatchObject({
      status: 202,
      headers: null,
      body: null,
      fault: null,
    });
    expect(handler.calls[0]?.request).toEqual({ message: 'hi' });
  });

  it("sends WS-Security's username token, as a digest, and a timestamp", async () => {
    const handler = replying(ORDERED);
    const client = clientOf(await soapServer(handler), {
      security: {
        usernameToken: { username: 'ann', password: 'pw', passwordType: 'digest' },
        timestamp: { ttl: 60_000 },
      },
    });
    await client.call(ORDER);
    const token = handler.calls[0]?.security.usernameToken;
    expect(token).toMatchObject({ username: 'ann', passwordType: 'digest' });
    expect(token?.password).toBe(passwordDigest(token?.nonce ?? '', token?.created ?? '', 'pw'));
    expect(handler.calls[0]?.security.timestamp?.created).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("sends WS-Addressing's headers, and reads past those of the answer", async () => {
    const handler = replying(ORDERED);
    const client = clientOf(await soapServer(handler), { addressing: true }, '1.2');
    const response = await client.call(ORDER);
    expect(handler.calls[0]?.addressing).toMatchObject({
      action: 'urn:PlaceOrder',
      to: client.address,
      replyTo: `${WSA}/anonymous`,
    });
    expect(response.headers).toEqual({ Correlation: 'c-1' });
  });

  it("sends HTTP Basic's credentials", async () => {
    const handler = replying(ORDERED);
    const client = clientOf(await soapServer(handler), { auth: new BasicAuth('ann', 'pä') });
    await client.call(ORDER);
    expect(handler.calls[0]?.httpHeaders.authorization).toBe(
      `Basic ${Buffer.from('ann:pä', 'utf8').toString('base64')}`,
    );
  });

  it('calls over TLS with its client certificate, which the server reads', async () => {
    const handler = replying(ORDERED);
    const port = await soapServer(handler, {
      tls: { tlsCert: SERVER_CERT, tlsKey: SERVER_KEY, tlsCa: CA, requireClientCert: true },
    });
    const address = `https://127.0.0.1:${String(port)}/orders`;
    const client = clientOf(port, {
      address,
      tls: { tlsCa: CA, tlsCert: CLIENT_CERT, tlsKey: CLIENT_KEY, serverName: 'localhost' },
    });
    expect(client.secure).toBe(true);
    expect((await client.call(ORDER)).body).toEqual({ orderId: '7' });
    expect(handler.calls[0]?.client?.certificate?.subject.CN).toBe('tessere-client');
    const without = clientOf(port, { address, tls: { tlsCa: CA }, retryCount: 0 });
    await expectError(without.call(ORDER), 'SOAP_UNAVAILABLE');
    const untrusted = clientOf(port, { address, retryCount: 0 });
    await expectError(untrusted.call(ORDER), 'SOAP_UNAVAILABLE', /can't be reached|failed during the call/);
  });
});

describe('SoapClient retrying', () => {
  it('retries a call answered 502, 503 or 504 without an envelope, for an operation safe to repeat', async () => {
    const { port, received } = await rawServer((entry, response, index) => {
      (index < 2
        ? answering(index === 0 ? 503 : 504, 'busy', 'text/plain')
        : answering(200, envelope('1.1', RESPONSE)))(entry, response);
    });
    const retries: [string, number, string][] = [];
    const client = clientOf(port, {
      idempotent: ['PlaceOrder'],
      onRetry: ({ operation, attempt, error }) => retries.push([operation, attempt, error.code]),
    });
    expect(await client.call(ORDER)).toMatchObject({ status: 200, body: { orderId: '7' }, attempts: 3 });
    expect(retries).toEqual([
      ['PlaceOrder', 1, 'SOAP_UNAVAILABLE'],
      ['PlaceOrder', 2, 'SOAP_UNAVAILABLE'],
    ]);
    expect(received).toHaveLength(3);
  });

  it("doesn't repeat a call that was sent, of an operation not safe to repeat", async () => {
    const { port, received } = await rawServer(answering(502, ''));
    await expectError(
      clientOf(port).call(ORDER),
      'SOAP_UNAVAILABLE',
      'SoapConnector(orders): the server answered 502 without an envelope',
    );
    expect(received).toHaveLength(1);
  });

  it("retries a call that couldn't connect, of any operation, then gives up", async () => {
    const retries: number[] = [];
    const client = clientOf(await closedPort(), { retryCount: 2, onRetry: ({ attempt }) => retries.push(attempt) });
    const error = await expectError(
      client.call(ORDER),
      'SOAP_UNAVAILABLE',
      /^SoapConnector\(orders\): 127\.0\.0\.1:\d+ can't be reached: /,
    );
    expect(error.cause).toHaveProperty('code', 'ECONNREFUSED');
    expect(retries).toEqual([1, 2]);
  });

  it("doesn't repeat a call whose connection failed after it was sent", async () => {
    const { port, received } = await rawServer((_entry, response) => {
      response.socket?.destroy();
    });
    await expectError(
      clientOf(port).call(ORDER),
      'SOAP_UNAVAILABLE',
      /the connection to 127\.0\.0\.1:\d+ failed during the call/,
    );
    expect(received).toHaveLength(1);
  });

  it('runs each attempt through around, which adds HTTP headers and sees its answer or its failure', async () => {
    const { port, received } = await rawServer((entry, response, index) => {
      (index === 0 ? answering(503, 'busy', 'text/plain') : answering(200, envelope('1.1', RESPONSE)))(entry, response);
    });
    const seen: [string, number, string][] = [];
    const client = clientOf(port, {
      idempotent: ['PlaceOrder'],
      around: async ({ operation, attempt }, run) => {
        try {
          const response = await run({ 'X-Attempt': String(attempt) });
          seen.push([operation.name, attempt, String(response.status)]);
          return response;
        } catch (error) {
          seen.push([operation.name, attempt, error instanceof SoapError ? error.code : 'other']);
          throw error;
        }
      },
    });
    expect(await client.call({ ...ORDER, httpHeaders: { 'x-attempt': 'mine' } })).toMatchObject({ attempts: 2 });
    expect(seen).toEqual([
      ['PlaceOrder', 1, 'SOAP_UNAVAILABLE'],
      ['PlaceOrder', 2, '200'],
    ]);
    expect(received.map((entry) => entry.headers['x-attempt'])).toEqual(['1', '2']);
  });

  it('stops retrying when cancelled', async () => {
    const controller = new AbortController();
    const client = clientOf(await closedPort(), {
      retryDelay: 10_000,
      onRetry: () => {
        controller.abort();
      },
    });
    await expectError(client.call({ ...ORDER, signal: controller.signal }), 'SOAP_CANCELLED');
    const closing = clientOf(await closedPort(), { retryDelay: 10_000 });
    const pending = closing.call(ORDER);
    setTimeout(() => {
      closing.close();
    }, 20);
    await expectError(pending, 'SOAP_CANCELLED');
  });
});

describe('SoapClient reading answers', () => {
  it('stores an answer of HTTP without an envelope, as it is', async () => {
    const { port } = await rawServer(answering(401, 'denied', 'text/plain'));
    expect(await clientOf(port).call(ORDER)).toMatchObject({
      status: 401,
      httpHeaders: { 'content-type': 'text/plain' },
      headers: null,
      body: null,
      fault: null,
      attempts: 1,
      ignored: [],
    });
    const { port: broken } = await rawServer(answering(500, '<html>'));
    expect((await clientOf(broken).call(ORDER)).status).toBe(500);
  });

  it.each([
    ['garbage', 'text/xml', /can't be read: The XML isn't well-formed/],
    ['{}', 'application/json', "can't be read: it is application/json, not an envelope"],
    ['', 'text/xml', "can't be read: it has no envelope"],
    ['<Order/>', 'text/xml', "can't be read: The message isn't a SOAP envelope"],
    [
      '--b',
      'multipart/related; boundary=b',
      "the response is MTOM or SOAP with Attachments, which isn't supported yet",
    ],
  ])('refuses a success whose body is %j', async (body, contentType, message) => {
    const { port } = await rawServer(answering(200, body, contentType));
    await expectError(clientOf(port).call(ORDER), 'SOAP_INVALID_RESPONSE', message);
  });

  it('reads an envelope without a media type', async () => {
    const { port } = await rawServer((_entry, response) => {
      response.writeHead(200);
      response.end(envelope('1.1', RESPONSE));
    });
    expect((await clientOf(port).call(ORDER)).body).toEqual({ orderId: '7' });
  });

  it('refuses a response of another version, but stores a fault of another version', async () => {
    const { port } = await rawServer(answering(200, envelope('1.2', RESPONSE), 'application/soap+xml'));
    await expectError(
      clientOf(port).call(ORDER),
      'SOAP_INVALID_RESPONSE',
      'the response is a SOAP 1.2 envelope, where Soap11 is SOAP 1.1',
    );
    const fault = `<s:Fault><faultcode>s:VersionMismatch</faultcode><faultstring>1.1 only</faultstring></s:Fault>`;
    const { port: old } = await rawServer(
      answering(500, envelope('1.1', fault).replace('<s:Fault>', `<s:Fault xmlns:s="${NS.soap11}">`)),
    );
    expect((await clientOf(old, {}, '1.2').call(ORDER)).fault).toMatchObject({
      code: 'VersionMismatch',
      reason: '1.1 only',
    });
  });

  it("refuses a response that doesn't fit, and leaves out what its schema doesn't declare", async () => {
    const { port } = await rawServer(
      answering(
        200,
        envelope('1.1', '<PlaceOrderResponse xmlns="urn:orders"><orderId>x</orderId></PlaceOrderResponse>'),
      ),
    );
    const error = await expectError(
      clientOf(port).call(ORDER),
      'SOAP_INVALID_RESPONSE',
      "the response of PlaceOrder doesn't fit the operation",
    );
    expect(error.problems).toEqual(["PlaceOrderResponse/orderId: isn't a long"]);
    const { port: extra } = await rawServer(
      answering(
        200,
        envelope(
          '1.1',
          '<PlaceOrderResponse xmlns="urn:orders"><orderId>7</orderId><note>new</note></PlaceOrderResponse>',
          '<x:Trace xmlns:x="urn:x">1</x:Trace>',
        ),
      ),
    );
    expect(await clientOf(extra).call(ORDER)).toMatchObject({
      body: { orderId: '7' },
      headers: { Trace: '<x:Trace xmlns:x="urn:x">1</x:Trace>' },
      ignored: ['PlaceOrderResponse/note'],
    });
    const { port: detail } = await rawServer(
      answering(
        500,
        envelope(
          '1.1',
          `<s:Fault xmlns:s="${NS.soap11}"><faultcode>s:Server</faultcode><faultstring>x</faultstring><detail><OutOfStock xmlns="urn:orders"/></detail></s:Fault>`,
        ),
      ),
    );
    expect((await expectError(clientOf(detail).call(ORDER), 'SOAP_INVALID_RESPONSE')).problems).toEqual([
      'detail/OutOfStock/sku: is required, and missing',
    ]);
  });

  it("refuses a one-way operation's answer that holds a message, and takes one that holds none", async () => {
    const { port } = await rawServer(answering(200, envelope('1.1', RESPONSE)));
    await expectError(
      clientOf(port).call({ operation: 'Notify', body: { message: 'hi' } }),
      'SOAP_INVALID_RESPONSE',
      'the response of the one-way operation Notify holds a message',
    );
    const { port: empty } = await rawServer(answering(200, envelope('1.1', '')));
    expect(await clientOf(empty).call({ operation: 'Notify', body: { message: 'hi' } })).toMatchObject({
      status: 200,
      body: null,
      headers: {},
    });
  });

  it("refuses a response whose header blocks can't be read", async () => {
    const twice = `<wsa:RelatesTo xmlns:wsa="${WSA}">a</wsa:RelatesTo><wsa:RelatesTo xmlns:wsa="${WSA}">b</wsa:RelatesTo>`;
    const { port } = await rawServer(answering(200, envelope('1.1', RESPONSE, twice)));
    const error = await expectError(
      clientOf(port, { addressing: true }).call(ORDER),
      'SOAP_INVALID_RESPONSE',
      "the response's headers can't be read",
    );
    expect(error.problems).toEqual(['wsa:RelatesTo: is given more than once']);
  });

  it('refuses a response larger than it takes', async () => {
    const { port } = await rawServer(answering(200, envelope('1.1', RESPONSE)));
    await expectError(
      clientOf(port, { maxBodySize: 10 }).call(ORDER),
      'SOAP_INVALID_RESPONSE',
      'the response is larger than 10 bytes',
    );
  });
});

describe('SoapClient ending calls', () => {
  it("ends a call that takes too long, by the client's timeout or the call's", async () => {
    const { port } = await rawServer(() => undefined);
    await expectError(
      clientOf(port, { timeout: 30 }).call(ORDER),
      'SOAP_TIMEOUT',
      'SoapConnector(orders): the call took longer than 30 ms',
    );
    await expectError(
      clientOf(port).call({ ...ORDER, timeout: 20 }),
      'SOAP_TIMEOUT',
      'the call took longer than 20 ms',
    );
  });

  it("ends a call when it closes, or the call's signal aborts", async () => {
    const { port } = await rawServer(() => undefined);
    const client = clientOf(port);
    const pending = client.call(ORDER);
    setTimeout(() => {
      client.close();
    }, 20);
    await expectError(pending, 'SOAP_CANCELLED', 'SoapConnector(orders): the call was cancelled');
    await expectError(client.call(ORDER), 'SOAP_CANCELLED');
    const controller = new AbortController();
    const aborted = clientOf(port).call({ ...ORDER, signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 20);
    await expectError(aborted, 'SOAP_CANCELLED');
  });
});

describe('SoapClient authenticating', () => {
  // An authentication of two legs, as NTLM's would be: a first request, a challenge, and an answer to it.
  class TwoLegs implements IHttpAuth {
    headers(): Record<string, string> {
      return { authorization: 'First' };
    }

    challenge(response: {
      readonly status: number;
      readonly headers: Readonly<Record<string, string | readonly string[]>>;
    }): Record<string, string> | undefined {
      return response.headers['www-authenticate'] === 'Again' ? { authorization: 'Second' } : undefined;
    }
  }

  it('answers a challenge, and sends the call again', async () => {
    const { port, received } = await rawServer((entry, response) => {
      if (entry.headers.authorization === 'Second') {
        answering(200, envelope('1.1', RESPONSE))(entry, response);
      } else {
        response.writeHead(401, { 'www-authenticate': 'Again' });
        response.end();
      }
    });
    expect((await clientOf(port, { auth: new TwoLegs() }).call(ORDER)).body).toEqual({ orderId: '7' });
    expect(received.map((entry) => entry.headers.authorization)).toEqual(['First', 'Second']);
    expect(received[1]?.body).toBe(received[0]?.body);
  });

  it('takes a 401 as the answer when it has no answer to its challenge, or after three legs', async () => {
    const { port, received } = await rawServer((_entry, response) => {
      response.writeHead(401, { 'www-authenticate': 'Again' });
      response.end();
    });
    expect((await clientOf(port, { auth: new TwoLegs() }).call(ORDER)).status).toBe(401);
    expect(received).toHaveLength(3);
    const { port: basic, received: once } = await rawServer(answering(401, '', 'text/plain'));
    expect((await clientOf(basic, { auth: new BasicAuth('a', 'b') }).call(ORDER)).status).toBe(401);
    expect(once).toHaveLength(1);
  });
});

describe('SoapClient settings', () => {
  const options = { what: 'SoapConnector(orders)', contract, endpoint: endpointOf('1.1') };

  it.each([
    ['not a url', "SoapConnector(orders): its address, not a url, isn't a URL"],
    ['', "SoapConnector(orders): its address, none, isn't a URL"],
    ['ftp://h/orders', 'SoapConnector(orders): its address must be http: or https:, not ftp:'],
  ])('refuses the address %j', (address, message) => {
    expect(() => new SoapClient({ ...options, address })).toThrow(message);
  });

  it("calls the endpoint's address unless given another", () => {
    const client = new SoapClient(options);
    clients.push(client);
    expect(client.address).toBe('http://internal:9000/orders');
  });

  it.each([
    [{ tlsCert: 'x' }, true, 'The test: tlsCert and tlsKey go together, for a client certificate'],
    [{ tlsCa: 'x' }, false, 'The test: tlsCa, tlsCert, tlsKey and serverName need an https: address'],
    [{ serverName: 'x' }, false, 'The test: tlsCa, tlsCert, tlsKey and serverName need an https: address'],
  ])('refuses the TLS settings %j', (tls, secure, message) => {
    expect(() => {
      checkClientTls(tls, secure, 'The test');
    }).toThrow(message);
  });

  it("refuses a call of an operation it doesn't have, or that doesn't fit", async () => {
    const client = clientOf(await closedPort());
    await expectError(
      client.call({ operation: 'Cancel' }),
      'SOAP_INVALID_REQUEST',
      'SoapConnector(orders): Soap11 has no operation Cancel; it has PlaceOrder, Notify',
    );
    const error = await expectError(
      client.call({ operation: 'PlaceOrder', body: { sku: 'A' }, headers: { Correlation: 1 } }),
      'SOAP_INVALID_REQUEST',
      "SoapConnector(orders): the request for PlaceOrder doesn't fit the operation: headers.Correlation must be a text, not a number; body.quantity is required",
    );
    expect(error.problems).toEqual(['headers.Correlation must be a text, not a number', 'body.quantity is required']);
  });

  it('takes the processors it is given in place of its own', async () => {
    const handler = replying(ORDERED);
    const client = clientOf(await soapServer(handler), {
      processors: () => [],
      security: { usernameToken: { username: 'a', password: 'b' } },
    });
    await client.call(ORDER);
    expect(handler.calls[0]?.security.usernameToken).toBeNull();
  });
});
