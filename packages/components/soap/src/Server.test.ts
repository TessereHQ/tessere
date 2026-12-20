import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { connect, Server as NetServer } from 'node:net';
import { jest } from '@jest/globals';
import { readEnvelope, readFault } from './Envelope';
import type { Envelope, SoapFault } from './Envelope';
import { NS } from './Names';
import { checkServerTls, SoapServer } from './Server';
import type {
  HttpAnswer,
  HttpRequest,
  ISoapHandler,
  ServerOutcome,
  SoapCall,
  SoapRejection,
  SoapReply,
  SoapServerOptions,
} from './Server';
import { readWsdl } from './Wsdl';
import type { Contract, SoapVersion } from './Wsdl';
import { attributeOf, readXml, resolveQName, writeXml } from './Xml';

// The server's tests call `handle` with requests as HTTP would bring them,
// and, for what only a connection shows, a port of the test's own (NFR-017).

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
const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const WSU = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const WSA = 'http://www.w3.org/2005/08/addressing';
const PLACE = '<PlaceOrder xmlns="urn:orders"><sku>A</sku><quantity>2</quantity></PlaceOrder>';
const NOTIFY = '<Notify xmlns="urn:orders"><message>hi</message></Notify>';

// A value a test expects to be there.
function defined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('the value expected is missing');
  }
  return value;
}

function envelope(version: SoapVersion, body: string, header = ''): string {
  const ns = version === '1.1' ? NS.soap11 : NS.soap12;
  return `<s:Envelope xmlns:s="${ns}">${header === '' ? '' : `<s:Header>${header}</s:Header>`}<s:Body>${body}</s:Body></s:Envelope>`;
}

type RequestOptions = {
  readonly action?: string;
  readonly path?: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
};

function request(version: SoapVersion, xml: string, options: RequestOptions = {}): HttpRequest {
  const action = options.action ?? 'urn:PlaceOrder';
  const headers: Record<string, string> =
    version === '1.1'
      ? { 'content-type': 'text/xml; charset=utf-8', soapaction: `"${action}"` }
      : { 'content-type': `application/soap+xml; charset=utf-8; action="${action}"` };
  return {
    method: options.method ?? 'POST',
    url: options.path ?? '/orders',
    headers: { ...headers, ...options.headers },
    body: Buffer.from(xml, 'utf8'),
    tls: null,
    signal: options.signal,
  };
}

type Read = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  readonly envelope: Envelope | undefined;
  readonly fault: SoapFault | undefined;
};

function read(answer: HttpAnswer): Read {
  const text = Buffer.from(answer.body).toString('utf8');
  const parsed =
    answer.headers['content-type']?.startsWith('text/plain') === true || text === ''
      ? undefined
      : readEnvelope(readXml(text));
  return {
    status: answer.status,
    headers: answer.headers,
    text,
    envelope: parsed,
    fault: parsed?.fault === undefined ? undefined : readFault(parsed.fault, parsed.version),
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

const ORDERED: SoapReply = { body: { orderId: '7' }, headers: { Correlation: 'c-1' } };

function serverOf(
  handler: ISoapHandler,
  options: Partial<SoapServerOptions> = {},
): { server: SoapServer; outcomes: ServerOutcome[] } {
  const outcomes: ServerOutcome[] = [];
  const server = new SoapServer({
    what: 'SoapListener(orders)',
    contract,
    port: 0,
    host: '127.0.0.1',
    handler,
    observer: (outcome) => outcomes.push(outcome),
    ...options,
  });
  return { server, outcomes };
}

async function handled(
  xml: string,
  options: RequestOptions & { version?: SoapVersion; reply?: SoapReply } = {},
): Promise<Read & { outcomes: ServerOutcome[] }> {
  const { server, outcomes } = serverOf(replying(options.reply ?? ORDERED));
  return { ...read(await server.handle(request(options.version ?? '1.1', xml, options))), outcomes };
}

describe('SoapServer answering a call', () => {
  it('answers SOAP 1.1 as WCF sends it, with the call read for its handler', async () => {
    const handler = replying(ORDERED);
    const { server, outcomes } = serverOf(handler);
    const answer = read(
      await server.handle(
        request(
          '1.1',
          envelope(
            '1.1',
            PLACE,
            '<c:Correlation xmlns:c="urn:orders" xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:mustUnderstand="1">c-1</c:Correlation>',
          ),
          {
            headers: { 'X-Trace': 't-1' },
          },
        ),
      ),
    );
    expect([answer.status, answer.headers['content-type']]).toEqual([200, 'text/xml; charset=utf-8']);
    expect(answer.text.startsWith('<?xml version="1.0" encoding="utf-8"?>')).toBe(true);
    expect(answer.envelope?.version).toBe('1.1');
    expect(answer.envelope?.headers.map((header) => writeXml(header))).toEqual([
      '<ns1:Correlation xmlns:ns1="urn:orders">c-1</ns1:Correlation>',
    ]);
    expect(answer.envelope?.body.map((body) => writeXml(body))).toEqual([
      '<ns1:PlaceOrderResponse xmlns:ns1="urn:orders"><ns1:orderId>7</ns1:orderId></ns1:PlaceOrderResponse>',
    ]);
    const [call] = handler.calls;
    expect(call).toMatchObject({
      version: '1.1',
      action: 'urn:PlaceOrder',
      request: { sku: 'A', quantity: 2 },
      headers: { Correlation: 'c-1' },
      httpHeaders: { 'x-trace': 't-1', soapaction: '"urn:PlaceOrder"' },
      security: { usernameToken: null, timestamp: null },
      addressing: null,
      client: null,
    });
    expect([call?.endpoint.name, call?.operation.name, call?.signal.aborted]).toEqual(['Soap11', 'PlaceOrder', false]);
    expect(outcomes).toMatchObject([{ kind: 'completed', status: 200, fault: undefined }]);
  });

  it('answers SOAP 1.2 as JAX-WS sends it, with the action in its media type', async () => {
    const jaxws = `<?xml version="1.0" ?><S:Envelope xmlns:S="${NS.soap12}"><S:Body><ns2:PlaceOrder xmlns:ns2="urn:orders"><ns2:sku>A</ns2:sku><ns2:quantity>2</ns2:quantity></ns2:PlaceOrder></S:Body></S:Envelope>`;
    const answer = await handled(jaxws, { version: '1.2' });
    expect([answer.status, answer.headers['content-type'], answer.envelope?.version]).toEqual([
      200,
      'application/soap+xml; charset=utf-8',
      '1.2',
    ]);
  });

  it('answers a one-way operation 202, without a body', async () => {
    const answer = await handled(envelope('1.1', NOTIFY), { action: 'urn:Notify', reply: {} });
    expect([answer.status, answer.text]).toEqual([202, '']);
    const status = await handled(envelope('1.1', NOTIFY), {
      action: 'urn:Notify',
      reply: { status: 200, httpHeaders: { 'X-Done': '1' } },
    });
    expect([status.status, status.headers['x-done']]).toEqual([200, '1']);
  });

  it('gives an answer its status and HTTP headers, but not its media type', async () => {
    const answer = await handled(envelope('1.1', PLACE), {
      reply: {
        ...ORDERED,
        status: 201,
        httpHeaders: { 'X-Order': '7', 'Content-Type': 'text/plain', 'Content-Length': '1' },
      },
    });
    expect(answer.status).toBe(201);
    expect(answer.headers).toEqual({ 'x-order': '7', 'content-type': 'text/xml; charset=utf-8' });
  });

  it("answers a fault of the operation's, its detail a value of its element", async () => {
    const reply: SoapReply = { fault: { name: 'OutOfStock', detail: { sku: 'A' } } };
    const soap11 = await handled(envelope('1.1', PLACE), { reply });
    expect(soap11.status).toBe(500);
    expect(soap11.fault).toMatchObject({ code: 'Receiver', reason: 'OutOfStock' });
    expect(soap11.fault?.detail?.map((detail) => writeXml(detail))).toEqual([
      '<ns1:OutOfStock xmlns:ns1="urn:orders"><ns1:sku>A</ns1:sku></ns1:OutOfStock>',
    ]);
    expect(soap11.outcomes).toMatchObject([{ kind: 'completed', status: 500, fault: 'Receiver' }]);
    const soap12 = await handled(envelope('1.2', PLACE), {
      version: '1.2',
      reply: { fault: { ...reply.fault, code: 'Client', reason: 'Out of A', subcodes: ['Stock', '{urn:x}Low'] } },
    });
    expect(soap12.status).toBe(400);
    expect(soap12.fault).toMatchObject({
      code: 'Sender',
      subcodes: ['{urn:orders}Stock', '{urn:x}Low'],
      reason: 'Out of A',
    });
  });

  it("answers a fault of its own, with XML for its detail, and a status of the script's", async () => {
    const answer = await handled(envelope('1.2', PLACE), {
      version: '1.2',
      reply: {
        status: 503,
        fault: {
          code: '{urn:orders}Busy',
          reason: 'Busy',
          lang: 'en-GB',
          role: 'urn:role',
          node: 'urn:node',
          detail: '<retry xmlns="urn:x">5</retry>',
        },
      },
    });
    expect(answer.status).toBe(503);
    expect(answer.fault).toMatchObject({
      code: 'Receiver',
      subcodes: ['{urn:orders}Busy'],
      reason: 'Busy',
      lang: 'en-GB',
      role: 'urn:role',
      node: 'urn:node',
    });
    expect(answer.fault?.detail?.map((detail) => writeXml(detail))).toEqual(['<retry xmlns="urn:x">5</retry>']);
    expect(answer.outcomes).toMatchObject([{ kind: 'completed', fault: '{urn:orders}Busy' }]);
  });

  it.each([
    [{ body: { orderId: 'x' } }, ['body.orderId must be a whole number, or one in a text, not a text']],
    [{ ...ORDERED, headers: { Correlation: 1 } }, ['headers.Correlation must be a text, not a number']],
    [{ body: {}, fault: { reason: 'x' } }, ["a fault can't be given with a body"]],
    [{ fault: { name: 'Gone' } }, ['fault.name must name a fault of PlaceOrder: OutOfStock']],
    [{ fault: { name: 'OutOfStock', detail: {} } }, ['fault.detail.sku is required']],
    [{ fault: {} }, ['fault.reason is required without fault.name']],
    [
      { fault: { reason: 'x', code: 'Bad' } },
      ['fault.code must be Sender, Receiver, Client, Server, or {namespace}local, not "Bad"'],
    ],
    [{ fault: { reason: 'x', detail: 1 } }, ['fault.detail must be XML, a text, without fault.name']],
  ] as [SoapReply, string[]][])(
    "answers the plain Receiver fault when the answer %j doesn't fit",
    async (reply, problems) => {
      const answer = await handled(envelope('1.1', PLACE), { reply });
      expect([answer.status, answer.fault?.code, answer.fault?.reason, answer.fault?.detail]).toEqual([
        500,
        'Receiver',
        'The request could not be answered',
        undefined,
      ]);
      expect(answer.outcomes).toMatchObject([{ kind: 'failed', reason: 'response', problems }]);
    },
  );

  it("answers the plain Receiver fault for a fault's detail that isn't XML, and a one-way answer with a body", async () => {
    const broken = await handled(envelope('1.1', PLACE), { reply: { fault: { reason: 'x', detail: '<a>' } } });
    expect(broken.outcomes).toMatchObject([{ kind: 'failed', reason: 'response' }]);
    const oneWay = await handled(envelope('1.1', NOTIFY), { action: 'urn:Notify', reply: { body: {} } });
    expect([oneWay.status, oneWay.fault?.code]).toEqual([500, 'Receiver']);
    expect(oneWay.outcomes).toMatchObject([{ kind: 'failed', problems: ["a one-way operation's answer has no body"] }]);
  });

  it('answers the plain Receiver fault when its handler fails, or cancels when the client went away', async () => {
    const failing: ISoapHandler = { call: () => Promise.reject(new Error('secret')) };
    const { server, outcomes } = serverOf(failing);
    const answer = read(await server.handle(request('1.2', envelope('1.2', PLACE))));
    expect([answer.status, answer.fault?.reason]).toEqual([500, 'The request could not be answered']);
    expect(answer.text).not.toContain('secret');
    expect(outcomes).toMatchObject([{ kind: 'failed', reason: 'internal' }]);

    const aborted = new AbortController();
    aborted.abort();
    await server.handle(request('1.1', envelope('1.1', PLACE), { signal: aborted.signal }));
    const late = serverOf(replying(ORDERED));
    await late.server.handle(request('1.1', envelope('1.1', PLACE), { signal: aborted.signal }));
    expect(outcomes[1]?.kind).toBe('cancelled');
    expect(late.outcomes[0]?.kind).toBe('cancelled');
  });

  it("reads WS-Security's username token and timestamp, and answers WS-Addressing", async () => {
    const now = Date.parse('2026-12-06T10:00:00Z');
    const handler = replying(ORDERED);
    const { server } = serverOf(handler, { now: () => now });
    const header =
      `<wsse:Security xmlns:wsse="${WSSE}" xmlns:wsu="${WSU}" s:mustUnderstand="1" xmlns:s="${NS.soap11}">` +
      `<wsu:Timestamp><wsu:Created>2026-12-06T09:59:00Z</wsu:Created><wsu:Expires>2026-12-06T10:04:00Z</wsu:Expires></wsu:Timestamp>` +
      `<wsse:UsernameToken><wsse:Username>ann</wsse:Username><wsse:Password>pw</wsse:Password></wsse:UsernameToken></wsse:Security>` +
      `<wsa:Action xmlns:wsa="${WSA}">urn:PlaceOrder</wsa:Action><wsa:MessageID xmlns:wsa="${WSA}">urn:uuid:1</wsa:MessageID>` +
      `<wsa:ReplyTo xmlns:wsa="${WSA}"><wsa:Address>${WSA}/anonymous</wsa:Address></wsa:ReplyTo>`;
    const answer = read(await server.handle(request('1.1', envelope('1.1', PLACE, header))));
    expect(answer.status).toBe(200);
    expect(handler.calls[0]?.security).toEqual({
      usernameToken: { username: 'ann', password: 'pw', passwordType: 'text', nonce: null, created: null },
      timestamp: { created: '2026-12-06T09:59:00Z', expires: '2026-12-06T10:04:00Z' },
    });
    expect(handler.calls[0]?.addressing).toMatchObject({ action: 'urn:PlaceOrder', messageId: 'urn:uuid:1' });
    expect(
      answer.envelope?.headers.map(
        (block) =>
          `${block.local}=${block.children.map((child) => (child.type === 'text' ? child.text : '')).join('')}`,
      ),
    ).toEqual([
      'Correlation=c-1',
      `Action=${contract.service.endpoints[0]?.operations[0]?.output?.action ?? ''}`,
      'RelatesTo=urn:uuid:1',
    ]);
    // A fault answers WS-Addressing too, with the fault's action.
    const faulted = read(
      await serverOf(replying({ fault: { name: 'OutOfStock', detail: { sku: 'A' } } }), {
        now: () => now,
      }).server.handle(request('1.1', envelope('1.1', PLACE, header))),
    );
    expect(faulted.envelope?.headers.map((block) => block.local)).toEqual(['Action', 'RelatesTo']);
  });
});

describe('SoapServer refusing a call', () => {
  it("answers 404 at a path it doesn't serve, and 405 for another method", async () => {
    const missing = await handled(envelope('1.1', PLACE), { path: '/other' });
    expect([missing.status, missing.text, missing.outcomes]).toEqual([
      404,
      'Not Found',
      [expect.objectContaining({ kind: 'unmatched', path: '/other' })],
    ]);
    const get = await handled('', { method: 'GET' });
    expect([get.status, get.headers.allow]).toEqual([405, 'POST']);
    expect(get.outcomes).toMatchObject([{ kind: 'rejected', reason: 'method' }]);
    const encoded = await handled(envelope('1.1', PLACE), { path: '/%6Frders' });
    expect(encoded.status).toBe(200);
    const malformed = await handled(envelope('1.1', PLACE), { path: '/%E0%A4%A' });
    expect(malformed.status).toBe(404);
  });

  it("answers 413 for a body too large, and 415 for a media type it doesn't serve", async () => {
    const { server, outcomes } = serverOf(replying(ORDERED), { maxBodySize: 10 });
    expect((await server.handle(request('1.1', envelope('1.1', PLACE)))).status).toBe(413);
    expect(outcomes).toMatchObject([{ kind: 'rejected', reason: 'size', status: 413 }]);
    for (const [contentType, problem] of [
      ['application/json', "application/json isn't that of a version served at /orders"],
      [
        'multipart/related; type="application/xop+xml"',
        "multipart/related, of MTOM or SOAP with Attachments, isn't supported yet",
      ],
    ] as const) {
      const answer = await handled(envelope('1.1', PLACE), { headers: { 'content-type': contentType } });
      expect(answer.status).toBe(415);
      expect(answer.outcomes).toMatchObject([{ kind: 'rejected', reason: 'media-type', problems: [problem] }]);
    }
    const bare: HttpRequest = {
      method: 'POST',
      url: '/orders',
      headers: {},
      body: Buffer.from(envelope('1.1', PLACE)),
      tls: null,
    };
    const { server: plain, outcomes: plainOutcomes } = serverOf(replying(ORDERED));
    expect((await plain.handle(bare)).status).toBe(415);
    expect(plainOutcomes).toMatchObject([{ problems: ["no media type isn't that of a version served at /orders"] }]);
    const only11 = serverOf(replying(ORDERED), { endpoints: contract.service.endpoints.slice(0, 1) });
    expect((await only11.server.handle(request('1.2', envelope('1.2', PLACE)))).status).toBe(415);
  });

  it.each([
    ["XML that isn't well-formed", '<s:Envelope', 'xml'],
    ['a document type', `<!DOCTYPE x [<!ENTITY a "a">]>${envelope('1.1', PLACE)}`, 'xml'],
    ["what isn't an envelope", PLACE, 'envelope'],
    ['an element of no operation', envelope('1.1', '<Other xmlns="urn:orders"/>'), 'operation'],
    [
      "a message that doesn't fit",
      envelope('1.1', '<PlaceOrder xmlns="urn:orders"><sku>A</sku></PlaceOrder>'),
      'message',
    ],
    [
      "a header that doesn't fit",
      envelope('1.1', PLACE, '<Correlation xmlns="urn:orders"><x/></Correlation>'),
      'header',
    ],
  ])('answers a Sender fault for %s, naming no value', async (_name, xml, reason) => {
    const soap11 = await handled(xml);
    expect([soap11.status, soap11.fault?.code]).toEqual([500, 'Sender']);
    expect(soap11.outcomes).toMatchObject([{ kind: 'rejected', reason, status: 500 }]);
    const soap12 = await handled(xml.replaceAll(NS.soap11, NS.soap12), { version: '1.2' });
    expect([soap12.status, soap12.fault?.code]).toEqual([400, 'Sender']);
  });

  it('names the problems of a message in its outcome, but not in its fault', async () => {
    const answer = await handled(
      envelope('1.1', '<PlaceOrder xmlns="urn:orders"><sku>A</sku><quantity>lots</quantity></PlaceOrder>'),
    );
    expect(answer.fault?.reason).toBe("The request message doesn't fit the operation");
    expect(answer.text).not.toContain('lots');
    expect(answer.outcomes).toMatchObject([
      { problems: ["PlaceOrder/quantity: isn't an int"], operation: 'PlaceOrder' },
    ]);
  });

  it("answers a VersionMismatch, with SOAP 1.2's Upgrade, for an envelope of another version", async () => {
    const other = await handled('<s:Envelope xmlns:s="urn:soap-3"><s:Body/></s:Envelope>');
    expect([other.status, other.fault?.code]).toEqual([500, 'VersionMismatch']);
    expect(other.envelope?.headers.map((header) => header.local)).toEqual(['Upgrade']);
    const crossed = await handled(envelope('1.2', PLACE));
    expect(crossed.fault?.code).toBe('VersionMismatch');
    expect(crossed.outcomes).toMatchObject([
      { reason: 'version', problems: ["the envelope is SOAP 1.2, and its media type SOAP 1.1's"] },
    ]);
  });

  it("answers MustUnderstand for a header block it doesn't understand, naming it in SOAP 1.2", async () => {
    const block = (version: SoapVersion): string =>
      `<x:Session xmlns:x="urn:x" xmlns:s="${version === '1.1' ? NS.soap11 : NS.soap12}" s:mustUnderstand="true">1</x:Session>`;
    const soap11 = await handled(envelope('1.1', PLACE, block('1.1')));
    expect([soap11.status, soap11.fault?.code, soap11.envelope?.headers]).toEqual([500, 'MustUnderstand', []]);
    const soap12 = await handled(envelope('1.2', PLACE, block('1.2')), { version: '1.2' });
    expect([soap12.status, soap12.fault?.code]).toEqual([500, 'MustUnderstand']);
    const notUnderstood = defined(soap12.envelope?.headers[0]);
    expect(notUnderstood.local).toBe('NotUnderstood');
    expect(resolveQName(notUnderstood, attributeOf(notUnderstood, 'qname') ?? '')).toEqual({
      ns: 'urn:x',
      local: 'Session',
    });
  });

  it("refuses WS-Security it doesn't support, and a message expired, with their subcodes", async () => {
    const signed = await handled(
      envelope(
        '1.1',
        PLACE,
        `<wsse:Security xmlns:wsse="${WSSE}"><ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"/></wsse:Security>`,
      ),
    );
    expect(signed.fault).toMatchObject({ code: 'Sender', subcodes: ['UnsupportedSecurityToken'] });
    const expired = await handled(
      envelope(
        '1.2',
        PLACE,
        `<wsse:Security xmlns:wsse="${WSSE}" xmlns:wsu="${WSU}"><wsu:Timestamp><wsu:Expires>2000-01-01T00:00:00Z</wsu:Expires></wsu:Timestamp></wsse:Security>`,
      ),
      { version: '1.2' },
    );
    expect(expired.fault).toMatchObject({ code: 'Sender', subcodes: [`{${WSSE}}MessageExpired`] });
    expect(expired.outcomes).toMatchObject([{ reason: 'security' }]);
  });

  it("refuses an address it can't answer at, actions that differ, and an action of another operation", async () => {
    const replyTo = await handled(
      envelope(
        '1.2',
        PLACE,
        `<wsa:Action xmlns:wsa="${WSA}">urn:PlaceOrder</wsa:Action><wsa:ReplyTo xmlns:wsa="${WSA}"><wsa:Address>http://elsewhere/</wsa:Address></wsa:ReplyTo>`,
      ),
      { version: '1.2' },
    );
    expect(replyTo.fault).toMatchObject({ code: 'Sender', subcodes: [`{${WSA}}OnlyAnonymousAddressSupported`] });
    const mismatch = await handled(envelope('1.2', PLACE, `<wsa:Action xmlns:wsa="${WSA}">urn:Other</wsa:Action>`), {
      version: '1.2',
    });
    expect(mismatch.fault).toMatchObject({ subcodes: [`{${WSA}}ActionMismatch`] });
    expect(mismatch.outcomes).toMatchObject([{ reason: 'action' }]);
    const notify = await handled(envelope('1.1', PLACE), { action: 'urn:Notify' });
    expect(notify.outcomes).toMatchObject([
      { reason: 'action', problems: [`the action "urn:Notify" isn't that of the operation of Body/PlaceOrder`] },
    ]);
    const empty = await handled(envelope('1.1', PLACE), { action: '' });
    expect(empty.status).toBe(200);
  });

  it('gives its handler a refused call to answer with a fault of its own', async () => {
    const replaced: unknown[] = [];
    const handler: ISoapHandler = {
      call: () => Promise.resolve(ORDERED),
      replace: (rejection) => {
        replaced.push(rejection);
        return Promise.resolve(
          rejection.reason === 'message'
            ? { status: 422, fault: { code: 'Sender', reason: 'Check your order', subcodes: ['Invalid'] } }
            : undefined,
        );
      },
    };
    const { server, outcomes } = serverOf(handler);
    const answer = read(await server.handle(request('1.1', envelope('1.1', '<PlaceOrder xmlns="urn:orders"/>'))));
    expect([answer.status, answer.fault?.reason, answer.fault?.subcodes]).toEqual([
      422,
      'Check your order',
      ['Invalid'],
    ]);
    expect(replaced).toMatchObject([
      {
        reason: 'message',
        code: 'Sender',
        version: '1.1',
        operation: { name: 'PlaceOrder' },
        endpoint: { name: 'Soap11' },
      },
    ]);
    expect(outcomes).toMatchObject([{ kind: 'rejected', reason: 'message', status: 422, replaced: { status: 422 } }]);
    const kept = read(await server.handle(request('1.1', '<x')));
    expect(kept.fault?.reason).toBe("The request isn't XML that is taken");
    const named = serverOf({
      call: () => Promise.resolve(ORDERED),
      replace: () => Promise.resolve({ fault: { name: 'OutOfStock', detail: { sku: 'A' } } }),
    });
    const before = read(await named.server.handle(request('1.1', '<x')));
    expect([before.fault?.code, before.fault?.reason]).toEqual(['Receiver', 'The request could not be answered']);
    expect(named.outcomes).toMatchObject([
      {
        kind: 'failed',
        reason: 'response',
        problems: ["fault.name can't be given for a call refused before its operation is known"],
      },
    ]);
    const failing = serverOf({ call: () => Promise.resolve(ORDERED), replace: () => Promise.reject(new Error('no')) });
    expect(read(await failing.server.handle(request('1.1', '<x'))).fault?.code).toBe('Receiver');
    expect(failing.outcomes).toMatchObject([{ kind: 'failed', reason: 'internal' }]);
  });
});

describe('SoapServer writing for its handler', () => {
  it("writes a call's reply for its handler to check, and answers with what it wrote", async () => {
    const checked: unknown[] = [];
    const handler: ISoapHandler = {
      call: (call) => {
        const wrong: SoapReply = { body: { orderId: 'seven' } };
        const right: SoapReply = { body: { orderId: '7' }, headers: { Correlation: 'c-1' } };
        checked.push(made.server.write(wrong, call), made.server.write(right, call));
        expect(made.server.write(right, call)).toEqual(checked[1]);
        return Promise.resolve(right);
      },
    };
    const made = serverOf(handler);
    const { server } = made;
    const answer = read(await server.handle({ ...request('1.1', envelope('1.1', PLACE)), arrivedAt: 1_000 }));
    expect(answer.status).toBe(200);
    expect(checked).toEqual([
      { status: 500, fault: undefined, problems: [expect.stringContaining('orderId')] },
      { status: 200, fault: undefined, problems: [] },
    ]);
    expect(made.outcomes).toMatchObject([{ kind: 'completed', call: { arrivedAt: 1_000 } }]);
    expect(() =>
      server.write({}, made.outcomes[0]?.kind === 'completed' ? { ...made.outcomes[0].call } : ({} as SoapCall)),
    ).toThrow("SoapListener(orders): the call isn't one it gave a handler");
  });

  it('gives a refused call what was read of it, and writes the fault its handler gives in place of its own', async () => {
    const rejections: SoapRejection[] = [];
    const written: unknown[] = [];
    const made = serverOf({
      call: () => Promise.resolve(ORDERED),
      replace: (rejection) => {
        rejections.push(rejection);
        const reply: SoapReply = { fault: { code: 'Sender', reason: 'No', subcodes: ['Checked'] } };
        written.push(
          made.server.write({ body: {} }, rejection),
          made.server.write({ fault: { reason: 'x' }, headers: { Correlation: 'c' } }, rejection),
          made.server.write(reply, rejection),
        );
        return Promise.resolve(reply);
      },
    });
    const { server } = made;
    const answer = read(
      await server.handle({ ...request('1.2', envelope('1.2', '<PlaceOrder xmlns="urn:orders"/>')), arrivedAt: 5 }),
    );
    expect([answer.status, answer.fault?.code, answer.fault?.subcodes]).toEqual([
      400,
      'Sender',
      ['{urn:orders}Checked'],
    ]);
    expect(rejections).toMatchObject([
      {
        reason: 'message',
        code: 'Sender',
        subcodes: [],
        message: "The request message doesn't fit the operation",
        problems: ['PlaceOrder/sku: is required, and missing', 'PlaceOrder/quantity: is required, and missing'],
        action: 'urn:PlaceOrder',
        client: null,
        arrivedAt: 5,
        operation: { name: 'PlaceOrder' },
      },
    ]);
    expect(written).toEqual([
      {
        status: 500,
        fault: undefined,
        problems: ['a refused call is answered with a fault', "a fault can't be given with a body"],
      },
      { status: 500, fault: undefined, problems: ["a refused call's fault carries no headers"] },
      { status: 400, fault: 'Sender', problems: [] },
    ]);
    expect(made.outcomes).toMatchObject([{ kind: 'rejected', reason: 'message', status: 400 }]);
    expect(made.outcomes[0]).toHaveProperty('rejection', rejections[0]);
  });

  it("refuses HTTP headers of a reply that can't be sent", async () => {
    const written: unknown[] = [];
    const made = serverOf({
      call: (call) => {
        for (const httpHeaders of [{ 'bad name': 'x' }, { 'x-a': 'one\ntwo' }, { 'x-a': 1 }, 'x-a'] as unknown[]) {
          written.push(made.server.write({ body: { orderId: '7' }, httpHeaders } as SoapReply, call).problems);
        }
        return Promise.resolve({ body: { orderId: '7' }, httpHeaders: { 'x-a': 1 } } as unknown as SoapReply);
      },
      replace: () => Promise.resolve({ fault: { reason: 'No' }, httpHeaders: { 'x-a': 'one\rtwo' } }),
    });
    const { server } = made;
    expect(read(await server.handle(request('1.1', envelope('1.1', PLACE)))).status).toBe(500);
    expect(written).toEqual([
      ['httpHeaders: "bad name" isn\'t the name of an HTTP header'],
      ['httpHeaders.x-a: must be a text on one line'],
      ['httpHeaders.x-a: must be a text on one line'],
      ['httpHeaders: must be an object, of texts by name'],
    ]);
    expect(read(await server.handle(request('1.1', '<x'))).fault?.reason).toBe('The request could not be answered');
    expect(made.outcomes).toMatchObject([
      { kind: 'failed', reason: 'response', problems: ['httpHeaders.x-a: must be a text on one line'] },
      { kind: 'failed', reason: 'response', problems: ['httpHeaders.x-a: must be a text on one line'] },
    ]);
  });

  it('answers the plain Receiver fault for a refused call whose handler gives no fault', async () => {
    const { server, outcomes } = serverOf({
      call: () => Promise.resolve(ORDERED),
      replace: () => Promise.resolve({ httpHeaders: { 'x-a': 'b' } }),
    });
    const answer = read(await server.handle(request('1.1', '<x')));
    expect([answer.status, answer.fault?.code]).toEqual([500, 'Receiver']);
    expect(outcomes).toMatchObject([
      { kind: 'failed', reason: 'response', problems: ['a refused call is answered with a fault'] },
    ]);
  });
});

describe('SoapServer publishing its WSDL', () => {
  const WSDL_NS = 'http://schemas.xmlsoap.org/wsdl/';
  const CONCRETE = `<wsdl:definitions xmlns:wsdl="${WSDL_NS}" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:t="urn:t" xmlns:c="urn:c" targetNamespace="urn:c">
      <wsdl:import namespace="urn:t" location="https://elsewhere.example/abstract.wsdl"/>
      <wsdl:binding name="B" type="t:P"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
        <wsdl:operation name="Ping"><soap:operation soapAction="urn:Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
      <wsdl:service name="S"><wsdl:port name="Port" binding="c:B"><soap:address location="http://internal:9000/ping"/></wsdl:port></wsdl:service>
      <wsdl:service name="Hidden"><wsdl:port name="HiddenPort" binding="c:B"><soap:address location="http://internal:9000/hidden"/></wsdl:port></wsdl:service>
    </wsdl:definitions>`;
  const ABSTRACT = `<wsdl:definitions xmlns:wsdl="${WSDL_NS}" xmlns:t="urn:t" xmlns:x="urn:x" targetNamespace="urn:t">
      <wsdl:types>
        <xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t">
          <xs:import namespace="urn:x" schemaLocation="http://elsewhere.example/x.xsd"/>
          <xs:import namespace="urn:t2" schemaLocation="t2.xsd"/>
          <xs:include schemaLocation="common.xsd"/>
          <xs:import namespace="urn:unknown"/>
          <xs:element name="Ping"><xs:complexType><xs:sequence><xs:element name="text" type="x:Text"/><xs:element name="point" type="t:Point"/></xs:sequence></xs:complexType></xs:element>
        </xs:schema>
        <xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t2"><xs:element name="Other" type="xs:string"/></xs:schema>
      </wsdl:types>
      <wsdl:message name="In"><wsdl:part name="p" element="t:Ping"/></wsdl:message>
      <wsdl:portType name="P"><wsdl:operation name="Ping"><wsdl:input message="t:In"/></wsdl:operation></wsdl:portType>
    </wsdl:definitions>`;
  const X = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:x"><xs:simpleType name="Text"><xs:restriction base="xs:string"/></xs:simpleType></xs:schema>`;
  const COMMON = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:complexType name="Point"><xs:sequence><xs:element name="x" type="xs:int"/></xs:sequence></xs:complexType></xs:schema>`;
  const files = readWsdl([CONCRETE, ABSTRACT, X, COMMON], { service: 'S' });

  const get = async (
    url: string,
    options: Partial<SoapServerOptions> = {},
    tls: HttpRequest['tls'] = null,
    host = 'h:8080',
  ): Promise<Read & { outcomes: ServerOutcome[] }> => {
    const { server, outcomes } = serverOf(replying({}), { contract: files, publishWsdl: true, ...options });
    const answer = await server.handle({
      method: 'GET',
      url,
      headers: { host },
      body: new Uint8Array(),
      tls,
    });
    return { ...read({ ...answer, headers: { ...answer.headers, 'content-type': 'text/plain' } }), outcomes };
  };

  it('serves the WSDL with only its service, at the address it is called at', async () => {
    const wsdl = await get('/ping?wsdl');
    expect([wsdl.status, wsdl.outcomes]).toEqual([
      200,
      [expect.objectContaining({ kind: 'wsdl', document: 'wsdl', status: 200 })],
    ]);
    expect(wsdl.text).toContain('location="http://h:8080/ping"');
    expect(wsdl.text).toContain('<wsdl:import namespace="urn:t" location="http://h:8080/ping?wsdl=1"/>');
    expect(wsdl.text).not.toContain('Hidden');
    expect(wsdl.text).not.toContain('internal');
    expect((await get('/ping?WSDL', { publicUrl: 'https://api.example/soap/' })).text).toContain(
      'location="https://api.example/soap/ping"',
    );
    expect((await get('/ping?wsdl', {}, { certificate: null })).text).toContain('location="https://h:8080/ping"');
  });

  it('serves the WSDL in time linear in the length of the Host header', async () => {
    const started = performance.now();
    const wsdl = await get('/ping?wsdl', {}, null, `h${'/'.repeat(200_000)}x`);
    expect(wsdl.status).toBe(200);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('serves the files it imports, at the server', async () => {
    const abstract = await get('/ping?wsdl=1');
    expect(abstract.text).toContain('<xs:import namespace="urn:x" schemaLocation="http://h:8080/ping?xsd=2"/>');
    expect(abstract.text).toContain('<xs:import namespace="urn:t2"/>');
    expect(abstract.text).toContain('<xs:include schemaLocation="http://h:8080/ping?xsd=3"/>');
    expect(abstract.text).toContain('<xs:import namespace="urn:unknown"/>');
    const schema = await get('/ping?xsd=2');
    expect([schema.status, readXml(schema.text).root.local]).toEqual([200, 'schema']);
  });

  it("answers 404 for a file it doesn't have, and 405 for another query", async () => {
    for (const url of ['/ping?wsdl=2', '/ping?xsd=0', '/ping?xsd', '/ping?wsdl=9']) {
      const answer = await get(url);
      expect([url, answer.status]).toEqual([url, 404]);
    }
    const other = await get('/ping?list');
    expect([other.status, other.headers.allow]).toEqual([405, 'GET, POST']);
  });
});

describe('SoapServer settings', () => {
  it('serves every endpoint at a path of its own, when given one', async () => {
    const { server } = serverOf(replying(ORDERED), { path: '/api' });
    expect((await server.handle(request('1.1', envelope('1.1', PLACE), { path: '/api' }))).status).toBe(200);
    expect((await server.handle(request('1.1', envelope('1.1', PLACE)))).status).toBe(404);
  });

  it('refuses endpoints of the same version at a path with different port types', () => {
    const [first, second] = contract.service.endpoints;
    if (first === undefined || second === undefined) {
      throw new Error('the contract has two endpoints');
    }
    const other = { ...second, version: '1.1' as const, portType: { ns: 'urn:orders', local: 'Other' } };
    expect(() => serverOf(replying(ORDERED), { endpoints: [first, other] })).toThrow(
      'SoapListener(orders): the endpoints Soap11 and Soap12 are both of SOAP 1.1 at /orders, with different port types',
    );
    expect(() => serverOf(replying(ORDERED), { endpoints: [first, { ...first, name: 'Again' }] })).not.toThrow();
  });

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
  ])('refuses the TLS settings %j', (tls, message) => {
    expect(() => {
      checkServerTls(tls, 'The test');
    }).toThrow(message);
  });

  it('takes TLS settings that fit', () => {
    expect(() => {
      checkServerTls({ tlsCert: 'x', tlsKey: 'y', tlsCa: 'z', requireClientCert: true }, 'The test');
      checkServerTls(undefined, 'The test');
    }).not.toThrow();
  });
});

type Posted = { readonly status: number; readonly headers: IncomingHttpHeaders; readonly body: string };

function post(port: number, body: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Posted> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/orders',
        method: 'POST',
        headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: '"urn:PlaceOrder"', ...headers },
        signal,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

describe('SoapServer over HTTP', () => {
  const started: SoapServer[] = [];
  afterEach(async () => {
    await Promise.all(started.splice(0).map((server) => server.stop()));
  });

  async function listening(
    handler: ISoapHandler,
    options: Partial<SoapServerOptions> = {},
  ): Promise<{ server: SoapServer; port: number; outcomes: ServerOutcome[] }> {
    const { server, outcomes } = serverOf(handler, options);
    await server.start();
    started.push(server);
    return { server, port: server.port ?? 0, outcomes };
  }

  it('answers calls on its port, and stops listening when stopped', async () => {
    const { server, port } = await listening(replying(ORDERED));
    expect(port).toBeGreaterThan(0);
    const answer = await post(port, envelope('1.1', PLACE));
    expect([answer.status, answer.headers['content-type'], answer.headers.connection]).toEqual([
      200,
      'text/xml; charset=utf-8',
      'keep-alive',
    ]);
    expect(Number(answer.headers['content-length'])).toBe(Buffer.byteLength(answer.body));
    expect(answer.body).toContain('<ns1:orderId>7</ns1:orderId>');
    await expect(server.start()).rejects.toThrow('SoapListener(orders) is already started');
    await server.stop();
    expect(server.port).toBeUndefined();
    await expect(post(port, envelope('1.1', PLACE))).rejects.toThrow();
    await server.stop();
  });

  it("names the address it can't listen on", async () => {
    const { port } = await listening(replying(ORDERED));
    const { server } = serverOf(replying(ORDERED), { port });
    await expect(server.start()).rejects.toThrow(
      new RegExp(`^SoapListener\\(orders\\) can't listen on 127\\.0\\.0\\.1:${String(port)}: `),
    );
  });

  it('answers 413 to a body larger than it takes, declared or streamed, and closes the connection', async () => {
    const { port, outcomes } = await listening(replying(ORDERED), { maxBodySize: 64 });
    const declared = await post(port, envelope('1.1', PLACE));
    expect([declared.status, declared.headers.connection]).toEqual([413, 'close']);
    const streamed = await post(port, envelope('1.1', PLACE), { 'transfer-encoding': 'chunked' });
    expect(streamed.status).toBe(413);
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['rejected', 'rejected']);
  });

  it('lets a call in progress finish when it stops, and answers it with Connection: close', async () => {
    let release = (): void => undefined;
    let arrived = (): void => undefined;
    const arrival = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const handler: ISoapHandler = {
      call: () =>
        new Promise((resolve) => {
          release = () => {
            resolve(ORDERED);
          };
          arrived();
        }),
    };
    const { server, port } = await listening(handler);
    const answer = post(port, envelope('1.1', PLACE));
    await arrival;
    const stopped = server.stop();
    release();
    expect(await answer).toMatchObject({ status: 200, headers: { connection: 'close' } });
    await stopped;
  });

  it('closes the connections without a call in progress when it stops, rather than wait for them', async () => {
    const cutOff: number[] = [];
    const { server, port } = await listening(replying(ORDERED), {
      drainTimeout: 2_000,
      onCutOff: (connections) => cutOff.push(connections),
    });
    // One kept alive after a call, and one that has carried none, as a
    // browser's spare connection.
    expect((await post(port, envelope('1.1', PLACE))).status).toBe(200);
    // The client connecting only means the kernel completed the handshake, and
    // stopping before the server has accepted it resets the connection, so wait
    // for the server to take it.
    let accepted = (): void => undefined;
    const acceptance = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its server below
    const emit = NetServer.prototype.emit as (event: string | symbol, ...rest: unknown[]) => boolean;
    const watch = jest.spyOn(NetServer.prototype, 'emit').mockImplementation(function (
      this: NetServer,
      event: string | symbol,
      ...rest: unknown[]
    ) {
      const handled = emit.call(this, event, ...rest);
      if (event === 'connection') {
        accepted();
      }
      return handled;
    });
    const errors: Error[] = [];
    const spare = connect(port, '127.0.0.1');
    spare.on('error', (error) => errors.push(error));
    const closed = new Promise<void>((resolve) => {
      spare.on('close', () => {
        resolve();
      });
    });
    await acceptance;
    watch.mockRestore();
    const started = Date.now();
    await server.stop();
    await closed;
    expect(errors).toEqual([]);
    expect(cutOff).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('cuts off the calls that outlast its drain timeout, and tells how many', async () => {
    let arrived: (call: SoapCall) => void = () => undefined;
    const arrival = new Promise<SoapCall>((resolve) => {
      arrived = resolve;
    });
    let release = (): void => undefined;
    const handler: ISoapHandler = {
      call: (call) =>
        new Promise((resolve) => {
          release = () => {
            resolve(ORDERED);
          };
          arrived(call);
        }),
    };
    const cutOff: number[] = [];
    const { server, port, outcomes } = await listening(handler, {
      drainTimeout: 20,
      onCutOff: (connections) => cutOff.push(connections),
    });
    const answer = post(port, envelope('1.1', PLACE));
    const call = await arrival;
    await server.stop();
    expect([cutOff, call.signal.aborted]).toEqual([[1], true]);
    await expect(answer).rejects.toThrow();
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['cancelled']);
  });

  it('tells its handler when the client goes away', async () => {
    let arrived: (call: SoapCall) => void = () => undefined;
    const arrival = new Promise<SoapCall>((resolve) => {
      arrived = resolve;
    });
    const handler: ISoapHandler = {
      call: (call) =>
        new Promise((resolve) => {
          arrived(call);
          call.signal.addEventListener('abort', () => {
            resolve(ORDERED);
          });
        }),
    };
    const { port, outcomes } = await listening(handler);
    const controller = new AbortController();
    const answer = post(port, envelope('1.1', PLACE), {}, controller.signal);
    const call = await arrival;
    controller.abort();
    await expect(answer).rejects.toThrow();
    await new Promise<void>((resolve) => {
      if (call.signal.aborted) {
        resolve();
      }
      call.signal.addEventListener('abort', () => {
        resolve();
      });
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['cancelled']);
  });
});
