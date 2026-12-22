import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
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
import { RecordingDebugger, RecordingTelemetry, SENSITIVE_MASK, WorkflowParamsError } from '@tessere/core';
import type { SoapClientOptions, SoapVersion } from '@tessere/soap';
import { NS, readWsdl, SoapClient } from '@tessere/soap';
import type { SoapHandlerOptions } from './SoapHandler';
import { SoapHandler } from './SoapHandler';
import type { SoapListenerConfig } from './SoapListener';
import { SoapListener } from './SoapListener';
import type { SoapResponderOptions } from './SoapResponder';
import { ReplyError, SoapResponder } from './SoapResponder';
import { SoapRoute } from './SoapRoute';
import { AgentCall, WorkflowCall } from './WorkflowCall';

// The listener serves on a free port, and a SOAP client of the test's own,
// or plain posts of XML written here, call it (NFR-017), so that the server
// reads XML it didn't write. The runtime is a stand-in, which starts
// executions as it does.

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

// A service whose messages an empty value fits: a call of an empty element,
// answered with one of optional elements only.
const STATUS = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:status" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:status">
  <wsdl:types><xs:schema targetNamespace="urn:status" elementFormDefault="qualified">
    <xs:element name="Ping"><xs:complexType/></xs:element>
    <xs:element name="Pong"><xs:complexType><xs:sequence><xs:element name="note" type="xs:string" minOccurs="0"/></xs:sequence></xs:complexType></xs:element>
  </xs:schema></wsdl:types>
  <wsdl:message name="PingIn"><wsdl:part name="parameters" element="tns:Ping"/></wsdl:message>
  <wsdl:message name="PongOut"><wsdl:part name="parameters" element="tns:Pong"/></wsdl:message>
  <wsdl:portType name="Status"><wsdl:operation name="Ping"><wsdl:input message="tns:PingIn"/><wsdl:output message="tns:PongOut"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="StatusSoap" type="tns:Status"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Ping"><soap:operation soapAction="urn:status/Ping"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="StatusService"><wsdl:port name="StatusSoap" binding="tns:StatusSoap"><soap:address location="http://internal/status"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;

// A service whose two endpoints bind port types that both have Ping, the
// second of SOAP `version`, at `path`.
function twoPortTypes(soap: 'soap' | 'soap12', path: string): string {
  const pingBinding = (name: string, type: string, prefix: string): string =>
    `<wsdl:binding name="${name}" type="tns:${type}"><${prefix}:binding transport="http://schemas.xmlsoap.org/soap/http"/>
      <wsdl:operation name="Ping"><${prefix}:operation soapAction="urn:Ping"/><wsdl:input><${prefix}:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>`;
  return `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
      xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:tns="urn:two" xmlns:xs="http://www.w3.org/2001/XMLSchema"
      targetNamespace="urn:two">
    <wsdl:types><xs:schema targetNamespace="urn:two" elementFormDefault="qualified"><xs:element name="Ping" type="xs:string"/></xs:schema></wsdl:types>
    <wsdl:message name="PingIn"><wsdl:part name="p" element="tns:Ping"/></wsdl:message>
    <wsdl:portType name="A"><wsdl:operation name="Ping"><wsdl:input message="tns:PingIn"/></wsdl:operation></wsdl:portType>
    <wsdl:portType name="B"><wsdl:operation name="Ping"><wsdl:input message="tns:PingIn"/></wsdl:operation></wsdl:portType>
    ${pingBinding('BA', 'A', 'soap')}
    ${pingBinding('BB', 'B', soap)}
    <wsdl:service name="S">
      <wsdl:port name="PA" binding="tns:BA"><soap:address location="http://x/a"/></wsdl:port>
      <wsdl:port name="PB" binding="tns:BB"><${soap}:address location="http://x${path}"/></wsdl:port>
    </wsdl:service>
  </wsdl:definitions>`;
}

const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const WSU = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const WSA = 'http://www.w3.org/2005/08/addressing';
const PLACE = '<PlaceOrder xmlns="urn:orders"><sku>A</sku><quantity>2</quantity></PlaceOrder>';
const ORDER = { sku: 'A', quantity: 2 };
const PLACING = { operation: 'PlaceOrder', body: ORDER, headers: { Correlation: 'c-1' } };

function envelope(version: SoapVersion, body: string, header = ''): string {
  const ns = version === '1.1' ? NS.soap11 : NS.soap12;
  return `<s:Envelope xmlns:s="${ns}">${header === '' ? '' : `<s:Header>${header}</s:Header>`}<s:Body>${body}</s:Body></s:Envelope>`;
}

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

const answering = (result: unknown) => contextOf(resolverOf(() => Promise.resolve(result)).resolve);

// A run-time expression, as the script's compiled ones are.
const expr = (fn: (values: Record<string, unknown>) => unknown): IResolver => ({
  resolve: (context) => Promise.resolve().then(() => fn(context)),
});
const failing = (message: string): IResolver => ({ resolve: () => Promise.reject(new Error(message)) });

type Values = Record<string, Record<string, unknown> | undefined>;

const placeOrder = (): WorkflowCall =>
  new WorkflowCall(
    'place-order',
    expr((values) => {
      const { request, headers, soap, httpHeaders, config, session } = values as Values;
      return {
        ...request,
        correlation: headers?.Correlation,
        version: soap?.version,
        endpoint: soap?.endpoint,
        operation: soap?.operation,
        requestId: httpHeaders?.['x-request-id'],
        region: config?.region,
        session: session?.id,
      };
    }),
  );

const placed = (options: SoapResponderOptions = {}): SoapResponder =>
  new SoapResponder({
    id: 'placed',
    body: expr((values) => ({ orderId: (values as Values).workflow?.orderId })),
    headers: expr((values) => ({ Correlation: `c-${String((values as Values).workflow?.orderId)}` })),
    httpHeaders: expr(() => ({ 'x-served-by': 'orders-1', 'x-retry': 0 })),
    ...options,
  });

const outOfStock = (): SoapResponder =>
  new SoapResponder({
    id: 'out-of-stock',
    condition: expr((values) => (values as Values).workflow?.missing !== undefined),
    fault: expr((values) => ({
      name: 'OutOfStock',
      reason: 'Some items are out of stock',
      detail: { sku: (values as Values).workflow?.missing },
    })),
  });

// A responder whose condition never holds, for a handler that only keeps
// values in vars, and lets the next one answer.
const never = (): SoapResponder => new SoapResponder({ condition: expr(() => false) });

const placeRoute = (
  responders: SoapResponder[] = [outOfStock(), placed()],
  call: Omit<SoapHandlerOptions, 'responders'> = { workflow: placeOrder() },
): SoapRoute => new SoapRoute('place', 'PlaceOrder', [new SoapHandler({ ...call, responders })]);

let events: Events;
let records: [string, string, Record<string, unknown> | undefined][];
let telemetry: RecordingTelemetry;
let started: SoapListener[];
let clients: SoapClient[];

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

type ListenerOptions = {
  responders?: SoapResponder[];
  handlers?: SoapHandler[];
  session?: IResolver;
  traced?: readonly string[] | Readonly<Record<string, IResolver>>;
  debug?: RecordingDebugger;
  source?: SourceLocation;
};

function listenerOf(
  config: Partial<SoapListenerConfig> = {},
  routes: SoapRoute[] = [placeRoute()],
  options: ListenerOptions = {},
): SoapListener {
  const listener = new SoapListener(
    'orders',
    { port: 0, host: '127.0.0.1', wsdl: ORDERS, drainTimeout: 1_000, ...config },
    logger(),
    events,
    {
      description: 'The shop',
      session: options.session,
      traced: options.traced,
      telemetry: telemetry.handle('SoapListener', 'orders'),
      debug: options.debug?.handle('SoapListener', 'orders'),
      source: options.source,
    },
  );
  listener.setHandlers(options.handlers);
  listener.setResponders(options.responders);
  listener.setRoutes(routes);
  started.push(listener);
  return listener;
}

// Starts the listener, and gives the port it listens on.
async function startOf(listener: SoapListener, context: ListenerContext): Promise<number> {
  await listener.start(context);
  const port = records.filter(([, message]) => message === 'The SOAP listener started').at(-1)?.[2]?.port;
  if (typeof port !== 'number') {
    throw new Error('The listener logged no port');
  }
  return port;
}

const contract = readWsdl([ORDERS]);

function clientOf(port: number, version: SoapVersion = '1.1', options: Partial<SoapClientOptions> = {}): SoapClient {
  const endpoint = contract.service.endpoints.find((candidate) => candidate.version === version);
  if (endpoint === undefined) {
    throw new Error(`No endpoint of SOAP ${version}`);
  }
  const client = new SoapClient({
    what: 'The test client',
    contract,
    endpoint,
    address: `http://127.0.0.1:${String(port)}/orders`,
    retryCount: 0,
    ...options,
  });
  clients.push(client);
  return client;
}

type Posted = { status: number; headers: Record<string, string | string[] | undefined>; text: string };

function post(
  port: number,
  body: string,
  options: { headers?: Record<string, string>; method?: string; path?: string; signal?: AbortSignal } = {},
): Promise<Posted> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: options.path ?? '/orders',
        method: options.method ?? 'POST',
        headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: '"urn:PlaceOrder"', ...options.headers },
        signal: options.signal,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text: Buffer.concat(chunks).toString(),
          });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

describe('SoapListener', () => {
  it('has its id, type, description, config and routes', () => {
    const route = placeRoute();
    const listener = listenerOf({}, [route]);
    expect([listener.getId(), listener.getType(), listener.getDescription()]).toEqual([
      'orders',
      'SoapListener',
      'The shop',
    ]);
    expect(listener.getConfig()).toMatchObject({ port: 0, wsdl: ORDERS });
    expect(listener.getRoutes()).toEqual([route]);
  });

  it('refuses settings it cannot serve with', () => {
    const make = (config: Partial<SoapListenerConfig>) => () => listenerOf(config);
    expect(make({ port: 70_000 })).toThrow("SoapListener 'orders': port must be a whole number from 1 to 65535");
    for (const name of ['drainTimeout', 'maxBodySize', 'maxDepth', 'clockSkew'] as const) {
      expect(make({ [name]: -1 })).toThrow(`SoapListener 'orders': ${name} must be a whole number`);
    }
    expect(make({ path: 'orders' })).toThrow('path must start with /');
    expect(make({ publicUrl: 'ftp://x' })).toThrow('publicUrl must be an http: or https: URL');
    expect(make({ tlsKey: 'k' })).toThrow("SoapListener 'orders'");
    expect(make({ wsdl: [] })).toThrow("wsdl must be the WSDL's text");
    expect(make({ wsdl: '<x' })).toThrow(expect.objectContaining({ code: 'SOAP_INVALID_WSDL' }));
    expect(make({ wsdl: '<x' })).toThrow("SoapListener 'orders': ");
    expect(make({ wsdl: ORDERS, service: 'Other' })).toThrow("SoapListener 'orders'");
    const noSoap = ORDERS.replace(/<wsdl:port [\s\S]*?<\/wsdl:port>/g, '');
    expect(make({ wsdl: noSoap })).toThrow('the service OrderService has no endpoint of SOAP 1.1 or 1.2 over HTTP');
    // Two endpoints of SOAP 1.1 at one path, with different port types.
    expect(make({ wsdl: twoPortTypes('soap', '/a') })).toThrow("SoapListener 'orders'");
  });

  it("writes the WSDL's warnings to the system log", () => {
    const jms = ORDERS.replace(
      '<wsdl:service name="OrderService">',
      `<wsdl:binding name="Jms" type="tns:Orders"><soap:binding transport="http://www.w3.org/2010/soapjms/"/></wsdl:binding>
      <wsdl:service name="OrderService"><wsdl:port name="JmsPort" binding="tns:Jms"><soap:address location="jms:queue"/></wsdl:port>`,
    );
    listenerOf({ wsdl: jms });
    expect(records.filter(([level]) => level === 'warn')).toEqual([
      [
        'warn',
        "The listener's WSDL: The port JmsPort is bound to SOAP over http://www.w3.org/2010/soapjms/, not HTTP, and isn't served or called",
        { listener: 'orders' },
      ],
    ]);
  });

  it('refuses routes of operations it does not have, of one operation twice, and of one id twice', () => {
    const handler = new SoapHandler({ responders: [placed()] });
    const route = (id: string, operation: string) => new SoapRoute(id, operation, [handler]);
    const two =
      (routes: SoapRoute[], wsdl = ORDERS) =>
      () =>
        listenerOf({ wsdl }, routes);
    expect(two([route('a', 'Cancel')])).toThrow(
      "SoapListener 'orders', route 'a': Cancel isn't an operation of its endpoints: PlaceOrder, Notify",
    );
    expect(two([route('a', 'PlaceOrder'), route('b', 'PlaceOrder')])).toThrow(
      "SoapListener 'orders': the routes 'a' and 'b' both serve Soap11/PlaceOrder",
    );
    expect(two([route('a', 'PlaceOrder'), route('a', 'Notify')])).toThrow(
      "SoapListener 'orders' has two routes with the id 'a'",
    );
    expect(two([route('a', 'Soap12/PlaceOrder'), route('b', 'PlaceOrder')])).toThrow(
      "the routes 'a' and 'b' both serve Soap12/PlaceOrder",
    );
    expect(two([route('a', 'Nowhere/PlaceOrder')])).toThrow(
      "route 'a': Nowhere isn't an endpoint it serves: Soap11, Soap12",
    );
    expect(two([route('a', 'Soap11/Cancel')])).toThrow(
      "route 'a': Cancel isn't an operation of Soap11: PlaceOrder, Notify",
    );
    const twoTypes = twoPortTypes('soap12', '/b');
    expect(two([route('a', 'Ping')], twoTypes)).toThrow(
      "route 'a': the endpoints PA, PB have operations Ping of different port types: name one as <endpoint>/Ping",
    );
    expect(two([route('a', 'PA/Ping'), route('b', 'PB/Ping')], twoTypes)).not.toThrow();
    listenerOf().setRoutes(undefined);
  });

  it('refuses responders of the listener without an id, or two of one id', () => {
    const listener = listenerOf();
    expect(() => {
      listener.setResponders([new SoapResponder()]);
    }).toThrow("SoapListener 'orders': a responder of the listener needs an id");
    expect(() => {
      listener.setResponders([new SoapResponder({ id: 'x' }), new SoapResponder({ id: 'x' })]);
    }).toThrow("SoapListener 'orders' has two responders with the id 'x'");
  });

  it.each(['1.1', '1.2'] as const)(
    'answers a call of SOAP %s with the workflow its route calls, and the first responder whose condition holds',
    async (version) => {
      const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: '7' }));
      const port = await startOf(listenerOf(), contextOf(resolve));
      const client = clientOf(port, version, {
        headers: { Correlation: 'c-1' },
        httpHeaders: { 'x-request-id': 'r-1' },
      });
      const response = await client.call({ operation: 'PlaceOrder', body: ORDER });
      const endpoint = version === '1.1' ? 'Soap11' : 'Soap12';

      expect(response).toMatchObject({
        status: 200,
        body: { orderId: '7' },
        headers: { Correlation: 'c-7' },
        fault: null,
      });
      expect([response.httpHeaders['x-served-by'], response.httpHeaders['x-retry']]).toEqual(['orders-1', '0']);
      expect(calls).toEqual([
        [
          'place-order',
          {
            ...ORDER,
            correlation: 'c-1',
            version,
            endpoint,
            operation: 'PlaceOrder',
            requestId: 'r-1',
            region: 'eu',
            session: 's1',
          },
        ],
      ]);
      expect(events.names()).toEqual([
        'operation.unimplemented',
        'operation.unimplemented',
        'request.received',
        'request.completed',
      ]);
      expect(events.data('operation.unimplemented')).toEqual([
        { endpoint: 'Soap11', operation: 'Notify' },
        { endpoint: 'Soap12', operation: 'Notify' },
      ]);
      expect(events.data('request.completed')).toEqual([
        {
          route: 'place',
          endpoint,
          operation: 'PlaceOrder',
          version,
          workflow: 'place-order',
          responder: 'placed',
          status: 200,
          duration: expect.any(Number),
        },
      ]);
    },
  );

  it("answers with a fault of the operation's, its detail a value of its element, or a fault of the script's own", async () => {
    const listener = listenerOf({}, [
      placeRoute(),
      new SoapRoute('notify', 'Notify', [
        new SoapHandler({
          responders: [
            new SoapResponder({
              id: 'refused',
              fault: expr(() => ({ code: 'Client', reason: 'No', subcodes: ['Refused'], role: null, lang: 'en-GB' })),
            }),
          ],
        }),
      ]),
    ]);
    const outOfStockReply = await listener.inject(answering({ missing: 'A' }), PLACING);
    expect(outOfStockReply).toMatchObject({
      status: 500,
      body: null,
      fault: { name: 'OutOfStock', code: 'Receiver', reason: 'Some items are out of stock', detail: { sku: 'A' } },
    });
    const refused = await listener.inject(answering({}), {
      operation: 'Notify',
      version: '1.2',
      body: { message: 'hi' },
    });
    expect(refused).toMatchObject({
      status: 400,
      fault: { name: null, code: 'Sender', subcodes: ['{urn:orders}Refused'], reason: 'No', lang: 'en-GB' },
    });
    expect(events.data('request.completed')).toEqual([
      expect.objectContaining({ responder: 'out-of-stock', status: 500, fault: 'Receiver' }),
      expect.objectContaining({ route: 'notify', responder: 'refused', status: 400, fault: 'Sender' }),
    ]);
  });

  it('answers a one-way operation 202, without a body', async () => {
    const listener = listenerOf({}, [
      new SoapRoute('notify', 'Notify', [
        new SoapHandler({ workflow: new WorkflowCall('notify', undefined), responders: [new SoapResponder()] }),
      ]),
    ]);
    const { calls, resolve } = resolverOf(() => Promise.resolve(null));
    const reply = await listener.inject(contextOf(resolve), { operation: 'Notify', body: { message: 'hi' } });
    expect(reply).toEqual({ status: 202, body: null, fault: null, headers: null, httpHeaders: expect.any(Object) });
    expect(calls).toEqual([['notify', undefined]]);
  });

  it("answers with the output's element, empty, for a responder without body, when its content is optional", async () => {
    const pinged = new SoapRoute('ping', 'Ping', [
      new SoapHandler({ responders: [new SoapResponder({ id: 'pong' })] }),
    ]);
    const listener = listenerOf({ wsdl: STATUS }, [pinged]);
    const reply = await listener.inject(answering({}), { operation: 'Ping' });
    expect(reply).toMatchObject({ status: 200, body: {}, fault: null });
    expect(events.data('request.completed')).toEqual([expect.objectContaining({ responder: 'pong', status: 200 })]);

    const unanswered = await listenerOf({}, [placeRoute([new SoapResponder({ id: 'empty' })])]).inject(
      answering({}),
      PLACING,
    );
    expect(unanswered).toMatchObject({ status: 500, fault: { code: 'Receiver' } });
    expect(events.data('request.failed')).toEqual([
      expect.objectContaining({ reason: 'response', responder: 'empty', problems: ['body is required'] }),
    ]);
  });

  it('calls an agent, whose result is kept as agent', async () => {
    const route = placeRoute(
      [
        new SoapResponder({
          body: expr((values) => ({ orderId: (values as Values).agent?.orderId })),
          headers: expr(() => null),
        }),
      ],
      {
        agent: new AgentCall(
          'assistant',
          expr((values) => ({ sku: (values as Values).request?.sku })),
        ),
      },
    );
    const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: '9' }));
    const reply = await listenerOf({}, [route]).inject(contextOf(resolve), PLACING);
    expect(reply).toMatchObject({ status: 200, body: { orderId: '9' } });
    expect(calls).toEqual([['assistant', { sku: 'A' }]]);
    expect(events.data('request.completed')).toEqual([expect.objectContaining({ agent: 'assistant' })]);
  });

  it('answers an operation no route serves with a Receiver fault, Not implemented', async () => {
    const reply = await listenerOf().inject(answering({}), { operation: 'Notify', body: { message: 'hi' } });
    expect(reply).toMatchObject({ status: 500, fault: { code: 'Receiver', reason: 'Not implemented' } });
    expect(events.names()).toEqual(['request.unmatched']);
    expect(events.data('request.unmatched')).toEqual([
      {
        endpoint: 'Soap11',
        operation: 'Notify',
        version: '1.1',
        status: 500,
        fault: 'Receiver',
        duration: expect.any(Number),
      },
    ]);
  });

  describe('refusing calls', () => {
    it("answers a message it can't read with a Sender fault, naming the problems only in its event", async () => {
      const port = await startOf(listenerOf(), answering({}));
      const unreadable = await post(port, '<x');
      const unfit = await post(port, envelope('1.1', '<PlaceOrder xmlns="urn:orders"><sku>A</sku></PlaceOrder>'));
      expect([unreadable.status, unfit.status]).toEqual([500, 500]);
      expect(unreadable.text).toContain('<faultcode>soap:Client</faultcode>');
      expect(unfit.text).toContain("The request message doesn't fit the operation");
      expect(unfit.text).not.toContain('quantity');
      expect(events.data('request.rejected')).toEqual([
        { reason: 'xml', problems: [expect.any(String)], status: 500, fault: 'Sender', duration: expect.any(Number) },
        {
          route: 'place',
          operation: 'PlaceOrder',
          reason: 'message',
          problems: ['PlaceOrder/quantity: is required, and missing'],
          status: 500,
          fault: 'Sender',
          duration: expect.any(Number),
        },
      ]);
      expect(events.names().filter((name) => name.startsWith('request.'))).toEqual([
        'request.rejected',
        'request.rejected',
      ]);
    });

    it("answers MustUnderstand for a header it doesn't understand, and VersionMismatch for another version", async () => {
      const port = await startOf(listenerOf(), answering({}));
      const header = '<x:Secret xmlns:x="urn:x" s:mustUnderstand="1">no</x:Secret>';
      const misunderstood = await post(port, envelope('1.1', PLACE, header));
      const mismatched = await post(port, envelope('1.2', PLACE));
      expect(misunderstood.text).toContain('MustUnderstand');
      expect(mismatched.text).toContain('VersionMismatch');
      expect(events.data('request.rejected')).toMatchObject([
        { reason: 'must-understand', status: 500, fault: 'MustUnderstand' },
        { reason: 'version', status: 500, fault: 'VersionMismatch' },
      ]);
    });

    it('answers a request that is not SOAP as HTTP, outside any execution', async () => {
      const context = answering({});
      const port = await startOf(listenerOf({ maxBodySize: 1_000 }), context);
      const answers = [
        await post(port, '', { method: 'GET' }),
        await post(port, PLACE, { headers: { 'content-type': 'application/json' } }),
        await post(port, 'x'.repeat(2_000)),
        await post(port, PLACE, { path: '/elsewhere' }),
        await post(port, '', { method: 'GET', path: '/orders?wsdl' }),
      ];
      expect(answers.map(({ status }) => status)).toEqual([405, 415, 413, 404, 405]);
      expect(context.runs).toEqual([]);
      expect(events.data('request.rejected').map(({ reason, status }) => [reason, status])).toEqual([
        ['method', 405],
        ['media-type', 415],
        ['size', 413],
        ['method', 405],
      ]);
      expect(events.data('request.unmatched')).toEqual([
        { path: '/elsewhere', status: 404, duration: expect.any(Number) },
      ]);
    });

    it("refuses WS-Security it doesn't support, and a message that expired, with their subcodes", async () => {
      const port = await startOf(listenerOf(), answering({}));
      const token = `<wsse:Security xmlns:wsse="${WSSE}"><wsse:BinarySecurityToken>AA==</wsse:BinarySecurityToken></wsse:Security>`;
      const expired = `<wsse:Security xmlns:wsse="${WSSE}" xmlns:wsu="${WSU}"><wsu:Timestamp><wsu:Created>2020-01-01T00:00:00Z</wsu:Created><wsu:Expires>2020-01-01T00:05:00Z</wsu:Expires></wsu:Timestamp></wsse:Security>`;
      const unsupported = await post(port, envelope('1.1', PLACE, token));
      const late = await post(port, envelope('1.1', PLACE, expired));
      expect(unsupported.text).toContain('UnsupportedSecurityToken');
      expect(late.text).toContain('MessageExpired');
      expect(events.data('request.rejected').map(({ reason }) => reason)).toEqual(['security', 'security']);
    });

    it('answers with the responders of the listener in place of its own faults, reading what was wrong', async () => {
      const responders = [
        new SoapResponder({
          id: 'sender',
          fault: expr((values) => ({
            reason: 'Check your request',
            detail: `<problems xmlns="urn:orders">${String((values.problems as unknown[]).length)}</problems>`,
          })),
          httpHeaders: expr((values) => ({ 'x-operation': String((values as Values).soap?.operation) })),
        }),
        new SoapResponder({ id: 'must-understand', condition: expr(() => false) }),
        new SoapResponder({ id: 'not-implemented', fault: expr(() => ({ reason: 'Not here' })) }),
        new SoapResponder({ id: 'other', body: expr(() => ({})) }),
      ];
      const listener = listenerOf({}, [placeRoute()], { responders });
      const port = await startOf(listener, answering({}));
      const unfit = await post(port, envelope('1.1', '<PlaceOrder xmlns="urn:orders"/>'));
      const misunderstood = await post(
        port,
        envelope('1.1', PLACE, '<x:Secret xmlns:x="urn:x" s:mustUnderstand="1">no</x:Secret>'),
      );
      const notify = await post(port, envelope('1.1', '<Notify xmlns="urn:orders"><message>hi</message></Notify>'), {
        headers: { soapaction: '"urn:Notify"' },
      });
      expect(unfit.status).toBe(500);
      expect(unfit.text).toContain('<faultstring>Check your request</faultstring>');
      expect(unfit.text).toContain('>2</problems>');
      expect(unfit.headers['x-operation']).toBe('PlaceOrder');
      expect(misunderstood.text).toContain('MustUnderstand');
      expect(notify.text).toContain('Not here');
      expect(events.data('request.rejected')).toMatchObject([
        { reason: 'message', responder: 'sender', fault: 'Sender' },
        { reason: 'must-understand', fault: 'MustUnderstand' },
      ]);
      expect(events.data('request.rejected')[1]).not.toHaveProperty('responder');
      expect(events.data('request.unmatched')).toMatchObject([{ operation: 'Notify', responder: 'not-implemented' }]);
    });

    it('answers the plain Receiver fault when a responder of the listener fails, or gives what a fault cannot be', async () => {
      const responders = [
        new SoapResponder({ id: 'sender', body: expr(() => ({})) }),
        new SoapResponder({ id: 'not-implemented', fault: failing('No fault') }),
      ];
      const listener = listenerOf({}, [placeRoute()], { responders });
      const port = await startOf(listener, answering({}));
      const unfit = await post(port, envelope('1.1', '<PlaceOrder xmlns="urn:orders"/>'));
      const reply = await listener.inject(answering({}), { operation: 'Notify', body: { message: 'hi' } });
      expect(unfit.text).toContain('The request could not be answered');
      expect(reply).toMatchObject({ status: 500, fault: { reason: 'The request could not be answered' } });
      expect(events.data('request.failed')).toEqual([
        {
          route: 'place',
          operation: 'PlaceOrder',
          reason: 'response',
          responder: 'sender',
          problems: ['a refused call is answered with a fault', "a fault can't be given with a body"],
          status: 500,
          fault: 'Receiver',
          duration: expect.any(Number),
        },
        {
          endpoint: 'Soap11',
          operation: 'Notify',
          version: '1.1',
          reason: 'responder',
          responder: 'not-implemented',
          error: 'No fault',
          status: 500,
          fault: 'Receiver',
          duration: expect.any(Number),
        },
      ]);
    });
  });

  describe('failing calls', () => {
    const failedOf = async (route: SoapRoute, context: ListenerContext) => {
      const reply = await listenerOf({}, [route]).inject(context, PLACING);
      expect(reply).toMatchObject({
        status: 500,
        fault: { code: 'Receiver', reason: 'The request could not be answered' },
      });
      return events.data('request.failed').at(-1);
    };

    it('answers the Receiver fault to parameters that cannot be mapped, or that the workflow rejects', async () => {
      const unmapped = placeRoute(undefined, { workflow: new WorkflowCall('place-order', failing('No such name')) });
      expect(await failedOf(unmapped, answering({}))).toMatchObject({ reason: 'mapping', error: 'No such name' });
      const problem = { path: '/quantity', message: 'must be positive' };
      const rejected = new WorkflowParamsError('place-order', [problem]);
      const context = contextOf(resolverOf(() => Promise.reject(rejected)).resolve);
      expect(await failedOf(placeRoute(), context)).toMatchObject({
        reason: 'parameters',
        problems: [problem],
        workflow: 'place-order',
      });
    });

    it('answers the Receiver fault when the workflow fails, a store fails, or no handler answers', async () => {
      const broken = contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve);
      expect(await failedOf(placeRoute(), broken)).toMatchObject({ reason: 'workflow', workflow: 'place-order' });
      expect(await failedOf(placeRoute([placed()], { store: failing('No store') }), answering({}))).toMatchObject({
        reason: 'store',
        error: 'No store',
      });
      expect(await failedOf(placeRoute([placed()], { store: expr(() => 'x') }), answering({}))).toMatchObject({
        reason: 'store',
        error: 'The store of a handler must give an object',
      });
      expect(await failedOf(placeRoute([never()]), answering({}))).toMatchObject({ reason: 'responder' });
    });

    it("answers the Receiver fault when a responder fails, or gives what doesn't fit, saying what doesn't", async () => {
      const failingBody = new SoapResponder({ id: 'r', body: failing('No body') });
      expect(await failedOf(placeRoute([failingBody]), answering({}))).toMatchObject({
        reason: 'responder',
        responder: 'r',
        error: 'No body',
      });
      expect(await failedOf(placeRoute([placed()]), answering({ orderId: 'seven' }))).toMatchObject({
        reason: 'response',
        responder: 'placed',
        problems: [expect.stringContaining('orderId')],
      });
      const badHeaders = new SoapResponder({ id: 'h', httpHeaders: expr(() => ({ 'x-a': {} })) });
      expect(await failedOf(placeRoute([badHeaders]), answering({}))).toMatchObject({
        reason: 'response',
        problems: ['httpHeaders.x-a: must be a text'],
      });
    });

    it('answers with the responder of the listener that replaces the Receiver fault, reading the problems', async () => {
      const responders = [
        new SoapResponder({
          id: 'receiver',
          fault: expr((values) => ({ reason: `Try again: ${(values.problems as string[]).join(', ')}` })),
        }),
      ];
      const listener = listenerOf({}, [placeRoute([placed()])], { responders });
      const reply = await listener.inject(answering({ orderId: 'seven' }), PLACING);
      expect(reply).toMatchObject({
        status: 500,
        fault: { code: 'Receiver', reason: expect.stringMatching(/^Try again: .*orderId/) },
      });
      expect(events.data('request.failed')).toMatchObject([{ reason: 'response', responder: 'receiver' }]);
    });

    it("answers the Receiver fault when something the script didn't cause fails, and logs its error", async () => {
      const reply = await listenerOf().inject(contextOf(resolverOf(() => Promise.resolve({})).resolve, true), PLACING);
      expect(reply).toMatchObject({ status: 500, fault: { code: 'Receiver' } });
      expect(events.data('request.failed')).toMatchObject([{ reason: 'internal', route: 'place' }]);
      expect(records.find(([level]) => level === 'error')).toEqual([
        'error',
        'A SOAP call failed unexpectedly',
        expect.objectContaining({ listener: 'orders', operation: 'PlaceOrder', error: 'The store is gone' }),
      ]);
    });

    it('answers the Receiver fault when an execution cannot be started, and logs why', async () => {
      const context: ListenerContext = {
        ...answering({}),
        execute: () => Promise.reject(new Error('No executions')),
      };
      const port = await startOf(listenerOf(), context);
      const called = await post(port, envelope('1.1', PLACE));
      const refused = await post(port, '<x');
      expect([called.status, refused.status]).toEqual([500, 500]);
      expect(events.data('request.failed')).toEqual([
        { operation: 'PlaceOrder', reason: 'internal', status: 500, duration: expect.any(Number) },
        { reason: 'internal', status: 500, duration: expect.any(Number) },
      ]);
      expect(records.filter(([level]) => level === 'error')).toHaveLength(2);
    });
  });

  describe('handlers', () => {
    // The listener's handler that refuses a call without a username token,
    // and keeps its username for the handlers after it.
    const checkUser = (): SoapHandler =>
      new SoapHandler({
        id: 'check-user',
        store: expr((values) => {
          const security = (values as Values).security as { usernameToken: { username: string } | null };
          return { username: security.usernameToken?.username, other: undefined };
        }),
        responders: [
          new SoapResponder({
            id: 'unauthenticated',
            condition: expr((values) => (values as Values).vars?.username === undefined),
            fault: expr(() => ({ code: 'Sender', reason: 'A username token is required' })),
          }),
          never(),
        ],
      });

    it('runs them in order until one answers, each seeing what those before it kept in vars', async () => {
      const check = checkUser();
      const route = new SoapRoute('place', 'PlaceOrder', [
        check,
        new SoapHandler({
          workflow: new WorkflowCall(
            'place-order',
            expr((values) => ({ username: (values as Values).vars?.username })),
          ),
          responders: [placed()],
        }),
      ]);
      const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: '1' }));
      const listener = listenerOf({}, [route]);
      const refused = await listener.inject(contextOf(resolve), PLACING);
      const answered = await listener.inject(contextOf(resolve), {
        ...PLACING,
        security: { usernameToken: { username: 'ann', password: 'secret' } },
      });
      expect(refused).toMatchObject({ status: 500, fault: { code: 'Sender', reason: 'A username token is required' } });
      expect(answered).toMatchObject({ status: 200, body: { orderId: '1' } });
      expect(calls).toEqual([['place-order', { username: 'ann' }]]);
      expect(events.data('request.completed')).toMatchObject([
        { handler: 'check-user', responder: 'unauthenticated', fault: 'Sender' },
        { responder: 'placed', workflow: 'place-order' },
      ]);
    });

    it('runs the next handler when none of the responders of a handler that calls answers, without its result', async () => {
      const route = new SoapRoute('place', 'PlaceOrder', [
        new SoapHandler({
          workflow: placeOrder(),
          store: expr((values) => ({ first: (values as Values).workflow?.orderId })),
          responders: [never()],
        }),
        new SoapHandler({
          responders: [
            new SoapResponder({
              body: expr((values) => ({
                orderId: (values as Values).workflow === undefined ? (values as Values).vars?.first : '0',
              })),
            }),
          ],
        }),
      ]);
      const reply = await listenerOf({}, [route]).inject(answering({ orderId: '1' }), PLACING);
      expect(reply).toMatchObject({ status: 200, body: { orderId: '1' } });
    });
  });

  it('reads the username token, as text or as its digest, and WS-Addressing, and answers with RelatesTo', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: '1' }));
    const route = placeRoute([placed()], {
      workflow: new WorkflowCall(
        'place-order',
        expr((values) => ({ security: (values as Values).security, addressing: (values as Values).addressing })),
      ),
    });
    const listener = listenerOf({}, [route], {
      session: expr((values) => ({ messageId: (values as Values).addressing?.messageId })),
    });
    const context = contextOf(resolve);
    await listener.inject(context, {
      ...PLACING,
      security: {
        usernameToken: { username: 'ann', password: 'secret', passwordType: 'digest' },
        timestamp: { ttl: 60_000 },
      },
      addressing: true,
    });
    await listener.inject(context, { ...PLACING, security: { usernameToken: { username: 'bob', password: 'pw' } } });
    expect(calls[0]?.[1]).toMatchObject({
      security: {
        usernameToken: {
          username: 'ann',
          passwordType: 'digest',
          nonce: expect.any(String),
          created: expect.any(String),
        },
        timestamp: { created: expect.any(String), expires: expect.any(String) },
      },
      addressing: { action: 'urn:PlaceOrder', messageId: expect.stringMatching(/^urn:uuid:/) },
    });
    expect(calls[0]?.[1]).not.toMatchObject({ security: { usernameToken: { password: 'secret' } } });
    expect(calls[1]?.[1]).toMatchObject({
      security: { usernameToken: { username: 'bob', password: 'pw', passwordType: 'text' }, timestamp: null },
      addressing: null,
    });
    expect(context.runs[0]?.values.session).toEqual({ id: 's1', messageId: expect.stringMatching(/^urn:uuid:/) });

    const port = await startOf(listener, context);
    const addressed = `<wsa:Action xmlns:wsa="${WSA}">urn:PlaceOrder</wsa:Action><wsa:MessageID xmlns:wsa="${WSA}">urn:uuid:m-1</wsa:MessageID><c:Correlation xmlns:c="urn:orders">c</c:Correlation>`;
    const answer = await post(port, envelope('1.1', PLACE, addressed));
    expect(answer.status).toBe(200);
    expect(answer.text).toMatch(/RelatesTo[^>]*>urn:uuid:m-1</);
  });

  it('maps a session from the call, and reports a mapping that fails', async () => {
    const listener = listenerOf({}, [placeRoute()], { session: failing('No session') });
    await listener.inject(answering({ orderId: '1' }), PLACING);
    const port = await startOf(listener, answering({}));
    await post(port, '<x');
    expect(events.data('session.unmapped')).toEqual([
      { route: 'place', operation: 'PlaceOrder', error: 'No session' },
      { error: 'No session' },
    ]);
  });

  it('puts the session values traced names on the span, and only those (LSN-011)', async () => {
    const session = expr((values) => ({
      correlationId: (values as Values).httpHeaders?.['x-correlation-id'],
      customer: 'Ada',
    }));
    const port = await startOf(
      listenerOf({}, [placeRoute()], { session, traced: ['correlationId'] }),
      answering({ orderId: '1' }),
    );
    await clientOf(port).call({ operation: 'PlaceOrder', body: ORDER, httpHeaders: { 'x-correlation-id': 'c-1' } });

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1', 'tessere.session.correlationId': 'c-1' });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
    expect(telemetry.measurements.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain(
      'tessere.session.correlationId',
    );
  });

  it("records a server span for each call, named for the listener, which continues the caller's trace, and its duration", async () => {
    const port = await startOf(listenerOf({}, undefined, { source: at(2) }), answering({ orderId: '1' }));
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const client = clientOf(port);
    await client.call({
      operation: 'PlaceOrder',
      body: ORDER,
      headers: { Correlation: 'c' },
      httpHeaders: { traceparent: `00-${traceId}-b7ad6b7169203331-01` },
    });
    await client.call({ operation: 'Notify', body: { message: 'hi' } });
    await post(port, envelope('1.1', '<PlaceOrder xmlns="urn:orders"/>'));
    await post(port, '<x');

    expect(telemetry.named('SoapListener(orders)')).toEqual([
      expect.objectContaining({
        name: 'SoapListener(orders)',
        kind: 'server',
        traceId,
        parentSpanId: 'b7ad6b7169203331',
        remoteParent: true,
        attributes: expect.objectContaining({
          'tessere.component.type': 'SoapListener',
          'tessere.component.id': 'orders',
          'tessere.block.type': 'SoapListener',
          'tessere.block.id': 'orders',
          'code.file.path': '/app/index.tess',
          'code.line.number': 3,
          'rpc.system': 'soap',
          'rpc.service': 'OrderService',
          'rpc.method': 'PlaceOrder',
          'http.response.status_code': 200,
          'server.port': port,
          'tessere.soap.version': '1.1',
          'tessere.session.id': 's1',
          'tessere.route.id': 'place',
        }),
        failure: undefined,
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({
          'rpc.method': 'Notify',
          'tessere.soap.fault': 'Receiver',
          'http.response.status_code': 500,
        }),
        failure: { type: 'Receiver' },
      }),
      // A Sender fault is the client's to handle: the server didn't fail.
      expect.objectContaining({
        attributes: expect.objectContaining({ 'rpc.method': 'PlaceOrder', 'tessere.soap.fault': 'Sender' }),
        failure: undefined,
      }),
      // A call whose operation isn't known has no rpc.method.
      expect.objectContaining({
        attributes: expect.not.objectContaining({ 'rpc.method': expect.anything() }),
        failure: undefined,
      }),
    ]);
    expect(telemetry.spans.every((span) => span.endTime !== undefined)).toBe(true);
    expect(telemetry.measurements.map((measurement) => [measurement.instrument, measurement.attributes])).toEqual([
      [
        'rpc.server.call.duration',
        expect.objectContaining({
          'rpc.method': 'PlaceOrder',
          'http.response.status_code': 200,
          'tessere.component.id': 'orders',
        }),
      ],
      ['rpc.server.call.duration', expect.objectContaining({ 'rpc.method': 'Notify', 'error.type': 'Receiver' })],
      ['rpc.server.call.duration', expect.not.objectContaining({ 'error.type': expect.anything() })],
      ['rpc.server.call.duration', expect.not.objectContaining({ 'rpc.method': expect.anything() })],
    ]);
  });

  it('records no telemetry while it is off', async () => {
    // Its handles still record what they are asked for, so any span or measurement shows.
    telemetry = new RecordingTelemetry(false);
    const handler = new SoapHandler({ id: 'place', workflow: placeOrder(), responders: [outOfStock(), placed()] });
    const listener = listenerOf({}, [new SoapRoute('place', 'PlaceOrder', [handler])], {
      handlers: [handler],
      responders: [new SoapResponder({ id: 'not-implemented', condition: expr(() => true) })],
      source: at(2),
    });
    expect(await listener.inject(answering({ orderId: '1' }), PLACING)).toMatchObject({ status: 200 });
    await listener.inject(answering({}), { operation: 'Notify', body: { message: 'hi' } });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('sends nothing to a client that went away, and says so', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const context = contextOf(
      resolverOf(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ).resolve,
    );
    const port = await startOf(listenerOf(), context);
    const controller = new AbortController();
    const posting = post(port, envelope('1.1', PLACE), { signal: controller.signal });
    await sleep(100);
    controller.abort();
    await expect(posting).rejects.toThrow();
    await sleep(50);
    finish({ orderId: 'late' });
    await sleep(50);
    expect(events.names().filter((name) => name.startsWith('request.'))).toEqual([
      'request.received',
      'request.cancelled',
    ]);
    expect(events.data('request.cancelled')).toEqual([
      {
        route: 'place',
        endpoint: 'Soap11',
        operation: 'PlaceOrder',
        version: '1.1',
        workflow: 'place-order',
        duration: expect.any(Number),
      },
    ]);
  });

  it('publishes its WSDL only when told to', async () => {
    const port = await startOf(listenerOf({ publishWsdl: true }), answering({}));
    const wsdl = await post(port, '', { method: 'GET', path: '/orders?wsdl' });
    expect(wsdl.status).toBe(200);
    expect(wsdl.text).toContain(`location="http://127.0.0.1:${String(port)}/orders"`);
    expect(events.data('wsdl.served')).toEqual([{ document: 'wsdl', status: 200, duration: expect.any(Number) }]);
  });

  it('serves HTTPS, and gives a call the certificate of its client, which requireClientCert requires', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ orderId: '1' }));
    const route = placeRoute([placed()], {
      workflow: new WorkflowCall(
        'place-order',
        expr((values) => ({ client: (values as Values).client })),
      ),
    });
    const listener = listenerOf({ tlsCert: SERVER_CERT, tlsKey: SERVER_KEY, tlsCa: CA, requireClientCert: true }, [
      route,
    ]);
    const port = await startOf(listener, contextOf(resolve));
    const client = clientOf(port, '1.1', {
      address: `https://localhost:${String(port)}/orders`,
      tls: { tlsCa: CA, tlsCert: CLIENT_CERT, tlsKey: CLIENT_KEY },
      headers: { Correlation: 'c' },
    });
    expect(await client.call({ operation: 'PlaceOrder', body: ORDER })).toMatchObject({ status: 200 });
    expect(calls[0]?.[1]).toMatchObject({ client: { certificate: { subject: { CN: 'tessere-client' } } } });
    const anonymous = clientOf(port, '1.1', {
      address: `https://localhost:${String(port)}/orders`,
      tls: { tlsCa: CA },
    });
    await expect(anonymous.call({ operation: 'PlaceOrder', body: ORDER })).rejects.toMatchObject({
      code: 'SOAP_UNAVAILABLE',
    });
    expect(records.find(([, message]) => message === 'The SOAP listener started')?.[2]).toMatchObject({ tls: true });
  });

  it('logs when it starts and stops, and refuses to start twice', async () => {
    const listener = listenerOf();
    const context = answering({});
    const port = await startOf(listener, context);
    await expect(listener.start(context)).rejects.toThrow("SoapListener 'orders' is already started");
    await listener.stop();
    await listener.stop();
    expect(records.map(([level, message, data]) => [level, message, data])).toEqual([
      [
        'info',
        'The SOAP listener started',
        {
          listener: 'orders',
          host: '127.0.0.1',
          port,
          service: 'OrderService',
          endpoints: ['Soap11 (SOAP 1.1)', 'Soap12 (SOAP 1.2)'],
        },
      ],
      ['info', 'The SOAP listener stopped', { listener: 'orders' }],
    ]);
    await startOf(listener, context);
  });

  it('fails to start, naming the address, on a port it cannot listen on', async () => {
    const port = await startOf(listenerOf(), answering({}));
    await expect(listenerOf({ port }).start(answering({}))).rejects.toThrow(`127.0.0.1:${String(port)}`);
  });

  it('lets the calls in progress finish when it stops, and cuts them off after the drain timeout', async () => {
    const context = contextOf(resolverOf(() => new Promise(() => undefined)).resolve);
    const listener = listenerOf({ drainTimeout: 50 });
    const port = await startOf(listener, context);
    const posting = post(port, envelope('1.1', PLACE)).catch((error: unknown) => error);
    await sleep(50);
    await listener.stop();
    expect(await posting).toHaveProperty('code', 'ECONNRESET');
    expect(records.find(([level]) => level === 'warn')).toEqual([
      'warn',
      'Calls still in progress were cut off after the drain timeout',
      { listener: 'orders', drainTimeout: 50, connections: 1 },
    ]);
  });

  it.each<[string, Partial<SoapListenerConfig>]>([
    ['HTTP', {}],
    ['TLS', { tlsCert: SERVER_CERT, tlsKey: SERVER_KEY }],
  ])('closes a connection that has carried no call when it stops, over %s, rather than wait for it', async (_, tls) => {
    const listener = listenerOf({ ...tls, drainTimeout: 2_000 });
    const port = await startOf(listener, answering({}));
    const spare =
      tls.tlsCert === undefined
        ? netConnect(port, '127.0.0.1')
        : tlsConnect({ host: '127.0.0.1', port, ca: CA, servername: 'localhost' });
    const closed = new Promise<void>((resolve) => {
      spare.on('error', () => undefined);
      spare.on('close', () => {
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      spare.once(tls.tlsCert === undefined ? 'connect' : 'secureConnect', () => {
        resolve();
      });
    });
    await new Promise((resolve) => setImmediate(resolve));
    const started = Date.now();
    await listener.stop();
    await closed;
    expect(records.filter(([level]) => level === 'warn')).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  describe('inject', () => {
    it('handles a call as one it receives, without listening, in either version, and gives its answer', async () => {
      const listener = listenerOf();
      const reply = await listener.inject(answering({ orderId: '3' }), {
        ...PLACING,
        version: '1.2',
        httpHeaders: { 'x-request-id': 'r-1' },
      });
      expect(reply).toEqual({
        status: 200,
        body: { orderId: '3' },
        fault: null,
        headers: { Correlation: 'c-3' },
        httpHeaders: expect.objectContaining({ 'x-served-by': 'orders-1' }),
      });
      expect(events.data('request.completed')).toMatchObject([{ version: '1.2', endpoint: 'Soap12' }]);
    });

    it("refuses a call it can't send, as a client couldn't send it", async () => {
      const listener = listenerOf();
      const context = answering({});
      const refused = (event: unknown) => listener.inject(context, event);
      await expect(refused(null)).rejects.toThrow("SoapListener 'orders' takes a call with its operation");
      await expect(refused({ operation: 'PlaceOrder', version: '1.3' })).rejects.toThrow(
        "SoapListener 'orders' serves no endpoint of SOAP 1.3",
      );
      await expect(refused({ operation: 'Cancel' })).rejects.toThrow(
        "SoapListener 'orders': Cancel isn't an operation of Soap11: PlaceOrder, Notify",
      );
      await expect(refused({ operation: 'PlaceOrder', body: { sku: 1 } })).rejects.toThrow(
        "SoapListener 'orders' can't send the call: ",
      );
      await expect(refused({ ...PLACING, headers: 'x' })).rejects.toThrow("the call's headers must be an object");
      await expect(refused({ ...PLACING, httpHeaders: { a: 1 } })).rejects.toThrow(
        "the call's httpHeaders must be texts, by name",
      );
      await expect(refused({ ...PLACING, security: { usernameToken: { username: 'a' } } })).rejects.toThrow(
        "the call's security.usernameToken has a username and a password",
      );
      await expect(refused({ ...PLACING, security: { timestamp: { ttl: 0 } } })).rejects.toThrow(
        "the call's security.timestamp.ttl must be a whole number",
      );
      expect(context.runs).toEqual([]);
    });
  });
});

describe('spans that mirror the script (OBS-011)', () => {
  const component = { 'tessere.component.type': 'SoapListener', 'tessere.component.id': 'orders' };
  const NOTIFY = { operation: 'Notify', body: { message: 'hi' } };

  it('has a span for the route, each handler and each responder tried, with the result of its condition, and none for those not tried', async () => {
    const inside: (string | undefined)[] = [];
    const { resolve } = resolverOf(() => {
      inside.push(telemetry.current()?.spanId);
      return Promise.resolve({ orderId: '1' });
    });
    const route = new SoapRoute(
      'place',
      'PlaceOrder',
      [
        new SoapHandler({
          id: 'check',
          responders: [new SoapResponder({ id: 'denied', condition: expr(() => false), fault: expr(() => ({})) })],
          source: at(6),
        }),
        new SoapHandler({
          workflow: placeOrder(),
          responders: [outOfStock(), placed({ source: at(12) }), new SoapResponder({ id: 'fallback' })],
        }),
        new SoapHandler({ id: 'never', responders: [placed()] }),
      ],
      { source: at(4) },
    );
    const reply = await listenerOf({}, [route], { source: at(2) }).inject(contextOf(resolve), PLACING);
    expect(reply.status).toBe(200);

    expect(tree()).toEqual([
      ['SoapListener(orders)', undefined, undefined],
      ['Route(place)', 'SoapListener(orders)', undefined],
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
      'tessere.block.type': 'SoapListener',
      'tessere.block.id': 'orders',
      'code.line.number': 3,
      'rpc.service': 'OrderService',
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

  it("mirrors a Receiver fault of a responder's on the route's span, and fails no block", async () => {
    const reply = await listenerOf().inject(answering({ missing: 'A' }), PLACING);
    expect(reply).toMatchObject({ status: 500, fault: { code: 'Receiver' } });
    expect(tree()).toEqual([
      ['SoapListener(orders)', undefined, { type: 'Receiver' }],
      ['Route(place)', 'SoapListener(orders)', { type: 'Receiver' }],
      ['Handler', 'Route(place)', undefined],
      ['Responder(out-of-stock)', 'Handler', undefined],
    ]);
  });

  it("names the listener's own handlers and responders that a route reaches through an alias with their @, where they are defined", async () => {
    const denied = new SoapResponder({
      id: 'denied',
      condition: expr((values) => (values as Values).httpHeaders?.['x-caller'] === 'blocked'),
      fault: expr(() => ({ code: 'Sender', reason: 'Not for you' })),
      source: at(30),
    });
    const accepted = new SoapResponder({ id: 'accepted', source: at(24) });
    const check = new SoapHandler({ id: 'check', responders: [denied, accepted], source: at(20) });
    const routes = [new SoapRoute('notify', 'Notify', [check]), new SoapRoute('place', 'PlaceOrder', [check])];
    const listener = listenerOf({}, routes, { handlers: [check], responders: [denied] });
    expect(await listener.inject(answering({}), NOTIFY)).toMatchObject({ status: 202 });
    expect(await listener.inject(answering({}), { ...PLACING, httpHeaders: { 'x-caller': 'blocked' } })).toMatchObject({
      status: 500,
      fault: { code: 'Sender' },
    });

    // One name and one line for each alias, in each route that reaches it. A
    // responder of the listener's handler that isn't the listener's own is
    // named as its handler writes it.
    expect(tree()).toEqual([
      ['SoapListener(orders)', undefined, undefined],
      ['Route(notify)', 'SoapListener(orders)', undefined],
      ['Handler(@check)', 'Route(notify)', undefined],
      ['Responder(@denied)', 'Handler(@check)', undefined],
      ['Responder(accepted)', 'Handler(@check)', undefined],
      ['SoapListener(orders)', undefined, undefined],
      ['Route(place)', 'SoapListener(orders)', undefined],
      ['Handler(@check)', 'Route(place)', undefined],
      ['Responder(@denied)', 'Handler(@check)', undefined],
    ]);
    expect(telemetry.named('Handler(@check)')[0]?.attributes).toMatchObject({
      'tessere.block.type': 'Handler',
      'tessere.block.id': 'check',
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

  it("has a span for a responder that replaces a fault of the listener's own where the listener gives it, named without @", async () => {
    const notImplemented = new SoapResponder({
      id: 'not-implemented',
      fault: expr(() => ({ reason: 'Not here' })),
      source: at(50),
    });
    const sender = new SoapResponder({ id: 'sender', fault: expr(() => ({ reason: 'Check your request' })) });
    const receiver = new SoapResponder({
      id: 'receiver',
      condition: expr((values) => (values as Values).httpHeaders?.['x-replace'] === 'yes'),
      fault: expr(() => ({ reason: 'Try again' })),
      source: at(60),
    });
    const routes = [
      placeRoute(),
      // A handler reaches the replacement through an alias too.
      new SoapRoute('notify', 'Notify', [new SoapHandler({ responders: [receiver] })]),
    ];
    const context = contextOf(resolverOf(() => Promise.reject(new Error('the workflow failed'))).resolve);
    const port = await startOf(listenerOf({}, routes, { responders: [notImplemented, sender, receiver] }), context);
    const client = clientOf(port);
    const replacing = { httpHeaders: { 'x-replace': 'yes' } };

    expect(await client.call({ ...PLACING, ...replacing })).toMatchObject({ fault: { reason: 'Try again' } });
    expect(await client.call(PLACING)).toMatchObject({ fault: { reason: 'The request could not be answered' } });
    expect(await client.call({ ...NOTIFY, ...replacing })).toMatchObject({ fault: { reason: 'Try again' } });
    // A message that doesn't fit its operation, which the route takes.
    expect((await post(port, envelope('1.1', '<PlaceOrder xmlns="urn:orders"/>'))).text).toContain(
      'Check your request',
    );
    // One whose operation isn't known.
    expect((await post(port, '<x')).text).toContain('Check your request');
    expect(
      await listenerOf({}, [placeRoute()], { responders: [notImplemented] }).inject(answering({}), NOTIFY),
    ).toMatchObject({ fault: { reason: 'Not here' } });

    const failed = { type: 'Error', message: 'the workflow failed' };
    expect(tree()).toEqual([
      // One for a call that failed is the child of the handler that called it.
      ['SoapListener(orders)', undefined, { type: 'Receiver' }],
      ['Route(place)', 'SoapListener(orders)', { type: 'Receiver' }],
      ['Handler', 'Route(place)', failed],
      ['Responder(receiver)', 'Handler', undefined],
      // Its condition doesn't hold: the listener's own fault answers.
      ['SoapListener(orders)', undefined, { type: 'Receiver' }],
      ['Route(place)', 'SoapListener(orders)', { type: 'Receiver' }],
      ['Handler', 'Route(place)', failed],
      ['Responder(receiver)', 'Handler', undefined],
      // Reached through an alias, it is the handler's responder.
      ['SoapListener(orders)', undefined, { type: 'Receiver' }],
      ['Route(notify)', 'SoapListener(orders)', { type: 'Receiver' }],
      ['Handler', 'Route(notify)', undefined],
      ['Responder(@receiver)', 'Handler', undefined],
      // A refused call that a route takes: the child of the route's.
      ['SoapListener(orders)', undefined, undefined],
      ['Route(place)', 'SoapListener(orders)', undefined],
      ['Responder(sender)', 'Route(place)', undefined],
      // One that no route takes, and a call of an operation no route serves:
      // the child of the call's.
      ['SoapListener(orders)', undefined, undefined],
      ['Responder(sender)', 'SoapListener(orders)', undefined],
      ['SoapListener(orders)', undefined, { type: 'Receiver' }],
      ['Responder(not-implemented)', 'SoapListener(orders)', undefined],
    ]);
    const [notHere] = telemetry.named('Responder(not-implemented)');
    expect(notHere?.attributes).toMatchObject({
      'tessere.block.type': 'Responder',
      'tessere.block.id': 'not-implemented',
      'code.line.number': 51,
    });
    expect(notHere?.attributes).not.toHaveProperty(['tessere.condition']);
    expect(telemetry.named('Responder(receiver)').map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ 'tessere.condition': true, 'code.line.number': 61 }),
      expect.objectContaining({ 'tessere.condition': false }),
    ]);
  });

  it('starts the span of a call on the performance clock, which the spans under it start by', async () => {
    // A wall clock a minute ahead of the performance clock, as after its
    // host was suspended.
    const wall = jest.spyOn(Date, 'now').mockImplementation(() => performance.timeOrigin + performance.now() + 60_000);
    try {
      const { resolve } = resolverOf(() => Promise.resolve({ orderId: '1' }));
      const before = performance.timeOrigin + performance.now();
      expect((await listenerOf().inject(contextOf(resolve), PLACING)).status).toBe(200);

      const [call] = telemetry.named('SoapListener(orders)');
      const [place] = telemetry.named('Route(place)');
      expect(call?.startTime).toBeGreaterThanOrEqual(before);
      expect(call?.startTime).toBeLessThanOrEqual(place?.startTime ?? -Infinity);
    } finally {
      wall.mockRestore();
    }
  });

  it('records an error on the span of the block where it occurred, and fails the spans it passes through', async () => {
    const rejected = new WorkflowParamsError('place-order', [{ path: '/quantity', message: 'must be positive' }]);
    const unfit = { type: 'ReplyError', message: expect.stringContaining('x-a') };
    const cases: [string, SoapRoute, ListenerContext, [string, string | undefined, unknown][]][] = [
      [
        'a responder',
        placeRoute([placed({ body: failing('body') })]),
        answering({}),
        [
          ['Handler', 'Route(place)', { type: 'Error', message: 'body' }],
          ['Responder(placed)', 'Handler', { type: 'Error', message: 'body' }],
        ],
      ],
      [
        'an answer that does not fit',
        placeRoute([new SoapResponder({ id: 'h', httpHeaders: expr(() => ({ 'x-a': {} })) })]),
        answering({}),
        [
          ['Handler', 'Route(place)', unfit],
          ['Responder(h)', 'Handler', unfit],
        ],
      ],
      [
        "a handler's store",
        placeRoute([placed()], { store: failing('store') }),
        answering({}),
        [['Handler', 'Route(place)', { type: 'Error', message: 'store' }]],
      ],
      [
        "a call's parameters",
        placeRoute(undefined, { workflow: new WorkflowCall('place-order', failing('params')) }),
        answering({}),
        [['Handler', 'Route(place)', { type: 'Error', message: 'params' }]],
      ],
      [
        'parameters the workflow refuses',
        placeRoute(),
        contextOf(resolverOf(() => Promise.reject(rejected)).resolve),
        [['Handler', 'Route(place)', { type: 'WORKFLOW_INVALID_PARAMS', message: rejected.message }]],
      ],
      [
        'the run',
        placeRoute(),
        contextOf(resolverOf(() => Promise.reject(new Error('the workflow failed'))).resolve),
        [['Handler', 'Route(place)', { type: 'Error', message: 'the workflow failed' }]],
      ],
    ];
    for (const [what, route, context, inside] of cases) {
      telemetry = new RecordingTelemetry();
      const reply = await listenerOf({}, [route]).inject(context, PLACING);
      expect([what, reply.fault?.code]).toEqual([what, 'Receiver']);
      // The listener answers it with the Receiver fault, which fails its span and its route's.
      expect([what, tree()]).toEqual([
        what,
        [
          ['SoapListener(orders)', undefined, { type: 'Receiver' }],
          ['Route(place)', 'SoapListener(orders)', { type: 'Receiver' }],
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
    const listener = listenerOf({}, [placeRoute()], { debug });
    // The server answers what escapes the listener with its own Receiver fault.
    expect(await listener.inject(answering({ orderId: '1' }), PLACING)).toMatchObject({
      status: 500,
      fault: { code: 'Receiver' },
    });
    const failed = { type: 'Error', message: 'the debugger is gone' };
    expect(tree().slice(0, 2)).toEqual([
      ['SoapListener(orders)', undefined, failed],
      ['Route(place)', 'SoapListener(orders)', failed],
    ]);
  });

  it('fails the span of a replacement that fails, and of a fault the script did not cause, on the route and the call', async () => {
    const notImplemented = new SoapResponder({ id: 'not-implemented', fault: failing('No fault') });
    const listener = listenerOf({}, [placeRoute()], { responders: [notImplemented] });
    expect(await listener.inject(answering({}), NOTIFY)).toMatchObject({ fault: { code: 'Receiver' } });
    // An execution that can't keep the workflow's result: a fault the script did not cause.
    const broken = contextOf(resolverOf(() => Promise.resolve({ orderId: '1' })).resolve, true);
    expect(await listener.inject(broken, PLACING)).toMatchObject({ fault: { code: 'Receiver' } });
    expect(tree()).toEqual([
      ['SoapListener(orders)', undefined, { type: 'Receiver' }],
      ['Responder(not-implemented)', 'SoapListener(orders)', { type: 'Error', message: 'No fault' }],
      ['SoapListener(orders)', undefined, { type: 'Receiver' }],
      ['Route(place)', 'SoapListener(orders)', { type: 'Receiver' }],
      ['Handler', 'Route(place)', { type: 'Error', message: 'The store is gone' }],
    ]);
  });

  it("emits the listener's own events in the call's span, and what the route's blocks do in theirs", async () => {
    const listener = listenerOf({}, [placeRoute()], { session: failing('No session') });
    // The span each event is emitted in, which its record carries.
    const emittedIn: [string, string | undefined][] = [];
    const emit = events.emit.bind(events);
    events.emit = (name, data) => {
      emittedIn.push([name, telemetry.current()?.spanId]);
      emit(name, data);
    };
    const running: (string | undefined)[] = [];
    const context = contextOf(
      resolverOf(() => {
        running.push(telemetry.current()?.spanId);
        return Promise.resolve({ orderId: '1' });
      }).resolve,
    );
    expect(await listener.inject(context, PLACING)).toMatchObject({ status: 200 });
    await listener.inject(answering({}), NOTIFY);

    const [taken, unmatched] = telemetry.named('SoapListener(orders)');
    expect(emittedIn).toEqual([
      ['session.unmapped', taken?.spanId],
      ['request.received', taken?.spanId],
      ['request.completed', taken?.spanId],
      ['session.unmapped', unmatched?.spanId],
      ['request.unmatched', unmatched?.spanId],
    ]);
    expect(running).toEqual([telemetry.named('Handler')[0]?.spanId]);
  });

  it('logs a fault the script did not cause in the span of the call', async () => {
    const logged: (string | undefined)[] = [];
    const listener = new SoapListener(
      'orders',
      { port: 0, wsdl: ORDERS },
      {
        ...logger(),
        error: () => {
          logged.push(telemetry.current()?.spanId);
        },
      },
      events,
      { telemetry: telemetry.handle('SoapListener', 'orders') },
    );
    listener.setRoutes([placeRoute()]);
    const broken = contextOf(resolverOf(() => Promise.resolve({ orderId: '1' })).resolve, true);
    expect(await listener.inject(broken, PLACING)).toMatchObject({ fault: { code: 'Receiver' } });
    expect(logged).toEqual([telemetry.named('SoapListener(orders)')[0]?.spanId]);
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
  // What a call carries that its span may capture: a header the operator
  // names, and one that holds credentials.
  const HTTP_HEADERS = { 'x-request-id': 'r-1', authorization: 'Basic czNjcmV0' };

  // A route that refuses every call with a Sender fault, whose answer has
  // HTTP headers, one of them a cookie.
  const refusing = (): SoapRoute =>
    new SoapRoute('place', 'PlaceOrder', [
      new SoapHandler({
        responders: [
          new SoapResponder({
            id: 'refused',
            fault: expr(() => ({ code: 'Sender', reason: 'No such customer' })),
            httpHeaders: expr(() => ({ 'x-served-by': 'orders-1', 'set-cookie': 'session=1' })),
          }),
        ],
      }),
    ]);

  it("captures what a call that its route answers with a Sender fault received and answered, under 'failed', on its span, which it refuses and doesn't fail", async () => {
    telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      headers: ['X-Request-Id', 'authorization', 'x-served-by', 'set-cookie'],
    });
    const reply = await listenerOf({}, [refusing()]).inject(answering({}), {
      ...PLACING,
      httpHeaders: HTTP_HEADERS,
    });
    expect(reply.fault).toMatchObject({ code: 'Sender' });

    const [call] = telemetry.named('SoapListener(orders)');
    expect(call?.failure).toBeUndefined();
    expect(call?.refused).toBe(true);
    expect(telemetry.named('Route(place)')[0]?.refused).toBe(true);
    expect(call?.attributes).toMatchObject({
      'http.request.header.x-request-id': ['r-1'],
      'tessere.soap.request.headers': '{"Correlation":"c-1"}',
      'tessere.rpc.request.body': '{"sku":"A","quantity":2}',
      'http.response.header.x-served-by': ['orders-1'],
      'tessere.rpc.response.body': '{"code":"Sender","reason":"No such customer"}',
    });
    expect(call?.attributes).not.toHaveProperty(['tessere.soap.response.headers']);
    // Credentials never, even when the operator names them (OBS-012).
    expect(JSON.stringify(call?.attributes)).not.toMatch(/czNjcmV0|session=1|authorization|set-cookie/);
    // The route's span captures nothing of its own.
    expect(telemetry.named('Route(place)')[0]?.captured).toEqual([]);
  });

  it("refuses a call of a route's operation whose message doesn't fit, and captures the listener's fault, without a message it couldn't read", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'], headers: ['x-request-id'] });
    const port = await startOf(listenerOf(), answering({}));
    await post(port, envelope('1.1', '<PlaceOrder xmlns="urn:orders"><sku>A</sku></PlaceOrder>'), {
      headers: { 'x-request-id': 'r-2' },
    });

    const [call] = telemetry.named('SoapListener(orders)');
    expect(call?.refused).toBe(true);
    expect(telemetry.named('Route(place)')[0]?.refused).toBe(true);
    expect(call?.attributes).toMatchObject({
      'http.request.header.x-request-id': ['r-2'],
      'tessere.rpc.response.body': expect.stringContaining('"code":"Sender"') as unknown,
    });
    expect(call?.attributes).not.toHaveProperty(['tessere.rpc.request.body']);
  });

  it("captures nothing of a call answered with its message under 'failed', and builds nothing for it", async () => {
    telemetry = new RecordingTelemetry(true, { capture: 'all' });
    expect(await listenerOf().inject(answering({ orderId: '1' }), PLACING)).toMatchObject({ status: 200 });

    expect(telemetry.spans[0]?.refused).toBe(false);
    // The call's requests, and what its responder's condition read.
    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
  });

  it("captures a call answered with its message under 'always', with the header blocks and HTTP headers of its answer", async () => {
    telemetry = new RecordingTelemetry(true, { capture: ['requests'], when: 'always', headers: ['x-served-by'] });
    await listenerOf().inject(answering({ orderId: '7' }), PLACING);

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.rpc.request.body': '{"sku":"A","quantity":2}',
      'http.response.header.x-served-by': ['orders-1'],
      'tessere.soap.response.headers': '{"Correlation":"c-7"}',
      'tessere.rpc.response.body': '{"orderId":"7"}',
    });
  });

  it("captures a call that no route takes only under 'always', since anyone can send one, but one that fails as not implemented as a failure", async () => {
    for (const when of ['failed', 'always'] as const) {
      telemetry = new RecordingTelemetry(true, { capture: ['requests'], when });
      const port = await startOf(listenerOf(), answering({}));
      await post(port, '<x', { headers: { 'x-request-id': 'r-3' } });

      const [unread] = telemetry.spans;
      expect(unread?.refused).toBe(false);
      if (when === 'failed') {
        expect(telemetry.capturesBuilt).toBe(0);
      } else {
        expect(unread?.attributes['tessere.rpc.response.body']).toEqual(expect.stringContaining('"code":"Sender"'));
      }
    }
    // A call of an operation that no route serves is answered with a
    // Receiver fault, the server's, which fails its span.
    telemetry = new RecordingTelemetry(true, { capture: ['requests'] });
    await listenerOf().inject(answering({}), { operation: 'Notify', body: { message: 'hi' } });
    expect(telemetry.spans[0]).toMatchObject({ refused: false, failure: { type: 'Receiver' } });
    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.rpc.request.body': '{"message":"hi"}',
      'tessere.rpc.response.body': '{"code":"Receiver","reason":"Not implemented"}',
    });
  });

  it("keeps nothing, and makes no closure, while it doesn't capture requests, or telemetry is off", async () => {
    for (const recording of [
      new RecordingTelemetry(true, { capture: ['params', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      telemetry = recording;
      await listenerOf({}, [refusing()]).inject(answering({}), PLACING);
      expect(recording.captureCalls).toBe(0);
    }
  });

  it('keeps putting the session values that a list names on the span, as tessere.session.<name> (LSN-011)', async () => {
    const session = expr(() => ({ correlationId: 'c-1' }));
    await listenerOf({}, [placeRoute()], { session, traced: ['correlationId'] }).inject(
      answering({ orderId: '1' }),
      PLACING,
    );

    expect(telemetry.spans[0]?.attributes).toMatchObject({ 'tessere.session.correlationId': 'c-1' });
    expect(Object.keys(telemetry.spans[0]?.attributes ?? {}).some((name) => name.startsWith('tessere.traced.'))).toBe(
      false,
    );
  });

  it("puts the values of the listener's map on its span, from the call as it came in and the session, and of a route's on the route's span", async () => {
    const route = new SoapRoute(
      'place',
      'PlaceOrder',
      [new SoapHandler({ workflow: placeOrder(), responders: [placed()] })],
      {
        traced: {
          sku: reading(['request.sku'], (values) => (values as Values).request?.sku),
          order: reading(['workflow.orderId'], (values) => Number((values as Values).workflow?.orderId)),
          keys: reading(['config', 'session', 'vars', 'workflow'], (values) => Object.keys(values).sort().join(',')),
          vars: reading(['vars'], (values) => values.vars === undefined),
        },
      },
    );
    const port = await startOf(
      listenerOf({}, [route], {
        session: expr((values) => ({ correlationId: (values as Values).headers?.Correlation })),
        traced: {
          client: reading(['httpHeaders.x-client'], (values) => (values as Values).httpHeaders?.['x-client']),
          correlation: reading(['session.correlationId'], (values) => (values as Values).session?.correlationId),
          operation: reading(['soap.operation'], (values) => (values as Values).soap?.operation ?? 'unknown'),
        },
      }),
      answering({ orderId: '3' }),
    );
    await clientOf(port).call({ ...PLACING, httpHeaders: { 'x-client': 'shop' } });
    await post(port, '<x');

    const [call, unread] = telemetry.named('SoapListener(orders)');
    expect(call?.attributes).toMatchObject({
      'tessere.traced.client': 'shop',
      'tessere.traced.correlation': 'c-1',
      'tessere.traced.operation': 'PlaceOrder',
    });
    // No list, so no session values but its id.
    expect(call?.attributes).not.toHaveProperty(['tessere.session.correlationId']);
    expect(telemetry.named('Route(place)')[0]?.attributes).toMatchObject({
      'tessere.traced.sku': 'A',
      'tessere.traced.order': 3,
      // What a route's responders read, without what vars holds.
      'tessere.traced.keys': 'addressing,client,config,headers,httpHeaders,request,security,session,soap,vars,workflow',
      'tessere.traced.vars': true,
    });
    // A call that no route takes has the listener's values too.
    expect(unread?.attributes['tessere.traced.operation']).toBe('unknown');
    expect(events.names()).not.toContain('traced.failed');
  });

  it("records an HTTP header that holds credentials, all of them, the username token's password, or what may read one, that a value reads, as REDACTED", async () => {
    await listenerOf({}, [placeRoute()], {
      traced: {
        auth: reading(['httpHeaders.Authorization'], (values) => (values as Values).httpHeaders?.authorization),
        all: reading(['httpHeaders'], (values) => values.httpHeaders),
        password: reading(['security.usernameToken.password'], () => 's3cret'),
        // As password.trim() reads it.
        trimmed: reading(['security.usernameToken.password.trim'], () => 's3cret'),
        security: reading(['security'], (values) => values.security),
        user: reading(['security.usernameToken.username'], () => 'ada'),
        client: reading(['httpHeaders.x-client'], (values) => (values as Values).httpHeaders?.['x-client']),
        // As Mustache's {{#soap}}{{security.usernameToken.password}}{{/soap}}.
        section: { ...reading(['soap'], () => 's3cret'), readsComplete: false },
        code: expr(() => 's3cret'),
      },
    }).inject(answering({ orderId: '1' }), {
      ...PLACING,
      httpHeaders: { authorization: 'Basic czNjcmV0', 'x-client': 'shop' },
    });

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.traced.auth': 'REDACTED',
      'tessere.traced.all': 'REDACTED',
      'tessere.traced.password': 'REDACTED',
      'tessere.traced.trimmed': 'REDACTED',
      'tessere.traced.security': 'REDACTED',
      'tessere.traced.section': 'REDACTED',
      'tessere.traced.code': 'REDACTED',
      'tessere.traced.user': 'ada',
      'tessere.traced.client': 'shop',
    });
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name, counting each', async () => {
    const route = new SoapRoute(
      'place',
      'PlaceOrder',
      [new SoapHandler({ workflow: placeOrder(), responders: [placed()] })],
      {
        traced: { order: failing('no such value') },
      },
    );
    const listener = listenerOf({}, [route], { traced: { client: failing('no such value') } });
    for (let count = 0; count < 2; count += 1) {
      expect(await listener.inject(answering({ orderId: '1' }), PLACING)).toMatchObject({ status: 200 });
    }

    // Its data is built only if the event is written.
    expect(events.data('traced.failed').map((data) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Route(place)', name: 'order', error: { message: 'no such value' } },
      { block: 'SoapListener(orders)', name: 'client', error: { message: 'no such value' } },
    ]);
    expect(telemetry.values('tessere.traced.failures').map(({ attributes }) => attributes)).toEqual([
      { 'tessere.block.type': 'Route', 'tessere.block.id': 'place', 'tessere.traced.name': 'order' },
      { 'tessere.block.type': 'SoapListener', 'tessere.block.id': 'orders', 'tessere.traced.name': 'client' },
      { 'tessere.block.type': 'Route', 'tessere.block.id': 'place', 'tessere.traced.name': 'order' },
      { 'tessere.block.type': 'SoapListener', 'tessere.block.id': 'orders', 'tessere.traced.name': 'client' },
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
    const route = new SoapRoute(
      'place',
      'PlaceOrder',
      [new SoapHandler({ workflow: placeOrder(), responders: [placed()] })],
      {
        traced: { order: counting },
      },
    );
    await listenerOf({}, [route], { traced: { client: counting } }).inject(answering({ orderId: '1' }), PLACING);
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });

  describe('conditions', () => {
    // A workflow whose Result marks the card sensitive, and a responder whose
    // condition reads what it gave, HTTP headers, the password, vars and the
    // request.
    const PAID: Schema = {
      type: 'object',
      properties: [
        { name: 'missing', schema: { type: 'string' } },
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
      new SoapRoute('place', 'PlaceOrder', [
        new SoapHandler({
          workflow: new WorkflowCall('place-order', undefined, undefined, paid),
          responders: [
            new SoapResponder({
              id: 'refused',
              condition,
              fault: expr(() => ({ code: 'Sender', reason: 'Out of stock' })),
            }),
            placed(),
          ],
        }),
      ]);
    const reads = (...paths: string[]) =>
      reading(paths, (values) => (values as Values).workflow?.missing !== undefined);
    const answer = () => answering({ missing: 'A', card: '4111' });
    const readsOf = (name: string) => {
      const value = telemetry.named(name)[0]?.attributes['tessere.condition.reads'];
      return typeof value === 'string' && value !== 'REDACTED' ? (JSON.parse(value) as unknown) : value;
    };

    it("captures what a responder's condition read on its span, masked, under always", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const condition = reads(
        'workflow.missing',
        'workflow.card',
        'httpHeaders.authorization',
        'httpHeaders.x-request-id',
        'security.usernameToken.password',
        'vars.token',
        'request.sku',
      );
      await listenerOf({}, [checked(condition)]).inject(answer(), {
        ...PLACING,
        httpHeaders: HTTP_HEADERS,
        security: { usernameToken: { username: 'ann', password: 's3cret' } },
      });

      expect(readsOf('Responder(refused)')).toEqual({
        'workflow.missing': 'A',
        'workflow.card': SENSITIVE_MASK,
        'httpHeaders.authorization': 'REDACTED',
        'httpHeaders.x-request-id': 'r-1',
        'security.usernameToken.password': 'REDACTED',
        'vars.token': 'REDACTED',
        'request.sku': 'A',
      });
      expect(JSON.stringify(telemetry.spans)).not.toMatch(/s3cret|czNjcmV0|4111/);
    });

    it('records REDACTED, whole, for a condition whose reads are incomplete', async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const condition: IResolver = { ...reads('workflow.missing'), readsComplete: false };
      await listenerOf({}, [checked(condition)]).inject(answer(), PLACING);

      expect(readsOf('Responder(refused)')).toBe('REDACTED');
    });

    it("captures under 'failed' only on a responder's span that answered with the client's fault, or failed, also a listener's that replaces a fault", async () => {
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await listenerOf({}, [checked(reads('workflow.missing'))]).inject(answering({ card: '4111' }), PLACING);
      expect(telemetry.captureCalls).toBe(1);
      expect(telemetry.capturesBuilt).toBe(0);

      // A responder that answers with a Sender fault is refused, as the
      // route's span is, and captures.
      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      await listenerOf({}, [checked(reads('workflow.missing'))]).inject(answer(), PLACING);
      expect(telemetry.named('Responder(refused)')[0]?.refused).toBe(true);
      expect(readsOf('Responder(refused)')).toEqual({ 'workflow.missing': 'A' });

      telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      const broken: IResolver = {
        resolve: () => Promise.reject(new Error('no such field')),
        reads: ['request.sku', 'workflow.card'],
        readsComplete: true,
      };
      const receiver = new SoapResponder({ id: 'receiver', condition: broken });
      await listenerOf({}, [checked(broken)], { responders: [receiver] }).inject(answer(), PLACING);

      expect(telemetry.named('Responder(refused)')[0]?.failure).toBeDefined();
      expect(readsOf('Responder(refused)')).toEqual({ 'request.sku': 'A', 'workflow.card': '‹sensitive›' });
      // The listener's responder may answer for any route: masked by what
      // every route's handlers call.
      expect(readsOf('Responder(receiver)')).toEqual({ 'request.sku': 'A', 'workflow.card': '‹sensitive›' });
      expect(JSON.stringify(telemetry.spans)).not.toContain('4111');
    });

    it("keeps nothing while it doesn't capture conditions, or telemetry is off", async () => {
      for (const recording of [
        new RecordingTelemetry(true, { capture: ['requests', 'params'], when: 'always' }),
        new RecordingTelemetry(false, { capture: 'all', when: 'always' }),
      ]) {
        telemetry = recording;
        await listenerOf({}, [checked(reads('workflow.missing'))]).inject(answer(), PLACING);
        expect(recording.spans.some(({ captured }) => captured.some(({ kind }) => kind === 'conditions'))).toBe(false);
        expect(JSON.stringify(recording.spans)).not.toContain('tessere.condition.reads');
      }
    });
  });
});

describe('SoapRoute', () => {
  const handler = new SoapHandler({ responders: [new SoapResponder()] });

  it('refuses an operation that is no name, and no handlers', () => {
    expect(() => new SoapRoute('r', 'a/b/c', [handler])).toThrow("The route 'r': operation must be the name");
    expect(() => new SoapRoute('r', 'PlaceOrder', [])).toThrow("The route 'r' has no handlers");
  });

  it('has its id, description, source and handlers', () => {
    const source = { file: 'index.tess', importChain: [], line: 3, column: 3 };
    const route = new SoapRoute('r', 'Soap11/PlaceOrder', [handler], { description: 'Places', source });
    expect([route.getId(), route.getDescription(), route.getSource(), route.getHandlers()]).toEqual([
      'r',
      'Places',
      source,
      [handler],
    ]);
  });
});

describe('SoapHandler', () => {
  it('refuses a workflow and an agent, and no responders', () => {
    const call = new WorkflowCall('w', undefined);
    expect(
      () => new SoapHandler({ id: 'h', workflow: call, agent: new AgentCall('a', undefined), responders: [never()] }),
    ).toThrow("The handler 'h' calls a workflow and an agent");
    expect(() => new SoapHandler({ responders: [] })).toThrow('A handler has no responders');
  });
});

describe('SoapResponder', () => {
  it('refuses a body and a fault', () => {
    expect(() => new SoapResponder({ id: 'r', body: expr(() => ({})), fault: expr(() => ({})) })).toThrow(
      "The responder 'r' gives a body and a fault",
    );
  });

  it('gives its answer, with the fields of the fault it replaces under its own', async () => {
    const responder = new SoapResponder({
      fault: expr(() => ({ reason: 'Mine', role: null, subcodes: ['A'] })),
      httpHeaders: expr(() => ({ 'x-a': true, 'x-b': null })),
    });
    expect(await responder.respond({}, { code: 'Sender', reason: 'Theirs' })).toEqual({
      fault: { code: 'Sender', reason: 'Mine', subcodes: ['A'] },
      httpHeaders: { 'x-a': 'true' },
    });
    expect(await new SoapResponder().respond({}, { code: 'Sender', reason: 'Theirs' })).toEqual({
      fault: { code: 'Sender', reason: 'Theirs' },
    });
    expect(await new SoapResponder({ fault: expr(() => null) }).respond({})).toEqual({});
  });

  it("refuses a fault, headers or HTTP headers that aren't of their kinds, naming each", async () => {
    const answer = (options: SoapResponderOptions) => new SoapResponder({ id: 'r', ...options }).respond({});
    const problems = async (options: SoapResponderOptions) => {
      const error = await answer(options).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ReplyError);
      return (error as ReplyError).problems;
    };
    expect(await problems({ fault: expr(() => 'x') })).toEqual(['fault: must be an object']);
    expect(await problems({ fault: expr(() => ({ code: 1, subcodes: 'A', extra: true, detail: { a: 1 } })) })).toEqual([
      'fault.code: must be a text',
      'fault.subcodes: must be a list of texts',
      "fault.extra: isn't a field of a fault",
    ]);
    expect(await problems({ headers: expr(() => []) })).toEqual([
      'headers: must be an object, of header blocks by local name',
    ]);
    expect(await problems({ httpHeaders: expr(() => 'x') })).toEqual([
      'httpHeaders: must be an object, of texts by name',
    ]);
    await expect(answer({ fault: expr(() => 'x') })).rejects.toThrow("The answer of the responder 'r' can't be given");
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  const params = expr((values) => ({ sku: (values as Values).request?.sku }));

  // The route `place`, at line 3, whose handler, at line 4, calls place-order,
  // at line 5, and answers with `responders`, the first at line 7.
  const place = (handler: Partial<SoapHandlerOptions> = {}, responders = [placed({ source: at(7) })]): SoapRoute =>
    new SoapRoute(
      'place',
      'PlaceOrder',
      [
        new SoapHandler({
          workflow: new WorkflowCall('place-order', params, at(5)),
          responders,
          source: at(4),
          ...handler,
        }),
      ],
      { source: at(3) },
    );

  const secured = {
    ...PLACING,
    httpHeaders: { authorization: 'Basic YTpi' },
    security: { usernameToken: { username: 'ann', password: 'secret' } },
  };

  it('runs each call a route takes in a frame at the route, with points at its request, its call and its reply', async () => {
    const recording = new RecordingDebugger();
    await listenerOf({}, [place()], { debug: recording }).inject(answering({ orderId: '1' }), secured);

    expect(recording.frames).toMatchObject([
      { name: 'Route(place)', source: at(3), parent: undefined, threadName: 'OrderService/PlaceOrder' },
    ]);
    expect(recording.trace()).toEqual(['event Route(place)', 'call Route(place)', 'reply Route(place)']);
    const [event, called, reply] = recording.points;
    expect(event).toMatchObject({
      source: at(3),
      values: {
        request: ORDER,
        headers: { Correlation: 'c-1' },
        soap: { version: '1.1', action: 'urn:PlaceOrder', endpoint: 'Soap11', operation: 'PlaceOrder' },
        security: { usernameToken: { username: 'ann', password: SENSITIVE_MASK } },
        httpHeaders: { authorization: SENSITIVE_MASK },
        addressing: null,
        client: null,
      },
    });
    expect(called).toMatchObject({ source: at(5), values: { params: { sku: 'A' } } });
    expect(called?.values).toMatchObject({ security: { usernameToken: { password: SENSITIVE_MASK } } });
    expect(called?.values).not.toHaveProperty('config');
    expect(reply).toMatchObject({
      source: at(7),
      values: {
        workflow: { orderId: '1' },
        response: {
          status: 200,
          body: { orderId: '1' },
          headers: { Correlation: 'c-1' },
          httpHeaders: { 'x-served-by': 'orders-1', 'x-retry': '0' },
        },
      },
    });
    expect(reply?.note).toBeUndefined();
  });

  it('reports a failure of the script at the definition that holds it, before the listener answers', async () => {
    const recording = new RecordingDebugger();
    const ok = answering({ orderId: '1' });
    const unmapped = new Error('No such name');
    await listenerOf({}, [place({ workflow: new WorkflowCall('place-order', failing('No such name'), at(5)) })], {
      debug: recording,
    }).inject(ok, PLACING);
    const rejected = new WorkflowParamsError('place-order', []);
    await listenerOf({}, [place()], { debug: recording }).inject(
      contextOf(resolverOf(() => Promise.reject(rejected)).resolve),
      PLACING,
    );
    await listenerOf({}, [place({ store: failing('No store') })], { debug: recording }).inject(ok, PLACING);
    // A responder that fails, and one of the listener's that replaces the Receiver fault and fails too.
    await listenerOf({}, [place({}, [new SoapResponder({ body: failing('No body'), source: at(7) })])], {
      debug: recording,
      responders: [new SoapResponder({ id: 'receiver', fault: failing('Nor this'), source: at(9) })],
    }).inject(ok, PLACING);

    const failures = recording.named('failure');
    expect(failures.map(({ source }) => source?.line)).toEqual([5, 5, 4, 7, 9]);
    expect(failures[0]?.error).toEqual(unmapped);
    expect(failures[1]).toMatchObject({ error: rejected, values: { params: { sku: 'A' } } });
    // The listener's own answer is at the route.
    expect(recording.named('reply').map(({ source, values }) => [source, values.response])).toEqual(
      Array.from({ length: 4 }, () => [
        at(3),
        {
          status: 500,
          fault: { code: 'Receiver', reason: 'The request could not be answered' },
          headers: {},
          httpHeaders: {},
        },
      ]),
    );
  });

  it('gives the reply of a refused call at its route, or at the responder that replaces its fault, and no frame to one no route takes', async () => {
    const recording = new RecordingDebugger();
    const listener = listenerOf({}, [place()], {
      debug: recording,
      responders: [
        new SoapResponder({ id: 'not-implemented', fault: expr(() => ({ reason: 'Not here' })), source: at(9) }),
      ],
    });
    const port = await startOf(listener, answering({}));
    await post(port, envelope('1.1', '<PlaceOrder xmlns="urn:orders"/>'), {
      headers: { authorization: 'Basic YTpi' },
    });
    await post(port, '<x');
    await listener.inject(answering({}), { operation: 'Notify', body: { message: 'hi' } });

    expect(recording.frames).toHaveLength(1);
    expect(recording.trace()).toEqual(['reply Route(place)']);
    expect(recording.named('reply')).toMatchObject([
      {
        source: at(3),
        values: {
          httpHeaders: { authorization: SENSITIVE_MASK },
          soap: { operation: 'PlaceOrder', endpoint: 'Soap11' },
          problems: ['PlaceOrder/sku: is required, and missing', 'PlaceOrder/quantity: is required, and missing'],
          response: { status: 500, fault: { code: 'Sender', reason: "The request message doesn't fit the operation" } },
        },
      },
    ]);
  });

  it('notes a reply that is not sent, since its client went away while it was paused', async () => {
    const recording = new RecordingDebugger();
    recording.pauseAt(({ name }) => name === 'event');
    const listener = listenerOf({}, [place()], { debug: recording });
    const port = await startOf(listener, answering({ orderId: '1' }));
    const controller = new AbortController();
    const posting = post(port, envelope('1.1', PLACE), { signal: controller.signal }).catch(() => undefined);
    await recording.nextPause();
    controller.abort();
    await posting;
    await sleep(50);
    recording.resume();
    await sleep(50);

    expect(recording.trace()).toEqual(['event Route(place)', 'call Route(place)', 'reply Route(place)']);
    expect(recording.named('reply')[0]?.note).toBe('not sent: the call was cancelled');
    expect(events.names().filter((name) => name.startsWith('request.'))).toEqual([
      'request.received',
      'request.cancelled',
    ]);
  });

  it('reports nothing while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    await listenerOf({}, [place()], { debug: recording }).inject(answering({ orderId: '1' }), PLACING);
    expect(recording.points).toEqual([]);
  });
});
