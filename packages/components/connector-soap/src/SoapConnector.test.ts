import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server as HttpServer, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { IEventEmitter, ILogger } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import type { XmlElement } from '@tessere/soap';
import { attributeOf, childElements, passwordDigest, readXml, SoapError, textOf } from '@tessere/soap';
import { SoapConnector } from './SoapConnector';
import type { SoapConnectorConfig, SoapConnectorEvent } from './SoapConnector';

// The connector's tests call servers of plain node:http and node:https, of
// the test's own, on free ports, which answer with XML written in the tests
// (NFR-017, NFR-018), so that the connector reads XML it didn't write, with
// the prefixes .NET and Java write.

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

const SOAP11 = 'http://schemas.xmlsoap.org/soap/envelope/';
const SOAP12 = 'http://www.w3.org/2003/05/soap-envelope';
const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const WSU = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const WSA = 'http://www.w3.org/2005/08/addressing';

function binding(name: string, soap: string): string {
  return `<wsdl:binding name="${name}" type="tns:Crm"><${soap}:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetCustomer"><${soap}:operation soapAction="urn:crm/GetCustomer"/>
      <wsdl:input><${soap}:body use="literal" parts="parameters"/><${soap}:header message="tns:GetCustomerIn" part="correlation" use="literal"/></wsdl:input>
      <wsdl:output><${soap}:body use="literal"/></wsdl:output>
      <wsdl:fault name="CustomerNotFound"><${soap}:fault name="CustomerNotFound" use="literal"/></wsdl:fault>
    </wsdl:operation>
    <wsdl:operation name="Notify"><${soap}:operation soapAction="urn:crm/Notify"/><wsdl:input><${soap}:body use="literal"/></wsdl:input></wsdl:operation>
  </wsdl:binding>`;
}

// A service as WCF describes one: document/literal, with a port of each version.
const CRM = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:tns="urn:crm" xmlns:xs="http://www.w3.org/2001/XMLSchema"
    targetNamespace="urn:crm">
  <wsdl:types><xs:schema targetNamespace="urn:crm" elementFormDefault="qualified">
    <xs:element name="GetCustomer"><xs:complexType><xs:sequence><xs:element name="customerId" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="GetCustomerResponse"><xs:complexType><xs:sequence>
      <xs:element name="GetCustomerResult"><xs:complexType><xs:sequence>
        <xs:element name="name" type="xs:string"/>
        <xs:element name="balance" type="xs:decimal"/>
        <xs:element name="tags" type="xs:string" minOccurs="0" maxOccurs="unbounded"/>
      </xs:sequence></xs:complexType></xs:element>
    </xs:sequence></xs:complexType></xs:element>
    <xs:element name="CustomerNotFound"><xs:complexType><xs:sequence><xs:element name="customerId" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Notify"><xs:complexType><xs:sequence><xs:element name="message" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="CorrelationId" type="xs:string"/>
  </xs:schema></wsdl:types>
  <wsdl:message name="GetCustomerIn"><wsdl:part name="parameters" element="tns:GetCustomer"/><wsdl:part name="correlation" element="tns:CorrelationId"/></wsdl:message>
  <wsdl:message name="GetCustomerOut"><wsdl:part name="parameters" element="tns:GetCustomerResponse"/></wsdl:message>
  <wsdl:message name="NotFound"><wsdl:part name="detail" element="tns:CustomerNotFound"/></wsdl:message>
  <wsdl:message name="NotifyIn"><wsdl:part name="parameters" element="tns:Notify"/></wsdl:message>
  <wsdl:portType name="Crm">
    <wsdl:operation name="GetCustomer"><wsdl:input message="tns:GetCustomerIn"/><wsdl:output message="tns:GetCustomerOut"/>
      <wsdl:fault name="CustomerNotFound" message="tns:NotFound"/></wsdl:operation>
    <wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn"/></wsdl:operation>
  </wsdl:portType>
  ${binding('CrmSoap', 'soap')}
  ${binding('CrmSoap12', 'soap12')}
  <wsdl:service name="CustomerService">
    <wsdl:port name="CustomerServiceSoap" binding="tns:CrmSoap"><soap:address location="http://crm.internal/crm"/></wsdl:port>
    <wsdl:port name="CustomerServiceSoap12" binding="tns:CrmSoap12"><soap12:address location="http://crm.internal/crm"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

// A service as JAX-WS describes one: rpc/literal, with a port of SOAP over JMS beside its port of HTTP.
const CALC = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:calc" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:calc">
  <wsdl:message name="AddIn"><wsdl:part name="a" type="xs:int"/><wsdl:part name="b" type="xs:int"/></wsdl:message>
  <wsdl:message name="AddOut"><wsdl:part name="sum" type="xs:int"/></wsdl:message>
  <wsdl:portType name="Calc"><wsdl:operation name="Add"><wsdl:input message="tns:AddIn"/><wsdl:output message="tns:AddOut"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="CalcHttp" type="tns:Calc"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Add"><soap:operation soapAction=""/>
      <wsdl:input><soap:body use="literal" namespace="urn:calc"/></wsdl:input>
      <wsdl:output><soap:body use="literal" namespace="urn:calc"/></wsdl:output></wsdl:operation></wsdl:binding>
  <wsdl:binding name="CalcJms" type="tns:Calc"><soap:binding style="rpc" transport="http://www.w3.org/2010/soapjms/"/>
    <wsdl:operation name="Add"><soap:operation soapAction=""/>
      <wsdl:input><soap:body use="literal" namespace="urn:calc"/></wsdl:input>
      <wsdl:output><soap:body use="literal" namespace="urn:calc"/></wsdl:output></wsdl:operation></wsdl:binding>
  <wsdl:service name="CalcService">
    <wsdl:port name="CalcPort" binding="tns:CalcHttp"><soap:address location="http://calc.internal/calc"/></wsdl:port>
    <wsdl:port name="CalcJmsPort" binding="tns:CalcJms"><soap:address location="jms:queue:calc"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

// A service whose operations an empty request fits: one of an empty element,
// and one of optional elements only.
const STATUS = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:status" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:status">
  <wsdl:types><xs:schema targetNamespace="urn:status" elementFormDefault="qualified">
    <xs:element name="Ping"><xs:complexType/></xs:element>
    <xs:element name="ListAll"><xs:complexType><xs:sequence><xs:element name="limit" type="xs:int" minOccurs="0"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Pong"><xs:complexType><xs:sequence><xs:element name="ok" type="xs:boolean"/></xs:sequence></xs:complexType></xs:element>
  </xs:schema></wsdl:types>
  <wsdl:message name="PingIn"><wsdl:part name="parameters" element="tns:Ping"/></wsdl:message>
  <wsdl:message name="ListAllIn"><wsdl:part name="parameters" element="tns:ListAll"/></wsdl:message>
  <wsdl:message name="PongOut"><wsdl:part name="parameters" element="tns:Pong"/></wsdl:message>
  <wsdl:portType name="Status">
    <wsdl:operation name="Ping"><wsdl:input message="tns:PingIn"/><wsdl:output message="tns:PongOut"/></wsdl:operation>
    <wsdl:operation name="ListAll"><wsdl:input message="tns:ListAllIn"/><wsdl:output message="tns:PongOut"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="StatusSoap" type="tns:Status"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Ping"><soap:operation soapAction="urn:status/Ping"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
    <wsdl:operation name="ListAll"><soap:operation soapAction="urn:status/ListAll"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="StatusService">
    <wsdl:port name="StatusSoap" binding="tns:StatusSoap"><soap:address location="http://status.internal/status"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

function envelope(ns: string, body: string, header = ''): string {
  return `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="${ns}">${
    header === '' ? '' : `<s:Header>${header}</s:Header>`
  }<s:Body>${body}</s:Body></s:Envelope>`;
}

// As WCF answers: the default namespace on the response, the envelope's prefix `s`.
const CUSTOMER = envelope(
  SOAP11,
  '<GetCustomerResponse xmlns="urn:crm"><GetCustomerResult><name>Ada</name><balance>12.50</balance><tags>vip</tags></GetCustomerResult></GetCustomerResponse>',
);

type Received = {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
};
type Answer = (received: Received, response: ServerResponse, index: number) => void;

function answering(status: number, body: string, contentType = 'text/xml; charset=utf-8'): Answer {
  return (_received, response) => {
    response.writeHead(status, { 'content-type': contentType, 'x-served-by': 'crm-1' });
    response.end(body);
  };
}

type Emitted = [string, unknown][];
type Logged = [string, string, unknown][];

function emitter(emitted: Emitted): IEventEmitter<SoapConnectorEvent> {
  return {
    emit: (name, data) => {
      emitted.push([name, data]);
    },
  };
}

function logger(records: Logged): ILogger {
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
let logged: Logged;
let telemetry: RecordingTelemetry;
let made: SoapConnector[];
let servers: HttpServer[];

beforeEach(() => {
  emitted = [];
  logged = [];
  telemetry = new RecordingTelemetry();
  made = [];
  servers = [];
});

afterEach(async () => {
  for (const connector of made) {
    await connector.close();
  }
  await Promise.all(
    servers.map(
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

// A server of the test's own, which answers each request as `answer` says, and keeps what it received.
async function serve(answer: Answer, secure = false): Promise<{ port: number; received: Received[] }> {
  const received: Received[] = [];
  const handle = (request: import('node:http').IncomingMessage, response: ServerResponse): void => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const entry = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      received.push(entry);
      answer(entry, response, received.length - 1);
    });
  };
  const server = secure
    ? createHttpsServer(
        { cert: SERVER_CERT, key: SERVER_KEY, ca: CA, requestCert: true, rejectUnauthorized: true },
        handle,
      )
    : createServer(handle);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, received };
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

function connector(config: Partial<SoapConnectorConfig> = {}, telemetry_ = telemetry): SoapConnector {
  const made_ = new SoapConnector(
    'crm',
    { wsdl: CRM, endpoint: 'CustomerServiceSoap', retryDelay: 1, ...config },
    logger(logged),
    emitter(emitted),
    {
      description: 'The CRM',
      telemetry: telemetry_.handle('SoapConnector', 'crm'),
      // Line 12 of the script, as an editor counts.
      source: { file: 'shop.tess', importChain: [], line: 11, column: 2 },
    },
  );
  made.push(made_);
  return made_;
}

function at(port: number, path = '/crm', scheme = 'http'): string {
  return `${scheme}://127.0.0.1:${String(port)}${path}`;
}

function defined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Expected a value');
  }
  return value;
}

// The elements of a posted envelope of a namespace and local name, at any depth.
function find(xml: string, ns: string, local: string): XmlElement[] {
  const found: XmlElement[] = [];
  const walk = (element: XmlElement): void => {
    if (element.ns === ns && element.local === local) {
      found.push(element);
    }
    for (const child of childElements(element)) {
      walk(child);
    }
  };
  walk(readXml(xml).root);
  return found;
}

function textAt(xml: string, ns: string, local: string): string | undefined {
  const [element] = find(xml, ns, local);
  return element === undefined ? undefined : textOf(element);
}

async function failure(promise: Promise<unknown>): Promise<SoapError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SoapError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the call to fail');
}

describe('SoapConnector', () => {
  it('has its id, type, description and config', () => {
    const made_ = connector({ timeout: 5_000 });
    expect([made_.getId(), made_.getType(), made_.getDescription()]).toEqual(['crm', 'SoapConnector', 'The CRM']);
    expect(made_.getConfig()).toMatchObject({ endpoint: 'CustomerServiceSoap', timeout: 5_000 });
    const quiet = new SoapConnector('calc', { wsdl: [CALC] }, logger(logged), emitter(emitted));
    made.push(quiet);
    expect(quiet.getDescription()).toBeUndefined();
  });

  it.each([
    [{ wsdl: '' }, "SoapConnector 'crm' has no wsdl"],
    [{ wsdl: [] }, "SoapConnector 'crm' has no wsdl"],
    [{ wsdl: [CRM, 3] }, "SoapConnector 'crm' has no wsdl"],
    [{ wsdl: '<nope' }, "SoapConnector 'crm': the WSDL"],
    [{ service: 'Nope' }, "SoapConnector 'crm': "],
    [{ service: 3 }, "SoapConnector 'crm': service must be a text"],
    [{ endpoint: undefined }, 'the service has several endpoints, so endpoint must name one'],
    [{ endpoint: 'Nope' }, 'has no endpoint Nope of SOAP over HTTP; it has CustomerServiceSoap, CustomerServiceSoap12'],
    [{ timeout: 0 }, 'timeout must be a whole number, 1 or more'],
    [{ retryCount: 1.5 }, 'retryCount must be a whole number, 0 or more'],
    [{ retryDelay: -1 }, 'retryDelay must be a whole number, 0 or more'],
    [{ maxBodySize: 0 }, 'maxBodySize must be a whole number, 1 or more'],
    [{ maxDepth: 0 }, 'maxDepth must be a whole number, 1 or more'],
    [{ addressing: 'yes' }, 'addressing must be true or false'],
    [{ idempotent: 'GetCustomer' }, 'idempotent must be a list of the names of operations'],
    [{ idempotent: ['Nope'] }, "idempotent names Nope, which isn't an operation of CustomerServiceSoap"],
    [{ headers: 'x' }, 'headers must be an object of SOAP header blocks'],
    [{ httpHeaders: ['x'] }, 'httpHeaders must be an object of HTTP headers'],
    [{ httpHeaders: { 'a b': 'x' } }, "httpHeaders.a b isn't a name of an HTTP header"],
    [{ httpHeaders: { 'Content-Type': 'x' } }, "httpHeaders.Content-Type is the connector's own"],
    [{ httpHeaders: { 'x-a': {} } }, 'httpHeaders.x-a must be a text'],
    [{ httpHeaders: { 'x-a': 'a\r\nb' } }, 'httpHeaders.x-a must be one line'],
    [{ security: 'x' }, 'security must be an object'],
    [{ security: { usernameToken: { username: 'u' } } }, 'security.usernameToken needs a username and a password'],
    [
      { security: { usernameToken: { username: 'u', password: 'p', passwordType: 'plain' } } },
      'passwordType must be text or digest',
    ],
    [{ security: { timestamp: 5 } }, 'security.timestamp must be an object'],
    [{ security: { timestamp: { ttl: 0 } } }, 'security.timestamp.ttl must be a whole number, 1 or more'],
    [{ auth: 'x' }, 'auth must be an object'],
    [{ auth: { type: 'ntlm', username: 'u', password: 'p' } }, "auth.type ntlm isn't supported: it can be basic"],
    [{ auth: { username: '', password: 'p' } }, 'auth needs a username and a password'],
    [{ auth: { username: 'a:b', password: 'p' } }, "auth.username can't hold a colon"],
    [{ address: 'ftp://crm.internal/crm' }, 'its address must be http: or https:, not ftp:'],
    [{ address: 'nowhere' }, "its address, nowhere, isn't a URL"],
    [{ address: 'http://crm.internal/crm', tlsCa: CA }, 'tlsCa, tlsCert, tlsKey and serverName need an https: address'],
    [{ address: 'https://crm.internal/crm', tlsCert: CLIENT_CERT }, 'tlsCert and tlsKey go together'],
  ])('refuses %j', (config, message) => {
    expect(() => connector(config as Partial<SoapConnectorConfig>)).toThrow(message);
  });

  it('refuses a WSDL it cannot read with SOAP_INVALID_WSDL, naming the connector', () => {
    let caught: unknown;
    try {
      new SoapConnector(
        'crm',
        {
          wsdl: CALC.replaceAll(
            'use="literal"',
            'use="encoded" encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"',
          ),
        },
        logger(logged),
        emitter(emitted),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SoapError);
    expect(caught).toMatchObject({
      code: 'SOAP_INVALID_WSDL',
      message: expect.stringMatching(/^SoapConnector 'crm': /),
    });
  });

  it("calls the WSDL's only endpoint of SOAP over HTTP, and warns of what it leaves out", () => {
    const calc = new SoapConnector('calc', { wsdl: CALC }, logger(logged), emitter(emitted));
    made.push(calc);
    expect(logged).toEqual([
      [
        'warn',
        "The connector's WSDL: The port CalcJmsPort is bound to SOAP over http://www.w3.org/2010/soapjms/, not HTTP, and isn't served or called",
        { connector: 'calc' },
      ],
    ]);
  });

  it('warns that a password goes unencrypted over http:, but not a digest, nor over https:', () => {
    connector({ auth: { username: 'u', password: 'p' } });
    connector({ security: { usernameToken: { username: 'u', password: 'p' } } });
    connector({ security: { usernameToken: { username: 'u', password: 'p', passwordType: 'digest' } } });
    connector({ address: 'https://crm.internal/crm', auth: { username: 'u', password: 'p' } });
    const warning = "The connector sends a password unencrypted, since its address isn't https:";
    expect(logged).toEqual([
      ['warn', warning, { connector: 'crm' }],
      ['warn', warning, { connector: 'crm' }],
    ]);
  });

  it('calls an operation of SOAP 1.1, and gives the response as a value, with its HTTP headers', async () => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    const response = await connector({ address: at(port) }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });

    expect(response).toEqual({
      status: 200,
      httpHeaders: expect.objectContaining({ 'x-served-by': 'crm-1', 'content-type': 'text/xml; charset=utf-8' }),
      headers: {},
      body: { GetCustomerResult: { name: 'Ada', balance: '12.50', tags: ['vip'] } },
      fault: null,
    });
    const [request] = received;
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe('/crm');
    expect(request?.headers['content-type']).toBe('text/xml; charset=utf-8');
    expect(request?.headers.soapaction).toBe('"urn:crm/GetCustomer"');
    expect(find(request?.body ?? '', SOAP11, 'Envelope')).toHaveLength(1);
    expect(textAt(request?.body ?? '', 'urn:crm', 'customerId')).toBe('7');
    expect(emitted).toEqual([
      ['call.completed', { operation: 'GetCustomer', status: 200, duration: expect.any(Number) }],
    ]);
  });

  it('calls an operation of SOAP 1.2, with its action in the media type', async () => {
    const { port, received } = await serve(
      answering(
        200,
        envelope(
          SOAP12,
          '<r:GetCustomerResponse xmlns:r="urn:crm"><r:GetCustomerResult><r:name>Ada</r:name><r:balance>0</r:balance></r:GetCustomerResult></r:GetCustomerResponse>',
        ),
        'application/soap+xml; charset=utf-8',
      ),
    );
    const response = await connector({ address: at(port), endpoint: 'CustomerServiceSoap12' }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });

    expect(response.body).toEqual({ GetCustomerResult: { name: 'Ada', balance: '0', tags: [] } });
    expect(received[0]?.headers['content-type']).toBe(
      'application/soap+xml; charset=utf-8; action="urn:crm/GetCustomer"',
    );
    expect(find(received[0]?.body ?? '', SOAP12, 'Envelope')).toHaveLength(1);
  });

  it('calls an rpc/literal operation as JAX-WS answers it', async () => {
    const { port, received } = await serve(
      answering(
        200,
        '<S:Envelope xmlns:S="http://schemas.xmlsoap.org/soap/envelope/"><S:Body><ns2:AddResponse xmlns:ns2="urn:calc"><sum>5</sum></ns2:AddResponse></S:Body></S:Envelope>',
      ),
    );
    const calc = new SoapConnector(
      'calc',
      { wsdl: CALC, address: at(port, '/calc') },
      logger(logged),
      emitter(emitted),
    );
    made.push(calc);

    expect(await calc.do({ operation: 'Add', body: { a: 2, b: 3 } })).toMatchObject({ body: { sum: 5 }, fault: null });
    const [wrapper] = find(received[0]?.body ?? '', 'urn:calc', 'Add');
    expect(childElements(defined(wrapper)).map((part) => [part.ns, part.local, textOf(part)])).toEqual([
      ['', 'a', '2'],
      ['', 'b', '3'],
    ]);
  });

  it("sends a step without body as the input's element, empty, when its content is empty or optional", async () => {
    const { port, received } = await serve(
      answering(200, envelope(SOAP11, '<p:Pong xmlns:p="urn:status"><p:ok>true</p:ok></p:Pong>')),
    );
    const status = new SoapConnector(
      'status',
      { wsdl: STATUS, address: at(port, '/status') },
      logger(logged),
      emitter(emitted),
    );
    made.push(status);

    expect(await status.do({ operation: 'Ping' })).toMatchObject({ body: { ok: true }, fault: null });
    expect(await status.do({ operation: 'ListAll' })).toMatchObject({ body: { ok: true }, fault: null });
    const sent = received.map((request) => {
      const [body] = find(request.body, SOAP11, 'Body');
      return childElements(defined(body)).map((element) => [element.ns, element.local, childElements(element).length]);
    });
    expect(sent).toEqual([[['urn:status', 'Ping', 0]], [['urn:status', 'ListAll', 0]]]);
  });

  it("sends the connector's and the step's header blocks and HTTP headers, the step's in place of the connector's", async () => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    await connector({
      address: at(port),
      headers: { CorrelationId: 'from-config', Tenant: '<t:Tenant xmlns:t="urn:tenant">acme</t:Tenant>' },
      httpHeaders: { 'X-Tenant': 'acme', 'X-Both': 'config', 'X-Count': 3 },
    }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
      headers: { CorrelationId: 'from-step' },
      httpHeaders: { 'x-both': 'step' },
    });

    const [request] = received;
    expect(request?.headers).toMatchObject({ 'x-tenant': 'acme', 'x-both': 'step', 'x-count': '3' });
    expect(textAt(request?.body ?? '', 'urn:crm', 'CorrelationId')).toBe('from-step');
    expect(textAt(request?.body ?? '', 'urn:tenant', 'Tenant')).toBe('acme');
  });

  it('gives a declared fault as the answer, with its name and its detail as a value, and fails only the span', async () => {
    const { port } = await serve(
      answering(
        500,
        envelope(
          SOAP11,
          '<s:Fault><faultcode>s:Client</faultcode><faultstring xml:lang="en-US">No such customer</faultstring><detail><c:CustomerNotFound xmlns:c="urn:crm"><c:customerId>7</c:customerId></c:CustomerNotFound></detail></s:Fault>',
        ),
      ),
    );
    const response = await connector({ address: at(port) }).do({ operation: 'GetCustomer', body: { customerId: 7 } });

    expect(response).toMatchObject({
      status: 500,
      headers: {},
      body: null,
      fault: {
        name: 'CustomerNotFound',
        code: 'Sender',
        subcodes: [],
        reason: 'No such customer',
        lang: 'en-US',
        role: null,
        node: null,
        detail: { customerId: 7 },
      },
    });
    expect(emitted).toEqual([
      ['call.completed', { operation: 'GetCustomer', status: 500, fault: 'Sender', duration: expect.any(Number) }],
    ]);
    expect(telemetry.spans[0]).toMatchObject({
      attributes: { 'http.response.status_code': 500, 'tessere.soap.fault': 'Sender' },
      failure: { type: 'Sender' },
    });
  });

  it("gives a fault the WSDL doesn't declare, with its subcodes and its detail as XML", async () => {
    const { port } = await serve(
      answering(
        500,
        envelope(
          SOAP12,
          '<s:Fault><s:Code><s:Value>s:Receiver</s:Value><s:Subcode><s:Value xmlns:x="urn:x">x:Busy</s:Value></s:Subcode></s:Code><s:Reason><s:Text xml:lang="en">Try later</s:Text></s:Reason><s:Role>urn:crm:gateway</s:Role><s:Detail><x:Info xmlns:x="urn:x">later</x:Info></s:Detail></s:Fault>',
        ),
        'application/soap+xml',
      ),
    );
    const response = await connector({ address: at(port), endpoint: 'CustomerServiceSoap12' }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });

    expect(response.fault).toMatchObject({
      name: null,
      code: 'Receiver',
      subcodes: ['{urn:x}Busy'],
      reason: 'Try later',
      role: 'urn:crm:gateway',
    });
    expect(response.fault?.detail).toEqual(expect.stringContaining('>later</x:Info>'));
  });

  it.each([
    [401, '<html>Sign in</html>', 'text/html'],
    [404, 'Not here', 'text/plain'],
    [302, '', 'text/plain'],
    [500, 'Oops', 'text/plain'],
  ])(
    'stores an answer of HTTP %i without an envelope, which it neither retries nor fails',
    async (status, body, type) => {
      const { port, received } = await serve(answering(status, body, type));
      const response = await connector({ address: at(port), idempotent: ['GetCustomer'] }).do({
        operation: 'GetCustomer',
        body: { customerId: 7 },
      });

      expect(response).toEqual({
        status,
        httpHeaders: expect.objectContaining({ 'x-served-by': 'crm-1' }),
        headers: null,
        body: null,
        fault: null,
      });
      expect(received).toHaveLength(1);
      // As OpenTelemetry's conventions for HTTP say: a client's span fails for a status of 400 or more.
      expect(telemetry.spans[0]?.failure).toEqual(status >= 400 ? { type: String(status) } : undefined);
    },
  );

  it("answers a one-way operation's 202 without a body", async () => {
    const { port, received } = await serve(answering(202, ''));
    const response = await connector({ address: at(port) }).do({ operation: 'Notify', body: { message: 'hi' } });
    expect(response).toMatchObject({ status: 202, body: null, fault: null });
    expect(textAt(received[0]?.body ?? '', 'urn:crm', 'message')).toBe('hi');
  });

  it("leaves out what the response's schema doesn't declare, saying where", async () => {
    const { port } = await serve(
      answering(
        200,
        envelope(
          SOAP11,
          '<GetCustomerResponse xmlns="urn:crm"><GetCustomerResult><name>Ada</name><balance>1</balance><vip>true</vip></GetCustomerResult></GetCustomerResponse>',
        ),
      ),
    );
    const response = await connector({ address: at(port) }).do({ operation: 'GetCustomer', body: { customerId: 7 } });

    expect(response.body).toEqual({ GetCustomerResult: { name: 'Ada', balance: '1', tags: [] } });
    expect(emitted).toEqual([
      ['call.completed', expect.objectContaining({ ignored: ['GetCustomerResponse/GetCustomerResult/vip'] })],
    ]);
  });

  it.each([
    [
      'a value of the wrong kind',
      envelope(
        SOAP11,
        '<GetCustomerResponse xmlns="urn:crm"><GetCustomerResult><name>Ada</name><balance>lots</balance></GetCustomerResult></GetCustomerResponse>',
      ),
    ],
    ['a success without an envelope', '<html>ok</html>'],
    ['XML with a document type declaration', `<!DOCTYPE x [<!ENTITY a "b">]>${CUSTOMER.replace(/^<\?xml[^>]*>/, '')}`],
    ['an envelope of the other version', envelope(SOAP12, '<GetCustomerResponse xmlns="urn:crm"/>')],
  ])('fails with SOAP_INVALID_RESPONSE for %s', async (_what, body) => {
    const { port } = await serve(answering(200, body));
    const error = await failure(
      connector({ address: at(port) }).do({ operation: 'GetCustomer', body: { customerId: 7 } }),
    );
    expect(error.code).toBe('SOAP_INVALID_RESPONSE');
    expect(error.message).toMatch(/^SoapConnector 'crm': /);
    expect(emitted).toEqual([
      [
        'call.failed',
        { operation: 'GetCustomer', code: 'SOAP_INVALID_RESPONSE', error: error.message, duration: expect.any(Number) },
      ],
    ]);
  });

  it('fails with SOAP_INVALID_RESPONSE for a response larger than maxBodySize, or deeper than maxDepth', async () => {
    const { port } = await serve(answering(200, CUSTOMER));
    const large = await failure(
      connector({ address: at(port), maxBodySize: 100 }).do({ operation: 'GetCustomer', body: { customerId: 7 } }),
    );
    expect(large.message).toContain('larger than 100 bytes');
    const deep = await failure(
      connector({ address: at(port), maxDepth: 3 }).do({ operation: 'GetCustomer', body: { customerId: 7 } }),
    );
    expect(deep.code).toBe('SOAP_INVALID_RESPONSE');
  });

  it.each([
    [{}, 'the request has no operation'],
    [{ operation: 'Nope' }, 'CustomerServiceSoap has no operation Nope; it has GetCustomer, Notify'],
    [{ operation: 'GetCustomer' }, 'body is required'],
    [{ operation: 'GetCustomer', body: { customerId: 'seven' } }, "doesn't fit the operation"],
    [{ operation: 'GetCustomer', body: { customer: 7 } }, "doesn't fit the operation"],
    [{ operation: 'GetCustomer', body: { customerId: 7 }, headers: 'x' }, 'headers must be an object'],
    [{ operation: 'GetCustomer', body: { customerId: 7 }, headers: { Other: '<x' } }, "doesn't fit the operation"],
    [
      { operation: 'GetCustomer', body: { customerId: 7 }, httpHeaders: { SOAPAction: 'x' } },
      "httpHeaders.SOAPAction is the connector's own",
    ],
    [{ operation: 'GetCustomer', body: { customerId: 7 }, timeout: 0 }, 'timeout must be a whole number, 1 or more'],
  ])('refuses %j before anything is sent', async (request, message) => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    const error = await failure(connector({ address: at(port) }).do(request as never));
    expect(error.code).toBe('SOAP_INVALID_REQUEST');
    expect(error.message).toContain(message);
    expect(received).toEqual([]);
    expect(emitted).toEqual([['call.failed', expect.objectContaining({ code: 'SOAP_INVALID_REQUEST' })]]);
    expect(telemetry.spans).toEqual([]);
  });

  it('lists every problem of a body that does not fit, by its path, never with its value', async () => {
    const { port } = await serve(answering(200, CUSTOMER));
    const error = await failure(
      connector({ address: at(port) }).do({ operation: 'GetCustomer', body: { customerId: 'secret-value', other: 1 } }),
    );
    expect(error.problems.length).toBeGreaterThanOrEqual(2);
    expect(error.problems.join(' ')).not.toContain('secret-value');
  });

  it("tries a call again that surely wasn't sent, for any operation, and reports each retry", async () => {
    const port = await closedPort();
    const error = await failure(
      connector({ address: at(port), retryCount: 2 }).do({ operation: 'GetCustomer', body: { customerId: 7 } }),
    );
    expect(error.code).toBe('SOAP_UNAVAILABLE');
    expect(error.message).toContain("can't be reached");
    expect(emitted.map(([name]) => name)).toEqual(['call.retried', 'call.retried', 'call.failed']);
    expect(emitted[0]).toEqual(['call.retried', { operation: 'GetCustomer', attempt: 1, error: expect.any(String) }]);
    expect(telemetry.spans.map((span) => [span.name, span.attributes['tessere.attempt'], span.failure])).toEqual([
      ['SoapConnector(@crm)', undefined, { type: 'SOAP_UNAVAILABLE' }],
      ['SoapConnector(@crm)', 2, { type: 'SOAP_UNAVAILABLE' }],
      ['SoapConnector(@crm)', 3, { type: 'SOAP_UNAVAILABLE' }],
    ]);
  });

  it('tries a call that may have been sent again only for an operation in idempotent', async () => {
    const { port, received } = await serve((_received, response, index) => {
      if (index < 1) {
        response.socket?.destroy();
        return;
      }
      answering(200, CUSTOMER)(_received, response, index);
    });
    const once = connector({ address: at(port) });
    expect((await failure(once.do({ operation: 'GetCustomer', body: { customerId: 7 } }))).code).toBe(
      'SOAP_UNAVAILABLE',
    );
    expect(received).toHaveLength(1);

    received.length = 0;
    const { port: other, received: again } = await serve((_received, response, index) => {
      if (index < 1) {
        response.writeHead(503, { 'content-type': 'text/html' });
        response.end('<html>Busy</html>');
        return;
      }
      answering(200, CUSTOMER)(_received, response, index);
    });
    emitted = [];
    const response = await connector({ address: at(other), idempotent: ['GetCustomer'] }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });
    expect(response.body).toMatchObject({ GetCustomerResult: { name: 'Ada' } });
    expect(again).toHaveLength(2);
    expect(emitted).toEqual([
      ['call.retried', expect.objectContaining({ attempt: 1 })],
      ['call.completed', expect.objectContaining({ attempts: 2 })],
    ]);
  });

  it('gives each attempt its own nonce, timestamp and message id', async () => {
    const { port, received } = await serve((_received, response, index) => {
      if (index < 1) {
        response.writeHead(502, { 'content-type': 'text/plain' });
        response.end('Bad gateway');
        return;
      }
      answering(200, CUSTOMER)(_received, response, index);
    });
    await connector({
      address: at(port),
      idempotent: ['GetCustomer'],
      addressing: true,
      security: { usernameToken: { username: 'u', password: 'p', passwordType: 'digest' }, timestamp: {} },
    }).do({ operation: 'GetCustomer', body: { customerId: 7 } });

    const [first, second] = received.map((request) => request.body);
    expect(textAt(defined(first), WSSE, 'Nonce')).not.toBe(textAt(defined(second), WSSE, 'Nonce'));
    expect(textAt(defined(first), WSA, 'MessageID')).not.toBe(textAt(defined(second), WSA, 'MessageID'));
    expect(find(defined(second), WSU, 'Timestamp')).toHaveLength(1);
  });

  it("fails with SOAP_TIMEOUT for a call longer than its timeout, or the step's", async () => {
    const { port } = await serve(() => undefined);
    const slow = connector({ address: at(port), timeout: 60_000, retryCount: 0 });
    const error = await failure(slow.do({ operation: 'GetCustomer', body: { customerId: 7 }, timeout: 50 }));
    expect([error.code, error.message]).toEqual([
      'SOAP_TIMEOUT',
      "SoapConnector 'crm': the call took longer than 50 ms",
    ]);
    const quick = connector({ address: at(port), timeout: 50 });
    expect((await failure(quick.do({ operation: 'GetCustomer', body: { customerId: 7 } }))).code).toBe('SOAP_TIMEOUT');
  });

  it('never tries a call again that times out, whatever retryCount and idempotent say', async () => {
    const { port, received } = await serve(() => undefined);
    const error = await failure(
      connector({ address: at(port), timeout: 50, retryCount: 2, retryDelay: 1, idempotent: ['GetCustomer'] }).do({
        operation: 'GetCustomer',
        body: { customerId: 7 },
      }),
    );
    expect(error.code).toBe('SOAP_TIMEOUT');
    expect(emitted.map(([name]) => name)).toEqual(['call.failed']);
    expect(received.length).toBeLessThanOrEqual(1);
  });

  it('ends the calls still going with SOAP_CANCELLED when it closes', async () => {
    const { port, received } = await serve(() => undefined);
    const made_ = connector({ address: at(port) });
    const pending = failure(made_.do({ operation: 'GetCustomer', body: { customerId: 7 } }));
    while (received.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await made_.close();
    expect((await pending).code).toBe('SOAP_CANCELLED');
    expect((await failure(made_.do({ operation: 'GetCustomer', body: { customerId: 7 } }))).code).toBe(
      'SOAP_CANCELLED',
    );
  });

  it("connects with TLS, checking the server's certificate against tlsCa, and shows its own", async () => {
    const { port } = await serve(answering(200, CUSTOMER), true);
    const settings = { address: at(port, '/crm', 'https'), tlsCa: CA, serverName: 'localhost', retryCount: 0 };
    const response = await connector({ ...settings, tlsCert: CLIENT_CERT, tlsKey: CLIENT_KEY }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });
    expect(response.body).toMatchObject({ GetCustomerResult: { name: 'Ada' } });
    expect((await failure(connector(settings).do({ operation: 'GetCustomer', body: { customerId: 7 } }))).code).toBe(
      'SOAP_UNAVAILABLE',
    );
    expect(
      (
        await failure(
          connector({ ...settings, tlsCa: undefined, tlsCert: CLIENT_CERT, tlsKey: CLIENT_KEY }).do({
            operation: 'GetCustomer',
            body: { customerId: 7 },
          }),
        )
      ).code,
    ).toBe('SOAP_UNAVAILABLE');
  });

  it('sends a username token with its password as text', async () => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    await connector({ address: at(port), security: { usernameToken: { username: 'crm-user', password: 'pw' } } }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });

    const body = received[0]?.body ?? '';
    const [security] = find(body, WSSE, 'Security');
    expect(attributeOf(defined(security), 'mustUnderstand', SOAP11)).toBe('1');
    expect(textAt(body, WSSE, 'Username')).toBe('crm-user');
    const [password] = find(body, WSSE, 'Password');
    expect(textOf(defined(password))).toBe('pw');
    expect(attributeOf(defined(password), 'Type')).toMatch(/#PasswordText$/);
  });

  it('sends a username token with the digest of its password, a nonce and the time', async () => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    await connector({
      address: at(port, '/crm', 'http'),
      security: { usernameToken: { username: 'crm-user', password: 'pw', passwordType: 'digest' } },
    }).do({ operation: 'GetCustomer', body: { customerId: 7 } });

    const body = received[0]?.body ?? '';
    const [password] = find(body, WSSE, 'Password');
    expect(attributeOf(defined(password), 'Type')).toMatch(/#PasswordDigest$/);
    const nonce = defined(textAt(body, WSSE, 'Nonce'));
    const created = defined(textAt(body, WSU, 'Created'));
    expect(textOf(defined(password))).toBe(passwordDigest(nonce, created, 'pw'));
    expect(body).not.toContain('>pw<');
  });

  it('sends a timestamp that expires after its ttl, 5 minutes if not given', async () => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    await connector({ address: at(port), security: { timestamp: { ttl: 60_000 } } }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });
    await connector({ address: at(port), security: { timestamp: {} } }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });

    const lifetime = (body: string): number => {
      const [timestamp] = find(body, WSU, 'Timestamp');
      const [created, expires] = childElements(defined(timestamp)).map((element) => Date.parse(textOf(element)));
      return defined(expires) - defined(created);
    };
    expect(received.map((request) => lifetime(request.body))).toEqual([60_000, 300_000]);
  });

  it("sends WS-Addressing's headers with addressing, the operation's action, and reads the answer's", async () => {
    const { port, received } = await serve(
      answering(
        200,
        envelope(
          SOAP12,
          '<r:GetCustomerResponse xmlns:r="urn:crm"><r:GetCustomerResult><r:name>Ada</r:name><r:balance>0</r:balance></r:GetCustomerResult></r:GetCustomerResponse>',
          `<a:Action xmlns:a="${WSA}" s:mustUnderstand="1">urn:crm/GetCustomerResponse</a:Action><a:RelatesTo xmlns:a="${WSA}">urn:uuid:x</a:RelatesTo>`,
        ),
        'application/soap+xml',
      ),
    );
    const response = await connector({ address: at(port), endpoint: 'CustomerServiceSoap12', addressing: true }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });

    const body = received[0]?.body ?? '';
    expect(textAt(body, WSA, 'Action')).toBe('urn:crm/GetCustomer');
    expect(textAt(body, WSA, 'To')).toBe(at(port));
    expect(textAt(body, WSA, 'MessageID')).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(textAt(body, WSA, 'Address')).toBe(`${WSA}/anonymous`);
    expect(response.headers).toEqual({});
  });

  it('sends Basic credentials with auth', async () => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    await connector({ address: at(port), auth: { type: 'basic', username: 'crm', password: 'pw' } }).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });
    expect(received[0]?.headers.authorization).toBe(`Basic ${Buffer.from('crm:pw').toString('base64')}`);
  });

  it("carries the trace on in the HTTP headers, in place of a step's own, and records a client span named for the connector as the script reaches it, and its duration", async () => {
    const { port, received } = await serve(answering(200, CUSTOMER));
    const made_ = connector({ address: at(port) });
    await telemetry
      .handle('ConnectorStep', 'customer')
      .span('ConnectorStep(customer)', {}, () =>
        made_.do({ operation: 'GetCustomer', body: { customerId: 7 }, httpHeaders: { TraceParent: 'mine' } }),
      );

    const traceparent = received[0]?.headers.traceparent;
    expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    const [step, span] = telemetry.spans;
    expect(span).toMatchObject({
      name: 'SoapConnector(@crm)',
      kind: 'client',
      parentSpanId: step?.spanId,
      attributes: {
        'tessere.component.type': 'SoapConnector',
        'tessere.component.id': 'crm',
        'tessere.block.type': 'SoapConnector',
        'tessere.block.id': 'crm',
        'code.file.path': 'shop.tess',
        'code.line.number': 12,
        'rpc.system': 'soap',
        'rpc.service': 'CustomerService',
        'rpc.method': 'GetCustomer',
        'http.response.status_code': 200,
        'server.address': '127.0.0.1',
        'server.port': port,
        'tessere.soap.version': '1.1',
      },
      failure: undefined,
    });
    expect(traceparent).toContain(span?.spanId);
    expect(telemetry.measurements).toEqual([
      expect.objectContaining({
        instrument: 'rpc.client.call.duration',
        attributes: expect.objectContaining({
          'rpc.system': 'soap',
          'rpc.method': 'GetCustomer',
          'http.response.status_code': 200,
          'tessere.component.id': 'crm',
        }),
      }),
    ]);
    expect(telemetry.measurements[0]?.attributes).not.toHaveProperty('error.type');
  });

  it('records no telemetry while it is off, and sends no trace', async () => {
    // Handles that are off still record what they are asked for.
    const off = new RecordingTelemetry(false);
    const { port, received } = await serve(answering(200, CUSTOMER));
    const response = await connector({ address: at(port) }, off).do({
      operation: 'GetCustomer',
      body: { customerId: 7 },
    });

    expect(response.status).toBe(200);
    expect(off.spans).toEqual([]);
    expect(off.measurements).toEqual([]);
    expect(received[0]?.headers.traceparent).toBeUndefined();
  });
});

describe('capture of calls (OBS-012, OBS-014)', () => {
  // The operator names credential headers too, which are never captured.
  const HEADERS = ['x-request-id', 'x-served-by', 'x-tenant', 'authorization', 'x-api-key'];

  const FAULT = envelope(
    SOAP11,
    '<s:Fault><faultcode>s:Client</faultcode><faultstring xml:lang="en-US">No such customer</faultstring><detail><c:CustomerNotFound xmlns:c="urn:crm"><c:customerId>7</c:customerId></c:CustomerNotFound></detail></s:Fault>',
  );

  const capturing = (options: ConstructorParameters<typeof RecordingTelemetry>[1]) =>
    new RecordingTelemetry(true, options);

  it('captures what each attempt sent and got back, the HTTP headers by name, and never a credential', async () => {
    const recording = capturing({ capture: ['calls'], when: 'always', headers: HEADERS });
    const { port } = await serve(answering(200, CUSTOMER));
    await connector(
      {
        address: at(port),
        headers: { CorrelationId: 'from-config' },
        httpHeaders: { 'X-Tenant': 'acme', 'X-API-Key': 'k3y' },
        auth: { username: 'ann', password: 'pa55' },
      },
      recording,
    ).do({ operation: 'GetCustomer', body: { customerId: 7 }, httpHeaders: { 'X-Request-Id': 'call-1' } });

    const [span] = recording.spans;
    expect(span?.attributes).toEqual(
      expect.objectContaining({
        'http.request.header.x-tenant': ['acme'],
        'http.request.header.x-request-id': ['call-1'],
        'tessere.soap.request.headers': '{"CorrelationId":"from-config"}',
        'tessere.rpc.request.body': '{"customerId":7}',
        'http.response.header.x-served-by': ['crm-1'],
        'tessere.rpc.response.body': '{"GetCustomerResult":{"tags":["vip"],"name":"Ada","balance":"12.50"}}',
      }),
    );
    const names = Object.keys(span?.attributes ?? {});
    expect(names.filter((name) => /authorization|api-key/.test(name))).toEqual([]);
    expect(JSON.stringify(span?.attributes)).not.toMatch(/k3y|pa55|YW5uOnBhNTU/);
    expect(span?.captured.map(({ kind }) => kind)).toEqual(['calls']);
  });

  it("captures under 'failed' only on an attempt that failed, a fault as the answer's body", async () => {
    const recording = capturing({ capture: ['calls'], headers: HEADERS });
    let answer = answering(200, CUSTOMER);
    const { port } = await serve((received, response, index) => {
      answer(received, response, index);
    });
    const made_ = connector({ address: at(port) }, recording);
    await made_.do({ operation: 'GetCustomer', body: { customerId: 7 } });
    expect(recording.captureCalls).toBe(1);
    expect(recording.capturesBuilt).toBe(0);

    answer = answering(500, FAULT);
    await made_.do({ operation: 'GetCustomer', body: { customerId: 7 } });

    const [succeeded, failed] = recording.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['tessere.rpc.request.body']);
    expect(failed?.attributes).toEqual(
      expect.objectContaining({
        'tessere.rpc.request.body': '{"customerId":7}',
        'http.response.header.x-served-by': ['crm-1'],
      }),
    );
    expect(JSON.parse(String(failed?.attributes['tessere.rpc.response.body']))).toMatchObject({
      name: 'CustomerNotFound',
      code: 'Sender',
      reason: 'No such customer',
      detail: { customerId: 7 },
    });
    expect(recording.capturesBuilt).toBe(1);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    const { port } = await serve(answering(200, CUSTOMER));
    const other = capturing({ capture: ['params', 'results', 'outputs'], when: 'always' });
    await connector({ address: at(port) }, other).do({ operation: 'GetCustomer', body: { customerId: 7 } });
    expect(other.captureCalls).toBe(0);
    expect(other.spans[0]?.attributes).not.toHaveProperty(['tessere.rpc.request.body']);

    const off = new RecordingTelemetry(false, { capture: 'all', when: 'always', headers: HEADERS });
    await connector({ address: at(port) }, off).do({ operation: 'GetCustomer', body: { customerId: 7 } });
    expect(off.captureCalls).toBe(0);
    expect(off.capturesBuilt).toBe(0);
    expect(off.spans).toEqual([]);
  });

  it('captures the causes of the error an attempt that got no answer failed with', async () => {
    const recording = capturing({ capture: ['calls'] });
    const port = await closedPort();
    await expect(
      connector({ address: at(port), retryCount: 0 }, recording).do({
        operation: 'GetCustomer',
        body: { customerId: 7 },
      }),
    ).rejects.toMatchObject({ code: 'SOAP_UNAVAILABLE' });

    expect(recording.spans[0]?.attributes['tessere.error.causes']).toEqual(
      expect.arrayContaining([expect.stringMatching(/ECONNREFUSED/)]),
    );
  });
});
