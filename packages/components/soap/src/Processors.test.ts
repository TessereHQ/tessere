import { MessageError, readEnvelope } from './Envelope';
import { NS } from './Names';
import {
  AddressingProcessor,
  passwordDigest,
  receive,
  SecurityHeaderProcessor,
  send,
  soapMessage,
  TimestampProcessor,
  understood,
  UsernameTokenProcessor,
} from './Processors';
import type { IEnvelopeProcessor, SoapMessage } from './Processors';
import type { SoapVersion } from './Wsdl';
import { readXml, writeXml } from './Xml';
import type { XmlElement } from './Xml';

const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const WSU = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const DIGEST = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest';
const NOW = Date.parse('2026-12-06T10:00:00Z');

// The headers of an envelope, written as a client writes them.
function headersOf(xml: string, version: SoapVersion = '1.1'): XmlElement[] {
  const ns = version === '1.1' ? NS.soap11 : NS.soap12;
  return [
    ...readEnvelope(readXml(`<s:Envelope xmlns:s="${ns}"><s:Header>${xml}</s:Header><s:Body/></s:Envelope>`)).headers,
  ];
}

// A value a test expects to be there.
function defined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('the value expected is missing');
  }
  return value;
}

function security(inner: string, attributes = ''): string {
  return `<wsse:Security xmlns:wsse="${WSSE}" xmlns:wsu="${WSU}" ${attributes}>${inner}</wsse:Security>`;
}

function received(
  processors: readonly IEnvelopeProcessor[],
  headers: XmlElement[],
  version: SoapVersion = '1.1',
): SoapMessage {
  const message = soapMessage(version, headers);
  receive(processors, message);
  return message;
}

function rejection(action: () => unknown): MessageError {
  try {
    action();
  } catch (error) {
    if (error instanceof MessageError) {
      return error;
    }
    throw error;
  }
  throw new Error('nothing was thrown');
}

describe('passwordDigest', () => {
  it("is Base64 of the SHA-1 of the nonce's bytes, the time and the password", () => {
    expect(passwordDigest('WScqanjCEAC4mQoBE07sAQ==', '2003-07-16T01:24:32Z', 'IloveDogs')).toBe(
      'cywFYG+KaPMK3PCWR+m+DWtqzac=',
    );
  });
});

describe('UsernameTokenProcessor', () => {
  it('reads a token with its password as text, as .NET sends it', () => {
    const message = received(
      [new UsernameTokenProcessor()],
      headersOf(
        security(
          `<wsse:UsernameToken wsu:Id="uuid-1"><wsse:Username> ann </wsse:Username><wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">s3cret</wsse:Password></wsse:UsernameToken>`,
          's:mustUnderstand="1"',
        ),
      ),
    );
    expect(message.security.usernameToken).toEqual({
      username: 'ann',
      password: 's3cret',
      passwordType: 'text',
      nonce: null,
      created: null,
    });
  });

  it('reads a token without a password type as text, and one with none as empty', () => {
    const message = received(
      [new UsernameTokenProcessor()],
      headersOf(security('<wsse:UsernameToken><wsse:Username>ann</wsse:Username></wsse:UsernameToken>')),
    );
    expect(message.security.usernameToken).toMatchObject({ password: '', passwordType: 'text' });
  });

  it('writes a digest that it reads back, with its nonce and time', () => {
    const message = soapMessage('1.2', []);
    send(
      [new UsernameTokenProcessor({ username: 'ann', password: 's3cret', passwordType: 'digest', now: () => NOW })],
      message,
    );
    const xml = writeXml(defined(message.headers[0]));
    expect(xml).toContain(`s:mustUnderstand="true"`.replace('s:', 'soap:'));
    expect(xml).toContain(`<wsu:Created>2026-12-06T10:00:00.000Z</wsu:Created>`);
    const token = received([new UsernameTokenProcessor()], headersOf(xml, '1.2')).security.usernameToken;
    expect(token).toMatchObject({ username: 'ann', passwordType: 'digest', created: '2026-12-06T10:00:00.000Z' });
    expect(token?.password).toBe(passwordDigest(token?.nonce ?? '', token?.created ?? '', 's3cret'));
    expect(token?.password).not.toBe('s3cret');
  });

  it('writes a password as text, in SOAP 1.1, and nothing without a username', () => {
    const message = soapMessage('1.1', []);
    send([new UsernameTokenProcessor({ username: 'ann', password: 'pw' })], message);
    const xml = writeXml(defined(message.headers[0]));
    expect(xml).toContain('soap:mustUnderstand="1"');
    expect(xml).toMatch(/<wsse:Password Type="[^"]+#PasswordText">pw<\/wsse:Password>/);
    const none = soapMessage('1.1', []);
    send([new UsernameTokenProcessor()], none);
    expect(none.headers).toEqual([]);
  });

  it("refuses a token without a username, or of a password type it doesn't know", () => {
    expect(
      rejection(() =>
        received(
          [new UsernameTokenProcessor()],
          headersOf(security('<wsse:UsernameToken><wsse:Password>x</wsse:Password></wsse:UsernameToken>')),
        ),
      ),
    ).toMatchObject({
      reason: 'security',
      subcodes: [`{${WSSE}}InvalidSecurityToken`],
      problems: ['wsse:Security/wsse:UsernameToken/wsse:Username: is required, and missing'],
    });
    const error = rejection(() =>
      received(
        [new UsernameTokenProcessor()],
        headersOf(
          security(
            '<wsse:UsernameToken><wsse:Username>a</wsse:Username><wsse:Password Type="urn:other">secret</wsse:Password></wsse:UsernameToken>',
          ),
        ),
      ),
    );
    expect(error.subcodes).toEqual([`{${WSSE}}UnsupportedSecurityToken`]);
    expect(error.problems.join()).not.toContain('secret');
  });

  it('reads only the security header meant for it, and refuses two', () => {
    const token = '<wsse:UsernameToken><wsse:Username>a</wsse:Username></wsse:UsernameToken>';
    const elsewhere = headersOf(security(token, `xmlns:s="${NS.soap11}" s:actor="urn:gateway"`));
    expect(received([new UsernameTokenProcessor()], elsewhere).security.usernameToken).toBeNull();
    expect(
      rejection(() => received([new UsernameTokenProcessor()], headersOf(security(token) + security(token)))).problems,
    ).toEqual(['wsse:Security: is given more than once for the receiver']);
  });
});

describe('TimestampProcessor', () => {
  const timestamp = (created: string, expires: string): XmlElement[] =>
    headersOf(
      security(
        `<wsu:Timestamp wsu:Id="TS-1"><wsu:Created>${created}</wsu:Created><wsu:Expires>${expires}</wsu:Expires></wsu:Timestamp>`,
      ),
    );
  const processor = new TimestampProcessor({ now: () => NOW, clockSkew: 60_000 });

  it('reads a timestamp within the clock skew', () => {
    expect(received([processor], timestamp('2026-12-06T09:59:00Z', '2026-12-06T10:04:00Z')).security.timestamp).toEqual(
      {
        created: '2026-12-06T09:59:00Z',
        expires: '2026-12-06T10:04:00Z',
      },
    );
    // Expired, but within the skew, and a time without a zone is UTC.
    expect(
      received([processor], timestamp('2026-12-06T09:50:00', '2026-12-06T09:59:30.5')).security.timestamp,
    ).not.toBeNull();
    expect(received([processor], headersOf(security('<wsu:Timestamp/>'))).security.timestamp).toEqual({
      created: null,
      expires: null,
    });
    expect(received([processor], headersOf('<other xmlns="urn:o"/>')).security.timestamp).toBeNull();
  });

  it('refuses a timestamp expired, or created in the future, beyond the skew, with MessageExpired', () => {
    expect(
      rejection(() => received([processor], timestamp('2026-12-06T09:50:00Z', '2026-12-06T09:58:00Z'))),
    ).toMatchObject({
      reason: 'security',
      subcodes: [`{${WSSE}}MessageExpired`],
      problems: ['wsse:Security/wsu:Timestamp/wsu:Expires: is past, beyond the clock skew allowed'],
    });
    expect(
      rejection(() => received([processor], timestamp('2026-12-06T10:02:00+00:00', '2026-12-06T10:10:00Z'))).problems,
    ).toEqual(['wsse:Security/wsu:Timestamp/wsu:Created: is in the future, beyond the clock skew allowed']);
    expect(rejection(() => received([processor], timestamp('yesterday', '2026-12-06T10:10:00Z')))).toMatchObject({
      subcodes: [`{${WSSE}}InvalidSecurity`],
      problems: ["wsse:Security/wsu:Timestamp/wsu:Created: isn't a dateTime"],
    });
    expect(
      rejection(() => received([processor], timestamp('2026-12-06T10:00:00Z', '2026-02-30T10:00:00Z'))).problems,
    ).toEqual(["wsse:Security/wsu:Timestamp/wsu:Expires: isn't a dateTime"]);
  });

  it('writes a timestamp, before a token, only with a ttl', () => {
    const message = soapMessage('1.1', []);
    send(
      [
        new UsernameTokenProcessor({ username: 'a', password: 'b' }),
        new TimestampProcessor({ ttl: 300_000, now: () => NOW }),
      ],
      message,
    );
    expect(message.headers).toHaveLength(1);
    const children = defined(message.headers[0]).children.filter(
      (child): child is XmlElement => child.type === 'element',
    );
    expect(children.map((child) => child.local)).toEqual(['Timestamp', 'UsernameToken']);
    expect(writeXml(defined(children[0]))).toMatch(
      /<wsu:Created>2026-12-06T10:00:00.000Z<\/wsu:Created><wsu:Expires>2026-12-06T10:05:00.000Z<\/wsu:Expires>/,
    );
    const none = soapMessage('1.1', []);
    send([new TimestampProcessor()], none);
    expect(none.headers).toEqual([]);
  });
});

describe('SecurityHeaderProcessor', () => {
  const signed = headersOf(
    security(
      `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"/><wsse:BinarySecurityToken>MII</wsse:BinarySecurityToken>`,
    ),
  );

  it("understands the security header, and refuses a signature, which isn't supported yet", () => {
    const processor = new SecurityHeaderProcessor({ refuseUnsupported: true });
    expect(understood([processor], defined(signed[0]))).toBe(true);
    expect(understood([processor], defined(headersOf('<x xmlns="urn:x"/>')[0]))).toBe(false);
    expect(rejection(() => received([processor], signed))).toMatchObject({
      reason: 'security',
      subcodes: [`{${WSSE}}UnsupportedSecurityToken`],
      problems: ["wsse:Security/Signature: isn't supported"],
    });
    const encrypted = headersOf(security('<xenc:EncryptedKey xmlns:xenc="http://www.w3.org/2001/04/xmlenc#"/>'));
    expect(rejection(() => received([processor], encrypted)).message).toBe(
      "The WS-Security header holds EncryptedKey, which isn't supported yet",
    );
    expect(received([processor], headersOf(security('<wsse:UsernameToken/>'))).security.usernameToken).toBeNull();
    expect(received([processor], [])).toBeDefined();
  });

  it('reads past them where told to, as the connector does with a response', () => {
    expect(() => received([new SecurityHeaderProcessor({ refuseUnsupported: false })], signed)).not.toThrow();
    const message = soapMessage('1.1', []);
    send([new SecurityHeaderProcessor({ refuseUnsupported: true })], message);
    expect(message.headers).toEqual([]);
  });
});

describe('AddressingProcessor', () => {
  const WSA = 'http://www.w3.org/2005/08/addressing';
  const addressing = (inner: string): XmlElement[] =>
    headersOf(`<root xmlns:wsa="${WSA}">${inner}</root>`).flatMap((root) =>
      root.children.filter((child): child is XmlElement => child.type === 'element'),
    );

  it("reads a call's headers on the server, as WCF writes them", () => {
    const message = received(
      [new AddressingProcessor('server')],
      addressing(
        `<wsa:Action>urn:PlaceOrder</wsa:Action><wsa:MessageID>urn:uuid:1</wsa:MessageID><wsa:To>http://h/orders</wsa:To>` +
          `<wsa:ReplyTo><wsa:Address>${WSA}/anonymous</wsa:Address></wsa:ReplyTo><wsa:FaultTo><wsa:Address>${WSA}/none</wsa:Address></wsa:FaultTo>`,
      ),
    );
    expect(message.addressing).toEqual({
      action: 'urn:PlaceOrder',
      messageId: 'urn:uuid:1',
      to: 'http://h/orders',
      from: null,
      replyTo: `${WSA}/anonymous`,
      relatesTo: null,
    });
    expect(received([new AddressingProcessor('server')], []).addressing).toBeNull();
  });

  it("refuses, on the server, an address it can't answer at, no action, or a header given twice", () => {
    const server = [new AddressingProcessor('server')];
    expect(
      rejection(() =>
        received(
          server,
          addressing(
            '<wsa:Action>a</wsa:Action><wsa:ReplyTo><wsa:Address>http://elsewhere/</wsa:Address></wsa:ReplyTo>',
          ),
        ),
      ),
    ).toMatchObject({
      reason: 'addressing',
      subcodes: [`{${WSA}}OnlyAnonymousAddressSupported`],
      problems: ["wsa:ReplyTo: isn't anonymous, and only anonymous addresses are supported"],
    });
    expect(rejection(() => received(server, addressing('<wsa:MessageID>m</wsa:MessageID>'))).subcodes).toEqual([
      `{${WSA}}MessageAddressingHeaderRequired`,
    ]);
    expect(
      rejection(() => received(server, addressing('<wsa:Action>a</wsa:Action><wsa:Action>b</wsa:Action>'))).subcodes,
    ).toEqual([`{${WSA}}InvalidAddressingHeader`]);
  });

  it("reads an answer's headers on the client, whatever its addresses", () => {
    const message = received(
      [new AddressingProcessor('client')],
      addressing(
        '<wsa:RelatesTo>urn:uuid:1</wsa:RelatesTo><wsa:ReplyTo><wsa:Address>http://elsewhere/</wsa:Address></wsa:ReplyTo>',
      ),
    );
    expect(message.addressing).toMatchObject({ action: null, relatesTo: 'urn:uuid:1', replyTo: 'http://elsewhere/' });
  });

  it("writes a call's headers on the client, and an answer's on the server", () => {
    const call = soapMessage('1.2', [], { action: 'urn:PlaceOrder', to: 'http://h/orders' });
    send([new AddressingProcessor('client')], call);
    expect(call.headers.map((header) => header.local)).toEqual(['Action', 'MessageID', 'To', 'ReplyTo']);
    const read = received(
      [new AddressingProcessor('server')],
      headersOf(call.headers.map((header) => writeXml(header)).join(''), '1.2'),
      '1.2',
    );
    expect(read.addressing).toMatchObject({
      action: 'urn:PlaceOrder',
      to: 'http://h/orders',
      replyTo: `${WSA}/anonymous`,
    });
    expect(read.addressing?.messageId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(writeXml(defined(call.headers[0]))).toContain('soap:mustUnderstand="true"');

    const answer = soapMessage('1.1', [], { action: 'urn:PlaceOrderResponse', request: read.addressing });
    send([new AddressingProcessor('server')], answer);
    expect(answer.headers.map((header) => writeXml(header))).toEqual([
      `<wsa:Action xmlns:wsa="${WSA}" xmlns:soap="${NS.soap11}" soap:mustUnderstand="1">urn:PlaceOrderResponse</wsa:Action>`,
      `<wsa:RelatesTo xmlns:wsa="${WSA}">${read.addressing?.messageId ?? ''}</wsa:RelatesTo>`,
    ]);
    const noTo = soapMessage('1.1', [], { action: 'a' });
    send([new AddressingProcessor('client')], noTo);
    expect(noTo.headers.map((header) => header.local)).toEqual(['Action', 'MessageID', 'ReplyTo']);
    const plain = soapMessage('1.1', [], { action: 'a', request: null });
    send([new AddressingProcessor('server')], plain);
    expect(plain.headers).toEqual([]);
    const noId = soapMessage('1.1', [], {
      action: 'a',
      request: {
        ...(read.addressing ?? { action: null, to: null, from: null, replyTo: null, relatesTo: null }),
        messageId: null,
      },
    });
    send([new AddressingProcessor('server')], noId);
    expect(noId.headers.map((header) => header.local)).toEqual(['Action']);
  });
});

describe('processors together', () => {
  it('run in order on the way out, and in reverse on the way in', () => {
    const order: string[] = [];
    const processor = (name: string): IEnvelopeProcessor => ({
      understands: () => false,
      receive: () => order.push(`in ${name}`),
      send: () => order.push(`out ${name}`),
    });
    const processors = [processor('a'), processor('b')];
    send(processors, soapMessage('1.1', []));
    receive(processors, soapMessage('1.1', []));
    expect(order).toEqual(['out a', 'out b', 'in b', 'in a']);
  });

  it('write a digest token and a timestamp that the server reads back', () => {
    const client = [
      new SecurityHeaderProcessor({ refuseUnsupported: false }),
      new UsernameTokenProcessor({ username: 'ann', password: 'pw', passwordType: 'digest', now: () => NOW }),
      new TimestampProcessor({ ttl: 60_000, now: () => NOW }),
    ];
    const call = soapMessage('1.1', []);
    send(client, call);
    const xml = call.headers.map((header) => writeXml(header)).join('');
    expect(xml).toContain(DIGEST);
    const server = [
      new SecurityHeaderProcessor({ refuseUnsupported: true }),
      new UsernameTokenProcessor(),
      new TimestampProcessor({ now: () => NOW }),
    ];
    const read = received(server, headersOf(xml));
    expect(read.security.usernameToken?.username).toBe('ann');
    expect(read.security.timestamp).toEqual({
      created: '2026-12-06T10:00:00.000Z',
      expires: '2026-12-06T10:01:00.000Z',
    });
  });
});
