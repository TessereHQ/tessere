import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The SOAP listener and connector end to end (NFR-019). A script of the
// test's own serves a shop over SOAP, with a SoapListener, and over SOAP
// with mutual TLS, with another, and an HTTP API whose workflows call them
// through SoapConnectors, as another service would: in SOAP 1.1 and 1.2,
// document/literal and rpc/literal, with a username token as text and as its
// digest, a timestamp, WS-Addressing, and none of them. A request to the API
// makes one trace, from the HTTP request through the connector's call into
// the listener's workflow, which the OpenTelemetry engine exports to a
// receiver of the test's own that speaks OTLP over HTTP (NFR-017). The script,
// its WSDL and its certificates are written to a directory of the test's own
// (NFR-018).

// A shop's service: Orders, document/literal, in SOAP 1.1 and 1.2 at
// /orders, whose PlaceOrder carries a Correlation header and may fail with
// OutOfStock, whose Notify is one-way, and whose Cancel no route serves; and
// Quotes, rpc/literal, in SOAP 1.1 at /quotes.
function ordersBinding(name: string, soap: string): string {
  return `<wsdl:binding name="${name}" type="tns:Orders"><${soap}:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="PlaceOrder"><${soap}:operation soapAction="urn:shop/PlaceOrder"/>
      <wsdl:input><${soap}:body use="literal" parts="parameters"/><${soap}:header message="tns:PlaceOrderIn" part="correlation" use="literal"/></wsdl:input>
      <wsdl:output><${soap}:body use="literal" parts="parameters"/><${soap}:header message="tns:PlaceOrderOut" part="correlation" use="literal"/></wsdl:output>
      <wsdl:fault name="OutOfStock"><${soap}:fault name="OutOfStock" use="literal"/></wsdl:fault>
    </wsdl:operation>
    <wsdl:operation name="Notify"><${soap}:operation soapAction="urn:shop/Notify"/><wsdl:input><${soap}:body use="literal"/></wsdl:input></wsdl:operation>
    <wsdl:operation name="Cancel"><${soap}:operation soapAction="urn:shop/Cancel"/>
      <wsdl:input><${soap}:body use="literal"/></wsdl:input><wsdl:output><${soap}:body use="literal"/></wsdl:output></wsdl:operation>
  </wsdl:binding>`;
}

const WSDL = `<?xml version="1.0" encoding="UTF-8"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:tns="urn:shop" xmlns:xs="http://www.w3.org/2001/XMLSchema"
    targetNamespace="urn:shop">
  <wsdl:types><xs:schema targetNamespace="urn:shop" elementFormDefault="qualified">
    <xs:element name="PlaceOrder"><xs:complexType><xs:sequence>
      <xs:element name="sku" type="xs:string"/><xs:element name="quantity" type="xs:int"/>
    </xs:sequence></xs:complexType></xs:element>
    <xs:element name="PlaceOrderResponse"><xs:complexType><xs:sequence>
      <xs:element name="orderId" type="xs:long"/>
      <xs:element name="placedBy" type="xs:string"/>
      <xs:element name="passwordType" type="xs:string" minOccurs="0"/>
      <xs:element name="timestamped" type="xs:boolean"/>
      <xs:element name="version" type="xs:string"/>
      <xs:element name="messageId" type="xs:string" minOccurs="0"/>
      <xs:element name="client" type="xs:string" minOccurs="0"/>
    </xs:sequence></xs:complexType></xs:element>
    <xs:element name="Notify"><xs:complexType><xs:sequence><xs:element name="message" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Cancel"><xs:complexType><xs:sequence><xs:element name="orderId" type="xs:long"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="CancelResponse"><xs:complexType><xs:sequence/></xs:complexType></xs:element>
    <xs:element name="OutOfStock"><xs:complexType><xs:sequence><xs:element name="sku" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Correlation" type="xs:string"/>
  </xs:schema></wsdl:types>
  <wsdl:message name="PlaceOrderIn"><wsdl:part name="parameters" element="tns:PlaceOrder"/><wsdl:part name="correlation" element="tns:Correlation"/></wsdl:message>
  <wsdl:message name="PlaceOrderOut"><wsdl:part name="parameters" element="tns:PlaceOrderResponse"/><wsdl:part name="correlation" element="tns:Correlation"/></wsdl:message>
  <wsdl:message name="NotifyIn"><wsdl:part name="parameters" element="tns:Notify"/></wsdl:message>
  <wsdl:message name="CancelIn"><wsdl:part name="parameters" element="tns:Cancel"/></wsdl:message>
  <wsdl:message name="CancelOut"><wsdl:part name="parameters" element="tns:CancelResponse"/></wsdl:message>
  <wsdl:message name="OutOfStockFault"><wsdl:part name="detail" element="tns:OutOfStock"/></wsdl:message>
  <wsdl:message name="GetQuoteIn"><wsdl:part name="sku" type="xs:string"/><wsdl:part name="quantity" type="xs:int"/></wsdl:message>
  <wsdl:message name="GetQuoteOut"><wsdl:part name="price" type="xs:decimal"/><wsdl:part name="currency" type="xs:string"/></wsdl:message>
  <wsdl:portType name="Orders">
    <wsdl:operation name="PlaceOrder"><wsdl:input message="tns:PlaceOrderIn"/><wsdl:output message="tns:PlaceOrderOut"/>
      <wsdl:fault name="OutOfStock" message="tns:OutOfStockFault"/></wsdl:operation>
    <wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn"/></wsdl:operation>
    <wsdl:operation name="Cancel"><wsdl:input message="tns:CancelIn"/><wsdl:output message="tns:CancelOut"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:portType name="Quotes">
    <wsdl:operation name="GetQuote"><wsdl:input message="tns:GetQuoteIn"/><wsdl:output message="tns:GetQuoteOut"/></wsdl:operation>
  </wsdl:portType>
  ${ordersBinding('Orders11', 'soap')}
  ${ordersBinding('Orders12', 'soap12')}
  <wsdl:binding name="Quotes11" type="tns:Quotes"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetQuote"><soap:operation soapAction="urn:shop/GetQuote"/>
      <wsdl:input><soap:body use="literal" namespace="urn:shop"/></wsdl:input>
      <wsdl:output><soap:body use="literal" namespace="urn:shop"/></wsdl:output>
    </wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="ShopService">
    <wsdl:port name="Orders11" binding="tns:Orders11"><soap:address location="http://shop.internal/orders"/></wsdl:port>
    <wsdl:port name="Orders12" binding="tns:Orders12"><soap12:address location="http://shop.internal/orders"/></wsdl:port>
    <wsdl:port name="Quotes11" binding="tns:Quotes11"><soap:address location="http://shop.internal/quotes"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>
`;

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

// The connectors the API calls the shop through, each by a route and a
// workflow of its own.
const VIA = ['orders11', 'orders12', 'anonymous', 'quotes', 'secure'];

const SCRIPT = `Service
  name = "A shop on SOAP"

  Config
    port = %env(PORT)%
    soap_port = %env(SOAP_PORT)%
    tls_port = %env(TLS_PORT)%
    password = %env(SOAP_PASSWORD)%

  SoapListener(shop)
    Config
      port = {{ Number(config.soap_port) }}
      host = "127.0.0.1"
      wsdl = %file("shop.wsdl")%

    Session
      messageId = {{ addressing?.messageId ?? null }}

    Handlers
      Handler(check-user)
        store
          user = {{ security.usernameToken?.username ?? null }}

        Responders
          Responder(unauthenticated)
            condition = {{ vars.user === null }}
            fault
              code = "Sender"
              reason = "A username token is required"

    Routes
      Route(place-order)
        operation = "PlaceOrder"

        Handlers
          Handler(@check-user)
          Handler
            Workflow(@place-order)
              params
                sku = {{ request.sku }}
                quantity = {{ request.quantity }}

            Responders
              Responder(out-of-stock)
                condition = {{ !workflow.inStock }}
                fault
                  name = "OutOfStock"
                  reason = "Out of stock"
                  detail
                    sku = {{ request.sku }}
              Responder(placed)
                headers
                  Correlation = {{ headers.Correlation }}
                body
                  orderId = {{ workflow.orderId }}
                  placedBy = {{ vars.user }}
                  passwordType = {{ security.usernameToken.passwordType }}
                  timestamped = {{ security.timestamp !== null }}
                  version = {{ soap.version }}
                  messageId = {{ session.messageId ?? undefined }}

      Route(notify)
        operation = "Notify"

        Handlers
          Handler
            Responders
              Responder(noted)

      Route(get-quote)
        operation = "GetQuote"

        Handlers
          Handler
            Responders
              Responder(quoted)
                body
                  price = {{ (request.quantity * 6.5).toFixed(2) }}
                  currency = "EUR"

  SoapListener(secure-shop)
    Config
      port = {{ Number(config.tls_port) }}
      host = "127.0.0.1"
      wsdl = %file("shop.wsdl")%
      tlsCert = %file("server.pem")%
      tlsKey = %file("server-key.pem")%
      tlsCa = %file("ca.pem")%
      requireClientCert = true

    Routes
      Route(secure-place-order)
        operation = "PlaceOrder"

        Handlers
          Handler
            Responders
              Responder(placed)
                headers
                  Correlation = {{ headers.Correlation }}
                body
                  orderId = "1"
                  placedBy = {{ security.usernameToken?.username ?? "nobody" }}
                  timestamped = {{ security.timestamp !== null }}
                  version = {{ soap.version }}
                  client = {{ client.certificate.subject.CN }}

  SoapConnector(orders11)
    Config
      wsdl = %file("shop.wsdl")%
      endpoint = "Orders11"
      address = {{ "http://127.0.0.1:" + config.soap_port + "/orders" }}
      addressing = true
      security
        usernameToken
          username = "alice"
          password = {{ config.password }}
        timestamp
          ttl = 60000

  SoapConnector(orders12)
    Config
      wsdl = %file("shop.wsdl")%
      endpoint = "Orders12"
      address = {{ "http://127.0.0.1:" + config.soap_port + "/orders" }}
      security
        usernameToken
          username = "bob"
          password = {{ config.password }}
          passwordType = "digest"

  SoapConnector(anonymous)
    Config
      wsdl = %file("shop.wsdl")%
      endpoint = "Orders12"
      address = {{ "http://127.0.0.1:" + config.soap_port + "/orders" }}

  SoapConnector(quotes)
    Config
      wsdl = %file("shop.wsdl")%
      endpoint = "Quotes11"
      address = {{ "http://127.0.0.1:" + config.soap_port + "/quotes" }}

  SoapConnector(secure)
    Config
      wsdl = %file("shop.wsdl")%
      endpoint = "Orders12"
      address = {{ "https://127.0.0.1:" + config.tls_port + "/orders" }}
      tlsCa = %file("ca.pem")%
      tlsCert = %file("client.pem")%
      tlsKey = %file("client-key.pem")%

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
      host = "127.0.0.1"

    Routes
${VIA.map(
  (via) => `      Route(call-${via})
        method = "POST"
        path = "/${via}"

        Handlers
          Handler
            Workflow(@via-${via})
              params
                operation = {{ request.body.operation }}
                body = {{ request.body.body }}
                headers = {{ request.body.headers }}

            Responders
              Responder
                body = {{ workflow }}
`,
).join('\n')}
  Workflow(place-order)
    Params
      sku: string
      quantity: integer

    Result
      inStock: boolean
      orderId: string
      resolver = {{ ({ inStock: params.sku !== "kettle", orderId: params.sku === "kettle" ? "0" : String(1000 + params.quantity) }) }}

    Steps
      DataStep(placed)
        resolver = {{ ({}) }}
${VIA.map(
  (via) => `
  Workflow(via-${via})
    Params
      operation: string
      body?: any
      headers?: any

    Result: any
      resolver = {{ state.call }}

    Steps
      ConnectorStep(call)
        connector = @${via}
        options
          operation = {{ params.operation }}
          body = {{ params.body }}
          headers = {{ params.headers }}
`,
).join('')}`;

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
const MESSAGE_ID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

// Calls `start` with free ports, and again with others, up to three times in
// all, while what it starts can't listen on one because it was taken:
// freePort() lets a port go before then, and another process can take it in
// between (EADDRINUSE). Gives what `start` gave.
async function onFreePorts<T>(start: (ports: [number, number, number]) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const ports: [number, number, number] = [await freePort(), await freePort(), await freePort()];
    try {
      return await start(ports);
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

describe('a SOAP listener and connector', () => {
  it('serve a shop, which an HTTP API calls in both versions, both styles, with WS-Security, WS-Addressing and TLS, in one trace', async () => {
    const receiver = await collector();
    closing.push(
      () =>
        new Promise((resolve) =>
          receiver.server.close(() => {
            resolve();
          }),
        ),
    );
    const dir = await mkdtemp(join(tmpdir(), 'tessere-soap-'));
    closing.push(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'index.tess');
    await writeFile(script, SCRIPT);
    await writeFile(join(dir, 'shop.wsdl'), WSDL);
    await writeFile(join(dir, 'ca.pem'), CA);
    await writeFile(join(dir, 'server.pem'), SERVER_CERT);
    await writeFile(join(dir, 'server-key.pem'), SERVER_KEY);
    await writeFile(join(dir, 'client.pem'), CLIENT_CERT);
    await writeFile(join(dir, 'client-key.pem'), CLIENT_KEY);

    // OpenTelemetry's variables are read from the process's environment, as
    // its exporters read them.
    for (const name of Object.keys(saved)) {
      Reflect.deleteProperty(process.env, name);
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = receiver.url;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    const [port, runtime] = await onFreePorts(async ([port, soapPort, tlsPort]) => {
      const runtime = await Runtime.create(distribution, {
        env: {
          LOG_LEVEL: 'fatal',
          TESSERE_TELEMETRY: 'true',
          PORT: String(port),
          SOAP_PORT: String(soapPort),
          TLS_PORT: String(tlsPort),
          SOAP_PASSWORD: 'p@ss',
        },
      });
      try {
        expect((await runtime.start(script)).diagnostics).toEqual([]);
        return [port, runtime] as const;
      } catch (error) {
        await runtime.close();
        throw error;
      }
    });

    try {
      const call = async (via: string, request: Record<string, unknown>) => {
        const response = await fetch(`http://127.0.0.1:${String(port)}/${via}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
        });
        expect(response.status).toBe(200);
        return (await response.json()) as Record<string, unknown>;
      };
      const placing = (sku: string) => ({
        operation: 'PlaceOrder',
        body: { sku, quantity: 2 },
        headers: { Correlation: `c-${sku}` },
      });

      // SOAP 1.1, document/literal, with a username token as text, a
      // timestamp and WS-Addressing: the listener's workflow places the
      // order, and its responder answers with what the call held. The long
      // is a text, and the header block comes back.
      expect(await call('orders11', placing('tea'))).toMatchObject({
        status: 200,
        fault: null,
        headers: { Correlation: 'c-tea' },
        body: {
          orderId: '1002',
          placedBy: 'alice',
          passwordType: 'text',
          timestamped: true,
          version: '1.1',
          messageId: expect.stringMatching(MESSAGE_ID),
        },
      });

      // SOAP 1.2, with the token's digest, without a timestamp or
      // WS-Addressing.
      const placed = await call('orders12', placing('tea'));
      expect(placed).toMatchObject({
        status: 200,
        fault: null,
        body: { orderId: '1002', placedBy: 'bob', passwordType: 'digest', timestamped: false, version: '1.2' },
      });
      expect(placed.body).not.toHaveProperty('messageId');

      // The operation's declared fault, with its detail as a value of its
      // element: an answer the step stores (CONN-009), with SOAP 1.2's 500
      // for a fault that isn't the sender's.
      expect(await call('orders12', placing('kettle'))).toMatchObject({
        status: 500,
        body: null,
        fault: { name: 'OutOfStock', code: 'Receiver', reason: 'Out of stock', detail: { sku: 'kettle' } },
      });

      // A fault of SOAP's own, from the listener's handler that refuses a
      // call without a username token before the route's own handler runs:
      // SOAP 1.2 answers a sender's fault 400.
      expect(await call('anonymous', placing('tea'))).toMatchObject({
        status: 400,
        body: null,
        fault: { name: null, code: 'Sender', reason: 'A username token is required' },
      });

      // The listener's own fault for an operation that no route serves.
      expect(await call('orders11', { operation: 'Cancel', body: { orderId: '1' } })).toMatchObject({
        status: 500,
        fault: { code: 'Receiver', reason: 'Not implemented' },
      });

      // A one-way operation is answered 202, without a message.
      expect(await call('orders12', { operation: 'Notify', body: { message: 'Hello' } })).toMatchObject({
        status: 202,
        body: null,
        fault: null,
      });

      // rpc/literal: the message is the operation's parts, by name, and the
      // decimal is a text.
      expect(await call('quotes', { operation: 'GetQuote', body: { sku: 'tea', quantity: 2 } })).toMatchObject({
        status: 200,
        fault: null,
        body: { price: '13.00', currency: 'EUR' },
      });

      // Mutual TLS: the listener reads the certificate the connector showed.
      expect(await call('secure', placing('tea'))).toMatchObject({
        status: 200,
        fault: null,
        headers: { Correlation: 'c-tea' },
        body: { orderId: '1', placedBy: 'nobody', version: '1.2', client: 'tessere-client' },
      });
    } finally {
      await runtime.close();
    }

    // One trace, from the HTTP request down to the listener's workflow: the
    // connector's call carried it on in its HTTP headers.
    const spans = receiver.traces.flatMap(({ resourceSpans }) =>
      resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans: own }) => own)),
    );
    const sent = spans.find(
      ({ name, attributes }) =>
        name === 'SoapConnector(@orders11)' && attributesOf(attributes)['rpc.method'] === 'PlaceOrder',
    );
    const trace = spans.filter(({ traceId }) => traceId === sent?.traceId);
    // Both services' spans mirror their scripts (OBS-011): the API's, from
    // its listener down to the connector's call, whose direct child is the
    // shop's listener, with the route, handlers and responders it tried. A
    // span for each block that acted, the responders whose condition was
    // false among them; the route's handler of the listener's own is an
    // alias, named with its @, and the responder written in it isn't.
    const byId = new Map(trace.map((span) => [span.spanId, span]));
    const pathOf = (span: OtlpSpan): string => {
      const parent = byId.get(span.parentSpanId ?? '');
      return parent === undefined ? span.name : `${pathOf(parent)} > ${span.name}`;
    };
    const handler = 'HttpListener(api) > Route(call-orders11) > Handler';
    const call = `${handler} > Workflow(@via-orders11) > ConnectorStep(call) > SoapConnector(@orders11)`;
    const route = `${call} > SoapListener(shop) > Route(place-order)`;
    const tree = trace.map((span): [string, number] => [pathOf(span), span.kind]);
    expect(tree.sort(([a], [b]) => (a < b ? -1 : 1))).toEqual([
      ['HttpListener(api)', SERVER],
      ['HttpListener(api) > Route(call-orders11)', INTERNAL],
      [handler, INTERNAL],
      [`${handler} > Responder`, INTERNAL],
      [`${handler} > Workflow(@via-orders11)`, INTERNAL],
      [`${handler} > Workflow(@via-orders11) > ConnectorStep(call)`, INTERNAL],
      [call, CLIENT],
      [`${call} > SoapListener(shop)`, SERVER],
      [route, INTERNAL],
      [`${route} > Handler`, INTERNAL],
      [`${route} > Handler > Responder(out-of-stock)`, INTERNAL],
      [`${route} > Handler > Responder(placed)`, INTERNAL],
      [`${route} > Handler > Workflow(@place-order)`, INTERNAL],
      [`${route} > Handler > Workflow(@place-order) > DataStep(placed)`, INTERNAL],
      [`${route} > Handler(@check-user)`, INTERNAL],
      [`${route} > Handler(@check-user) > Responder(unauthenticated)`, INTERNAL],
    ]);
    const request = trace.find(({ name }) => name === 'HttpListener(api)');
    expect(attributesOf(request?.attributes ?? [])).toMatchObject({
      'http.request.method': 'POST',
      'http.route': '/orders11',
    });
    const served = trace.find(({ name }) => name === 'SoapListener(shop)');
    expect(served?.parentSpanId).toBe(sent?.spanId);
    expect(attributesOf(sent?.attributes ?? [])).toMatchObject({
      'rpc.system': 'soap',
      'rpc.service': 'ShopService',
      'rpc.method': 'PlaceOrder',
      'http.response.status_code': 200,
      'tessere.soap.version': '1.1',
      'tessere.component.id': 'orders11',
    });
    expect(attributesOf(served?.attributes ?? [])).toMatchObject({
      'rpc.system': 'soap',
      'rpc.service': 'ShopService',
      'rpc.method': 'PlaceOrder',
      'http.response.status_code': 200,
      'tessere.route.id': 'place-order',
      'tessere.component.id': 'shop',
    });
  });
});
