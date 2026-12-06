import {
  checkMustUnderstand,
  envelopeNamespace,
  faultStatus,
  isForUs,
  isStandardCode,
  MessageError,
  mustUnderstand,
  normalizeCode,
  notUnderstoodHeaders,
  readEnvelope,
  readFault,
  upgradeHeader,
  writeEnvelope,
  writeFault,
} from './Envelope';
import type { SoapFault } from './Envelope';
import { NS } from './Names';
import { readXml, writeXml, xmlElement, xmlText } from './Xml';
import type { XmlElement } from './Xml';

// SOAP 1.1 as WCF writes it: an `s` prefix, and a header block marked mustUnderstand.
const WCF = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Header>
    <ActivityId xmlns="http://schemas.microsoft.com/2004/09/ServiceModel/Diagnostics" s:mustUnderstand="1">abc</ActivityId>
  </s:Header>
  <s:Body xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <PlaceOrder xmlns="http://example.com/orders"><customerId>c-1</customerId></PlaceOrder>
  </s:Body>
</s:Envelope>`;

// SOAP 1.2 as JAX-WS writes it: an `S` prefix, an empty header and the body's element prefixed `ns2`.
const JAXWS = `<?xml version="1.0" ?><S:Envelope xmlns:S="http://www.w3.org/2003/05/soap-envelope"><S:Header/><S:Body><ns2:GetOrder xmlns:ns2="http://example.com/orders"><orderId>1</orderId></ns2:GetOrder></S:Body></S:Envelope>`;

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

function element(xml: string): XmlElement {
  return readXml(xml).root;
}

describe('readEnvelope', () => {
  it('reads SOAP 1.1 and 1.2 envelopes, whatever their prefixes', () => {
    const wcf = readEnvelope(readXml(WCF));
    expect(wcf.version).toBe('1.1');
    expect(wcf.headers.map((header) => header.local)).toEqual(['ActivityId']);
    expect(wcf.body.map((body) => [body.ns, body.local])).toEqual([['http://example.com/orders', 'PlaceOrder']]);
    expect(wcf.fault).toBeUndefined();
    const jaxws = readEnvelope(readXml(JAXWS));
    expect(jaxws.version).toBe('1.2');
    expect(jaxws.headers).toEqual([]);
    expect(jaxws.body.map((body) => body.local)).toEqual(['GetOrder']);
    expect(
      readEnvelope(element('<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"><e:Body/></e:Envelope>'))
        .body,
    ).toEqual([]);
  });

  it('finds a fault in the body', () => {
    const envelope = readEnvelope(
      element(
        `<soap:Envelope xmlns:soap="${NS.soap11}"><soap:Body><soap:Fault><faultcode>soap:Server</faultcode></soap:Fault></soap:Body></soap:Envelope>`,
      ),
    );
    expect(envelope.fault?.local).toBe('Fault');
  });

  it("refuses what isn't an envelope as SOAP says, and another version's as a VersionMismatch", () => {
    expect(rejection(() => readEnvelope(element('<Order/>')))).toMatchObject({ reason: 'envelope', code: 'Sender' });
    expect(rejection(() => readEnvelope(element('<Envelope xmlns="urn:soap-2"/>')))).toMatchObject({
      reason: 'version',
      code: 'VersionMismatch',
    });
    const soap11 = (inner: string): XmlElement => element(`<s:Envelope xmlns:s="${NS.soap11}">${inner}</s:Envelope>`);
    const soap12 = (inner: string): XmlElement => element(`<s:Envelope xmlns:s="${NS.soap12}">${inner}</s:Envelope>`);
    expect(rejection(() => readEnvelope(soap11('text<s:Body/>'))).message).toBe('The envelope holds text');
    expect(rejection(() => readEnvelope(soap11('<s:Header/>'))).message).toBe(
      'The envelope has no Body where SOAP puts it',
    );
    expect(rejection(() => readEnvelope(soap11('<Body/>'))).message).toBe(
      'The envelope has no Body where SOAP puts it',
    );
    expect(rejection(() => readEnvelope(soap12('<s:Body/><extra/>'))).message).toBe(
      'The envelope has elements after its Body',
    );
    // SOAP 1.1 allows elements after the body.
    expect(readEnvelope(soap11('<s:Body/><extra/>')).body).toEqual([]);
  });
});

describe('writeEnvelope', () => {
  it('writes an envelope with its header only when it has header blocks', () => {
    const body = xmlElement({ ns: 'urn:t', local: 'Ping' }, { prefix: 'ns1' });
    expect(writeXml(writeEnvelope('1.1', [], [body]))).toBe(
      `<soap:Envelope xmlns:soap="${NS.soap11}" xmlns:ns1="urn:t"><soap:Body><ns1:Ping/></soap:Body></soap:Envelope>`,
    );
    const header = xmlElement({ ns: 'urn:h', local: 'Trace' }, { prefix: 'h', children: [xmlText('1')] });
    const written = writeXml(writeEnvelope('1.2', [header], [body]));
    expect(written).toBe(
      `<soap:Envelope xmlns:soap="${NS.soap12}" xmlns:h="urn:h" xmlns:ns1="urn:t"><soap:Header><h:Trace>1</h:Trace></soap:Header><soap:Body><ns1:Ping/></soap:Body></soap:Envelope>`,
    );
    const read = readEnvelope(readXml(written));
    expect([read.version, read.headers.length, read.body[0]?.local]).toEqual(['1.2', 1, 'Ping']);
  });
});

describe('faults', () => {
  it('reads a SOAP 1.1 fault, its dotted subcodes, actor and detail', () => {
    const fault = readFault(
      element(`<s:Fault xmlns:s="${NS.soap11}"><faultcode>s:Client.Authentication</faultcode>
        <faultstring xml:lang="nl">Geen toegang</faultstring><faultactor>http://h/orders</faultactor>
        <detail><e:Denied xmlns:e="urn:e">x</e:Denied></detail></s:Fault>`),
      '1.1',
    );
    expect({ ...fault, detail: fault.detail?.map((detail) => detail.local) }).toEqual({
      code: 'Sender',
      subcodes: ['Authentication'],
      reason: 'Geen toegang',
      lang: 'nl',
      role: 'http://h/orders',
      node: undefined,
      detail: ['Denied'],
    });
  });

  it("reads a SOAP 1.1 fault of a service's own code, qualified children, or no code", () => {
    const own = readFault(
      element(
        `<s:Fault xmlns:s="${NS.soap11}" xmlns:e="urn:e"><s:faultcode>e:OutOfStock</s:faultcode><s:faultstring>No</s:faultstring></s:Fault>`,
      ),
      '1.1',
    );
    expect([own.code, own.subcodes, own.reason, own.lang, own.detail]).toEqual([
      '{urn:e}OutOfStock',
      [],
      'No',
      'en',
      undefined,
    ]);
    const odd = readFault(element(`<s:Fault xmlns:s="${NS.soap11}"><faultcode>s:Odd</faultcode></s:Fault>`), '1.1');
    expect([odd.code, odd.reason]).toEqual([`{${NS.soap11}}Odd`, '']);
    expect(readFault(element(`<s:Fault xmlns:s="${NS.soap11}"/>`), '1.1').code).toBe('Receiver');
  });

  it('reads a SOAP 1.2 fault, its nested subcodes, English reason, node and role', () => {
    const fault = readFault(
      element(`<env:Fault xmlns:env="${NS.soap12}" xmlns:e="urn:e">
        <env:Code><env:Value>env:Sender</env:Value>
          <env:Subcode><env:Value>e:Auth</env:Value><env:Subcode><env:Value>e:Expired</env:Value></env:Subcode></env:Subcode>
        </env:Code>
        <env:Reason><env:Text xml:lang="nl">Verlopen</env:Text><env:Text xml:lang="en-US">Expired</env:Text></env:Reason>
        <env:Node>http://h/node</env:Node><env:Role>http://h/role</env:Role>
        <env:Detail><e:When>now</e:When></env:Detail>
      </env:Fault>`),
      '1.2',
    );
    expect({ ...fault, detail: fault.detail?.map((detail) => detail.local) }).toEqual({
      code: 'Sender',
      subcodes: ['{urn:e}Auth', '{urn:e}Expired'],
      reason: 'Expired',
      lang: 'en-US',
      role: 'http://h/role',
      node: 'http://h/node',
      detail: ['When'],
    });
    const bare = readFault(
      element(`<env:Fault xmlns:env="${NS.soap12}"><env:Reason><env:Text>x</env:Text></env:Reason></env:Fault>`),
      '1.2',
    );
    expect([bare.code, bare.reason, bare.lang]).toEqual(['Receiver', 'x', 'en']);
    expect(readFault(element(`<env:Fault xmlns:env="${NS.soap12}"/>`), '1.2').reason).toBe('');
  });

  const detail = [element('<e:OutOfStock xmlns:e="urn:e"><e:sku>A</e:sku></e:OutOfStock>')];
  const sample: SoapFault = {
    code: 'Sender',
    subcodes: ['{urn:e}Auth'],
    reason: 'Denied & logged',
    lang: 'en',
    role: 'urn:role',
    node: 'urn:node',
    detail,
  };

  it('writes a SOAP 1.1 fault, with its subcodes dotted onto its code', () => {
    const xml = writeXml(writeFault(sample, '1.1'));
    expect(xml).toBe(
      `<soap:Fault xmlns:soap="${NS.soap11}" xmlns:e="urn:e"><faultcode>soap:Client.Auth</faultcode><faultstring>Denied &amp; logged</faultstring>` +
        '<faultactor>urn:role</faultactor><detail><e:OutOfStock><e:sku>A</e:sku></e:OutOfStock></detail></soap:Fault>',
    );
    const read = readFault(readXml(xml).root, '1.1');
    expect([read.code, read.subcodes, read.reason, read.role]).toEqual([
      'Sender',
      ['Auth'],
      'Denied & logged',
      'urn:role',
    ]);
    const own = writeXml(
      writeFault({ ...sample, code: '{urn:e}OutOfStock', lang: 'nl', role: undefined, detail: undefined }, '1.1'),
    );
    expect(own).toBe(
      `<soap:Fault xmlns:soap="${NS.soap11}" xmlns:ns1="urn:e"><faultcode>ns1:OutOfStock</faultcode><faultstring xml:lang="nl">Denied &amp; logged</faultstring></soap:Fault>`,
    );
    expect(readFault(readXml(own).root, '1.1').code).toBe('{urn:e}OutOfStock');
    expect(
      writeXml(writeFault({ ...sample, code: 'Server', subcodes: [], detail: undefined, role: undefined }, '1.1')),
    ).toContain('<faultcode>soap:Server</faultcode>');
  });

  it("writes a SOAP 1.2 fault, with a service's own code as a Receiver fault's first subcode", () => {
    const xml = writeXml(writeFault(sample, '1.2'));
    expect(readFault(readXml(xml).root, '1.2')).toMatchObject({
      code: 'Sender',
      subcodes: ['{urn:e}Auth'],
      reason: 'Denied & logged',
      lang: 'en',
      role: 'urn:role',
      node: 'urn:node',
    });
    const own = readFault(readXml(writeXml(writeFault({ ...sample, code: '{urn:e}OutOfStock' }, '1.2'))).root, '1.2');
    expect([own.code, own.subcodes]).toEqual(['Receiver', ['{urn:e}OutOfStock', '{urn:e}Auth']]);
    const client = readFault(
      readXml(
        writeXml(writeFault({ ...sample, code: 'Client', node: undefined, role: undefined, detail: undefined }, '1.2')),
      ).root,
      '1.2',
    );
    expect([client.code, client.node, client.role, client.detail]).toEqual(['Sender', undefined, undefined, undefined]);
  });

  it('names codes as SOAP 1.2 does, and gives a fault its HTTP status', () => {
    expect([normalizeCode('Client'), normalizeCode('Server'), normalizeCode('MustUnderstand')]).toEqual([
      'Sender',
      'Receiver',
      'MustUnderstand',
    ]);
    expect([isStandardCode('Server'), isStandardCode('DataEncodingUnknown'), isStandardCode('{urn:e}X')]).toEqual([
      true,
      true,
      false,
    ]);
    expect([
      faultStatus('1.1', 'Sender'),
      faultStatus('1.2', 'Client'),
      faultStatus('1.2', 'Receiver'),
      faultStatus('1.2', 'MustUnderstand'),
    ]).toEqual([500, 400, 500, 500]);
  });
});

describe('the processing model', () => {
  const header11 = (attributes: string): XmlElement =>
    element(`<h:T xmlns:h="urn:h" xmlns:s="${NS.soap11}" ${attributes}/>`);
  const header12 = (attributes: string): XmlElement =>
    element(`<h:T xmlns:h="urn:h" xmlns:s="${NS.soap12}" ${attributes}/>`);

  it("takes header blocks of no role, and of SOAP's next and ultimate receiver roles, as meant for it", () => {
    expect(isForUs(header11(''), '1.1')).toBe(true);
    expect(isForUs(header11('s:actor=""'), '1.1')).toBe(true);
    expect(isForUs(header11('s:actor="http://schemas.xmlsoap.org/soap/actor/next"'), '1.1')).toBe(true);
    expect(isForUs(header11('s:actor="urn:gateway"'), '1.1')).toBe(false);
    expect(isForUs(header12('s:role="http://www.w3.org/2003/05/soap-envelope/role/next"'), '1.2')).toBe(true);
    expect(isForUs(header12('s:role="http://www.w3.org/2003/05/soap-envelope/role/ultimateReceiver"'), '1.2')).toBe(
      true,
    );
    expect(isForUs(header12('s:role="http://www.w3.org/2003/05/soap-envelope/role/none"'), '1.2')).toBe(false);
  });

  it("reads mustUnderstand as 1 or true, in the envelope's namespace", () => {
    expect(mustUnderstand(header11('s:mustUnderstand="1"'), '1.1')).toBe(true);
    expect(mustUnderstand(header12('s:mustUnderstand=" true "'), '1.2')).toBe(true);
    expect(mustUnderstand(header12('s:mustUnderstand="0"'), '1.2')).toBe(false);
    expect(mustUnderstand(header11('mustUnderstand="1"'), '1.1')).toBe(false);
  });

  it('refuses a header block meant for it, marked mustUnderstand and not understood', () => {
    const envelope = readEnvelope(readXml(WCF));
    expect(() => {
      checkMustUnderstand(envelope, () => true);
    }).not.toThrow();
    const error = rejection(() => {
      checkMustUnderstand(envelope, () => false);
    });
    expect(error).toMatchObject({
      reason: 'must-understand',
      code: 'MustUnderstand',
      problems: ["{http://schemas.microsoft.com/2004/09/ServiceModel/Diagnostics}ActivityId: isn't understood"],
      notUnderstood: [{ ns: 'http://schemas.microsoft.com/2004/09/ServiceModel/Diagnostics', local: 'ActivityId' }],
    });
    const elsewhere = readEnvelope(
      readXml(WCF.replace('s:mustUnderstand="1"', 's:mustUnderstand="1" s:actor="urn:gateway"')),
    );
    expect(() => {
      checkMustUnderstand(elsewhere, () => false);
    }).not.toThrow();
  });

  it("writes SOAP 1.2's NotUnderstood and Upgrade header blocks", () => {
    expect(notUnderstoodHeaders([{ ns: 'urn:h', local: 'T' }]).map((header) => writeXml(header))).toEqual([
      `<soap:NotUnderstood xmlns:ns1="urn:h" xmlns:soap="${NS.soap12}" qname="ns1:T"/>`,
    ]);
    expect(writeXml(upgradeHeader(['1.2', '1.1']))).toBe(
      `<soap12:Upgrade xmlns:soap12="${NS.soap12}">` +
        `<soap12:SupportedEnvelope xmlns:soap12="${NS.soap12}" qname="soap12:Envelope"/>` +
        `<soap12:SupportedEnvelope xmlns:soap11="${NS.soap11}" qname="soap11:Envelope"/></soap12:Upgrade>`,
    );
    expect(envelopeNamespace('1.1')).toBe(NS.soap11);
  });
});
