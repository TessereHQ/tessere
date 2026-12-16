import {
  bodyCodecOf,
  codecFor,
  codecOf,
  DocumentLiteralCodec,
  faultOf,
  isProcessorHeader,
  parseMediaType,
  readHeaders,
  RpcLiteralCodec,
  SOAP11_CODEC,
  SOAP12_CODEC,
  writeHeaders,
} from './Codecs';
import { Prefixes } from './Values';
import { readWsdl } from './Wsdl';
import type { Contract, Operation } from './Wsdl';
import { readXml, readXmlFragment, writeXml } from './Xml';
import type { XmlElement } from './Xml';

// document/literal: a wrapped operation with header parts and a fault, and
// a bare one of two parts, answered with a message of none.
const SHOP = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:shop" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:shop">
  <wsdl:types><xs:schema targetNamespace="urn:shop" elementFormDefault="qualified">
    <xs:element name="Order"><xs:complexType><xs:sequence>
      <xs:element name="sku" type="xs:string"/><xs:element name="quantity" type="xs:int"/>
    </xs:sequence></xs:complexType></xs:element>
    <xs:element name="Receipt"><xs:complexType><xs:sequence><xs:element name="id" type="xs:long"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="From" type="xs:string"/>
    <xs:element name="To" type="xs:string"/>
    <xs:element name="Trace" type="xs:int"/>
    <xs:element name="Tags"><xs:simpleType><xs:list itemType="xs:string"/></xs:simpleType></xs:element>
    <xs:element name="OutOfStock"><xs:complexType><xs:sequence><xs:element name="sku" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
  </xs:schema></wsdl:types>
  <wsdl:message name="OrderIn"><wsdl:part name="order" element="tns:Order"/><wsdl:part name="trace" element="tns:Trace"/><wsdl:part name="tags" element="tns:Tags"/></wsdl:message>
  <wsdl:message name="OrderOut"><wsdl:part name="receipt" element="tns:Receipt"/></wsdl:message>
  <wsdl:message name="MoveIn"><wsdl:part name="from" element="tns:From"/><wsdl:part name="to" element="tns:To"/></wsdl:message>
  <wsdl:message name="Empty"/>
  <wsdl:message name="Fault"><wsdl:part name="detail" element="tns:OutOfStock"/></wsdl:message>
  <wsdl:portType name="Shop">
    <wsdl:operation name="Order"><wsdl:input message="tns:OrderIn"/><wsdl:output message="tns:OrderOut"/><wsdl:fault name="OutOfStock" message="tns:Fault"/></wsdl:operation>
    <wsdl:operation name="Move"><wsdl:input message="tns:MoveIn"/><wsdl:output message="tns:Empty"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="ShopSoap" type="tns:Shop"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Order"><soap:operation soapAction="urn:Order"/>
      <wsdl:input><soap:body use="literal" parts="order"/>
        <soap:header message="tns:OrderIn" part="trace" use="literal"/><soap:header message="tns:OrderIn" part="tags" use="literal"/></wsdl:input>
      <wsdl:output><soap:body use="literal"/></wsdl:output>
      <wsdl:fault name="OutOfStock"><soap:fault name="OutOfStock" use="literal"/></wsdl:fault>
    </wsdl:operation>
    <wsdl:operation name="Move"><soap:operation soapAction="urn:Move"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="Shop"><wsdl:port name="ShopSoap" binding="tns:ShopSoap"><soap:address location="http://h/shop"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;

// rpc/literal: parts of types, unqualified accessors.
const CALC = `<definitions xmlns="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:calc" xmlns:xsd="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:calc">
  <types><xsd:schema targetNamespace="urn:calc">
    <xsd:complexType name="Pair"><xsd:sequence><xsd:element name="a" type="xsd:int"/><xsd:element name="b" type="xsd:int"/></xsd:sequence></xsd:complexType>
  </xsd:schema></types>
  <message name="AddRequest"><part name="pair" type="tns:Pair"/><part name="label" type="xsd:string"/></message>
  <message name="AddResponse"><part name="sum" type="xsd:int"/></message>
  <portType name="Calc"><operation name="Add"><input message="tns:AddRequest"/><output message="tns:AddResponse"/></operation></portType>
  <binding name="CalcBinding" type="tns:Calc">
    <soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <operation name="Add"><soap:operation soapAction=""/>
      <input><soap:body use="literal" namespace="urn:calc"/></input><output><soap:body use="literal" namespace="urn:calc"/></output>
    </operation>
  </binding>
  <service name="CalcService"><port name="CalcPort" binding="tns:CalcBinding"><soap:address location="http://h/calc"/></port></service>
</definitions>`;

// Operations that an empty message fits: a document one of an empty element,
// one of optional elements only, and one of two such parts, and an rpc one
// whose part has optional elements only.
const QUIET = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:quiet" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:quiet">
  <wsdl:types><xs:schema targetNamespace="urn:quiet" elementFormDefault="qualified">
    <xs:element name="Ping"><xs:complexType/></xs:element>
    <xs:element name="ListAll"><xs:complexType><xs:sequence>
      <xs:element name="category" type="xs:string" minOccurs="0"/><xs:element name="limit" type="xs:int" minOccurs="0"/>
    </xs:sequence></xs:complexType></xs:element>
    <xs:complexType name="Filter"><xs:sequence><xs:element name="category" type="xs:string" minOccurs="0"/></xs:sequence></xs:complexType>
  </xs:schema></wsdl:types>
  <wsdl:message name="PingIn"><wsdl:part name="ping" element="tns:Ping"/></wsdl:message>
  <wsdl:message name="ListIn"><wsdl:part name="list" element="tns:ListAll"/></wsdl:message>
  <wsdl:message name="BothIn"><wsdl:part name="ping" element="tns:Ping"/><wsdl:part name="list" element="tns:ListAll"/></wsdl:message>
  <wsdl:message name="FindIn"><wsdl:part name="filter" type="tns:Filter"/></wsdl:message>
  <wsdl:portType name="Quiet">
    <wsdl:operation name="Ping"><wsdl:input message="tns:PingIn"/><wsdl:output message="tns:PingIn"/></wsdl:operation>
    <wsdl:operation name="ListAll"><wsdl:input message="tns:ListIn"/><wsdl:output message="tns:ListIn"/></wsdl:operation>
    <wsdl:operation name="Both"><wsdl:input message="tns:BothIn"/><wsdl:output message="tns:BothIn"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:portType name="Finder">
    <wsdl:operation name="Find"><wsdl:input message="tns:FindIn"/><wsdl:output message="tns:FindIn"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="QuietSoap" type="tns:Quiet"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Ping"><soap:operation soapAction="urn:Ping"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
    <wsdl:operation name="ListAll"><soap:operation soapAction="urn:ListAll"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
    <wsdl:operation name="Both"><soap:operation soapAction="urn:Both"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
  </wsdl:binding>
  <wsdl:binding name="FinderSoap" type="tns:Finder"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Find"><soap:operation soapAction=""/>
      <wsdl:input><soap:body use="literal" namespace="urn:quiet"/></wsdl:input><wsdl:output><soap:body use="literal" namespace="urn:quiet"/></wsdl:output></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="Quiet">
    <wsdl:port name="QuietSoap" binding="tns:QuietSoap"><soap:address location="http://h/quiet"/></wsdl:port>
    <wsdl:port name="FinderSoap" binding="tns:FinderSoap"><soap:address location="http://h/finder"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

const shop: Contract = readWsdl([SHOP]);
const calc: Contract = readWsdl([CALC]);
const quiet: Contract = readWsdl([QUIET]);

function operation(contract: Contract, name: string): Operation {
  const found = contract.service.endpoints
    .flatMap((endpoint) => endpoint.operations)
    .find((candidate) => candidate.name === name);
  if (found === undefined) {
    throw new Error(`no operation ${name}`);
  }
  return found;
}

const order = operation(shop, 'Order');
const move = operation(shop, 'Move');
const add = operation(calc, 'Add');

// A value a test expects to be there.
function defined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('the value expected is missing');
  }
  return value;
}

function elements(xml: string): XmlElement[] {
  return readXmlFragment(xml).filter((node): node is XmlElement => node.type === 'element');
}

function xml(written: { readonly elements: readonly XmlElement[] }): string {
  return written.elements.map((element) => writeXml(element)).join('');
}

describe('media types and message codecs', () => {
  it('read a Content-Type, its parameters quoted or not', () => {
    expect(parseMediaType('Application/SOAP+XML; Charset=utf-8; action="urn:a;\\"b\\""')).toEqual({
      type: 'application/soap+xml',
      parameters: { charset: 'utf-8', action: 'urn:a;"b"' },
    });
    expect(parseMediaType('text/xml;charset=UTF-8;broken')).toEqual({
      type: 'text/xml',
      parameters: { charset: 'UTF-8' },
    });
    expect(parseMediaType(undefined)).toBeUndefined();
  });

  it("carry SOAP 1.1's action in SOAPAction, and SOAP 1.2's in the media type", () => {
    expect(SOAP11_CODEC.headersOf('urn:a"b', true)).toEqual({
      'content-type': 'text/xml; charset=utf-8',
      soapaction: '"urn:a\\"b"',
    });
    expect(SOAP11_CODEC.headersOf('urn:a', false)).toEqual({ 'content-type': 'text/xml; charset=utf-8' });
    const media = parseMediaType('text/xml') ?? { type: '', parameters: {} };
    expect([
      SOAP11_CODEC.actionOf(media, ' "urn:a" '),
      SOAP11_CODEC.actionOf(media, 'urn:a'),
      SOAP11_CODEC.actionOf(media, undefined),
    ]).toEqual(['urn:a', 'urn:a', '']);
    expect(SOAP12_CODEC.headersOf('urn:a', true)).toEqual({
      'content-type': 'application/soap+xml; charset=utf-8; action="urn:a"',
    });
    expect(SOAP12_CODEC.headersOf('', true)).toEqual({ 'content-type': 'application/soap+xml; charset=utf-8' });
    const soap12 = parseMediaType('application/soap+xml; action="urn:b"') ?? { type: '', parameters: {} };
    expect([SOAP12_CODEC.actionOf(soap12, 'ignored'), SOAP12_CODEC.actionOf(media, undefined)]).toEqual(['urn:b', '']);
  });

  it('are found by version and by media type', () => {
    expect([codecOf('1.1'), codecOf('1.2')]).toEqual([SOAP11_CODEC, SOAP12_CODEC]);
    expect(codecFor(parseMediaType('text/xml; charset=utf-8'))).toBe(SOAP11_CODEC);
    expect(codecFor(parseMediaType('application/soap+xml'))).toBe(SOAP12_CODEC);
    expect(codecFor(parseMediaType('multipart/related; type="application/xop+xml"'))).toBe('mtom');
    expect(codecFor(parseMediaType('application/json'))).toBe('unknown');
    expect(codecFor(undefined)).toBe('unknown');
  });
});

describe('DocumentLiteralCodec', () => {
  const codec = new DocumentLiteralCodec(shop.schemas);
  const ORDER = '<Order xmlns="urn:shop"><sku>A</sku><quantity>2</quantity></Order>';

  it("reads a message of one part as its element's value", () => {
    expect(codec.read(elements(ORDER), order, 'input', { strict: true })).toEqual({
      value: { sku: 'A', quantity: 2 },
      problems: [],
      ignored: [],
    });
    expect(
      codec.read(elements('<r:Receipt xmlns:r="urn:shop"><r:id>7</r:id></r:Receipt>'), order, 'output', {
        strict: true,
      }).value,
    ).toEqual({
      id: '7',
    });
  });

  it('reads a message of several parts as an object of them, and of none as {}', () => {
    expect(
      codec.read(elements('<From xmlns="urn:shop">a</From><To xmlns="urn:shop">b</To>'), move, 'input', {
        strict: true,
      }).value,
    ).toEqual({
      from: 'a',
      to: 'b',
    });
    expect(codec.read([], move, 'output', { strict: true })).toEqual({ value: {}, problems: [], ignored: [] });
  });

  it('refuses a part missing, and an element more when strict, which lenient leaves out', () => {
    expect(codec.read(elements('<To xmlns="urn:shop">b</To>'), move, 'input', { strict: true })).toEqual({
      value: { to: 'b' },
      problems: ['Body/From: is required, and missing'],
      ignored: [],
    });
    const extra = elements(`${ORDER}<Extra xmlns="urn:shop"/>`);
    expect(codec.read(extra, order, 'input', { strict: true }).problems).toEqual(["Body/Extra: isn't expected here"]);
    expect(codec.read(extra, order, 'input', { strict: false })).toEqual({
      value: { sku: 'A', quantity: 2 },
      problems: [],
      ignored: ['Body/Extra'],
    });
  });

  it('writes a message of one part, of several, and of none', () => {
    expect(xml(codec.write({ sku: 'A', quantity: 2 }, order, 'input', { prefixes: new Prefixes() }))).toBe(
      '<ns1:Order xmlns:ns1="urn:shop"><ns1:sku>A</ns1:sku><ns1:quantity>2</ns1:quantity></ns1:Order>',
    );
    expect(xml(codec.write({ from: 'a', to: 'b' }, move, 'input', { prefixes: new Prefixes() }))).toBe(
      '<ns1:From xmlns:ns1="urn:shop">a</ns1:From><ns1:To xmlns:ns1="urn:shop">b</ns1:To>',
    );
    for (const empty of [undefined, null, {}]) {
      expect(codec.write(empty, move, 'output', { prefixes: new Prefixes() })).toEqual({ elements: [], problems: [] });
    }
  });

  it("names what doesn't fit by its path from body", () => {
    expect(codec.write({ sku: 'A' }, order, 'input', { prefixes: new Prefixes() }).problems).toEqual([
      'body.quantity is required',
    ]);
    expect(codec.write('x', move, 'input', { prefixes: new Prefixes() }).problems).toEqual([
      "body must be an object of the message's parts, not a text",
    ]);
    expect(codec.write({ from: 'a', to: 'b', via: 'c' }, move, 'input', { prefixes: new Prefixes() }).problems).toEqual(
      ["body.via isn't a part of the message"],
    );
    expect(codec.write({ from: 'a' }, move, 'input', { prefixes: new Prefixes() }).problems).toEqual([
      'body.to is required',
    ]);
    expect(codec.write({ x: 1 }, move, 'output', { prefixes: new Prefixes() }).problems).toEqual([
      'body must be empty, {}: the message has no parts',
    ]);
  });
});

describe('a body left out', () => {
  const document = new DocumentLiteralCodec(quiet.schemas);
  const rpc = new RpcLiteralCodec(quiet.schemas);
  const ping = operation(quiet, 'Ping');
  const listAll = operation(quiet, 'ListAll');
  const both = operation(quiet, 'Both');
  const find = operation(quiet, 'Find');

  it('is an empty element, or one of optional elements only, as {} is', () => {
    for (const absent of [undefined, null]) {
      for (const direction of ['input', 'output'] as const) {
        expect(xml(document.write(absent, ping, direction, { prefixes: new Prefixes() }))).toBe(
          '<ns1:Ping xmlns:ns1="urn:quiet"/>',
        );
        expect(xml(document.write(absent, listAll, direction, { prefixes: new Prefixes() }))).toBe(
          '<ns1:ListAll xmlns:ns1="urn:quiet"/>',
        );
      }
    }
    expect(document.write(undefined, listAll, 'input', { prefixes: new Prefixes() })).toEqual(
      document.write({}, listAll, 'input', { prefixes: new Prefixes() }),
    );
  });

  it('is each part empty, when every part of the message fits that', () => {
    for (const absent of [undefined, null, {}, { list: null }]) {
      expect(xml(document.write(absent, both, 'input', { prefixes: new Prefixes() }))).toBe(
        '<ns1:Ping xmlns:ns1="urn:quiet"/><ns1:ListAll xmlns:ns1="urn:quiet"/>',
      );
    }
    expect(xml(rpc.write(undefined, find, 'input', { prefixes: new Prefixes() }))).toBe(
      '<ns1:Find xmlns:ns1="urn:quiet"><filter/></ns1:Find>',
    );
  });

  it('is still required where an element must have content', () => {
    for (const absent of [undefined, null]) {
      expect(document.write(absent, order, 'input', { prefixes: new Prefixes() }).problems).toEqual([
        `body is required${absent === null ? ", and can't be null: its element isn't nillable" : ''}`,
      ]);
      expect(document.write(absent, move, 'input', { prefixes: new Prefixes() }).problems).toEqual([
        'body.from is required',
        'body.to is required',
      ]);
    }
    expect(document.write({ sku: 'A' }, order, 'input', { prefixes: new Prefixes() }).problems).toEqual([
      'body.quantity is required',
    ]);
  });

  describe('where an element is nillable', () => {
    const NIL = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
        xmlns:tns="urn:nil" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:nil">
      <wsdl:types><xs:schema targetNamespace="urn:nil" elementFormDefault="qualified">
        <xs:element name="Note" type="xs:string" nillable="true"/>
        <xs:element name="Tag" type="xs:string" nillable="true"/>
        <xs:complexType name="Filter"><xs:sequence><xs:element name="category" type="xs:string" minOccurs="0"/></xs:sequence></xs:complexType>
      </xs:schema></wsdl:types>
      <wsdl:message name="NoteIn"><wsdl:part name="note" element="tns:Note"/></wsdl:message>
      <wsdl:message name="PairIn"><wsdl:part name="note" element="tns:Note"/><wsdl:part name="tag" element="tns:Tag"/></wsdl:message>
      <wsdl:message name="FindIn"><wsdl:part name="filter" type="tns:Filter"/></wsdl:message>
      <wsdl:portType name="Nil">
        <wsdl:operation name="Note"><wsdl:input message="tns:NoteIn"/></wsdl:operation>
        <wsdl:operation name="Pair"><wsdl:input message="tns:PairIn"/></wsdl:operation>
      </wsdl:portType>
      <wsdl:portType name="Finder">
        <wsdl:operation name="Find"><wsdl:input message="tns:FindIn"/></wsdl:operation>
      </wsdl:portType>
      <wsdl:binding name="NilSoap" type="tns:Nil"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
        <wsdl:operation name="Note"><soap:operation soapAction="urn:Note"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
        <wsdl:operation name="Pair"><soap:operation soapAction="urn:Pair"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
      </wsdl:binding>
      <wsdl:binding name="FinderSoap" type="tns:Finder"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
        <wsdl:operation name="Find"><soap:operation soapAction=""/>
          <wsdl:input><soap:body use="literal" namespace="urn:nil"/></wsdl:input></wsdl:operation>
      </wsdl:binding>
      <wsdl:service name="Nil">
        <wsdl:port name="NilSoap" binding="tns:NilSoap"><soap:address location="http://h/nil"/></wsdl:port>
        <wsdl:port name="FinderSoap" binding="tns:FinderSoap"><soap:address location="http://h/finder"/></wsdl:port>
      </wsdl:service>
    </wsdl:definitions>`;
    const nil: Contract = readWsdl([NIL]);
    const nilDocument = new DocumentLiteralCodec(nil.schemas);
    const nilRpc = new RpcLiteralCodec(nil.schemas);
    const XSI = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

    it('writes null as nil for the element of a one-part message', () => {
      const written = nilDocument.write(null, operation(nil, 'Note'), 'input', { prefixes: new Prefixes() });
      expect(written.problems).toEqual([]);
      expect(xml(written)).toMatch(/^<ns1:Note [^>]*xsi:nil="true"\/>$/);
    });

    it('writes null as nil for a part of a message of several', () => {
      const written = nilDocument.write({ note: null, tag: 'x' }, operation(nil, 'Pair'), 'input', {
        prefixes: new Prefixes(),
      });
      expect(written.problems).toEqual([]);
      expect(xml(written)).toMatch(/<ns1:Note [^>]*xsi:nil="true"\/><ns1:Tag [^>]*>x<\/ns1:Tag>$/);
      // A message that is null is every part missing, which isn't nil.
      expect(nilDocument.write(null, operation(nil, 'Pair'), 'input', { prefixes: new Prefixes() }).problems).toEqual([
        'body.note is required',
        'body.tag is required',
      ]);
    });

    it('writes null as nil for an rpc part, but a missing one empty', () => {
      const find = operation(nil, 'Find');
      const nulled = nilRpc.write({ filter: null }, find, 'input', { prefixes: new Prefixes() });
      expect(nulled.problems).toEqual([]);
      expect(xml(nulled)).toMatch(/<filter [^>]*xsi:nil="true"\/>/);
      expect(xml(nilRpc.write({}, find, 'input', { prefixes: new Prefixes() }))).toBe(
        '<ns1:Find xmlns:ns1="urn:nil"><filter/></ns1:Find>',
      );
      expect(xml(nilRpc.write(null, find, 'input', { prefixes: new Prefixes() }))).toBe(
        '<ns1:Find xmlns:ns1="urn:nil"><filter/></ns1:Find>',
      );
    });

    it('keeps its XSI namespace declared', () => {
      const written = nilDocument.write(null, operation(nil, 'Note'), 'input', { prefixes: new Prefixes() });
      expect(xml(written)).toContain(XSI);
    });
  });
});

describe('RpcLiteralCodec', () => {
  const codec = new RpcLiteralCodec(calc.schemas);
  // As JAX-WS writes rpc/literal: the wrapper qualified, its accessors not.
  const CALL = '<ns2:Add xmlns:ns2="urn:calc"><pair><a>1</a><b>2</b></pair><label>x</label></ns2:Add>';

  it('names its wrappers after the operation', () => {
    expect(RpcLiteralCodec.wrapperOf(add, 'input')).toEqual({ ns: 'urn:calc', local: 'Add' });
    expect(RpcLiteralCodec.wrapperOf(add, 'output')).toEqual({ ns: 'urn:calc', local: 'AddResponse' });
    expect(() => RpcLiteralCodec.wrapperOf({ ...add, output: undefined }, 'output')).toThrow(
      'The operation Add has no output',
    );
  });

  it("reads a call's accessors, unqualified or in the wrapper's namespace", () => {
    expect(codec.read(elements(CALL), add, 'input', { strict: true })).toEqual({
      value: { pair: { a: 1, b: 2 }, label: 'x' },
      problems: [],
      ignored: [],
    });
    const qualified = '<c:Add xmlns:c="urn:calc"><c:pair><a>1</a><b>2</b></c:pair><c:label>x</c:label></c:Add>';
    expect(codec.read(elements(qualified), add, 'input', { strict: true }).value).toEqual({
      pair: { a: 1, b: 2 },
      label: 'x',
    });
  });

  it("refuses a wrong wrapper, but reads an answer's of another name when lenient", () => {
    expect(codec.read(elements('<c:Sub xmlns:c="urn:calc"/>'), add, 'input', { strict: true })).toEqual({
      value: undefined,
      problems: ['Body/Add: is required, and missing'],
      ignored: [],
    });
    expect(codec.read([], add, 'input', { strict: false }).problems).toEqual(['Body/Add: is required, and missing']);
    const answer = elements('<c:AddResult xmlns:c="urn:calc"><sum>3</sum></c:AddResult>');
    expect(codec.read(answer, add, 'output', { strict: true }).problems).toEqual([
      'Body/AddResponse: is required, and missing',
    ]);
    expect(codec.read(answer, add, 'output', { strict: false }).value).toEqual({ sum: 3 });
  });

  it('refuses accessors missing or more, and elements after the wrapper, when strict', () => {
    const odd = elements('<c:Add xmlns:c="urn:calc"><label>x</label><extra/></c:Add><c:More xmlns:c="urn:calc"/>');
    expect(codec.read(odd, add, 'input', { strict: true }).problems).toEqual([
      "Body/More: isn't expected here",
      'Add/pair: is required, and missing',
      "Add/extra: isn't a part of the message",
    ]);
    expect(codec.read(odd, add, 'input', { strict: false })).toEqual({
      value: { label: 'x' },
      problems: ['Add/pair: is required, and missing'],
      ignored: ['Body/More', 'Add/extra'],
    });
    expect(
      codec.read(
        elements('<c:Add xmlns:c="urn:calc"><pair><a>x</a><b>2</b></pair><label>x</label></c:Add>'),
        add,
        'input',
        { strict: true },
      ).problems,
    ).toEqual(["Add/pair/a: isn't an int"]);
  });

  it("writes a wrapper of the parts, accessors unqualified, and names what doesn't fit", () => {
    const written = codec.write({ pair: { a: 1, b: 2 }, label: 'x' }, add, 'input', { prefixes: new Prefixes() });
    expect(xml(written)).toBe('<ns1:Add xmlns:ns1="urn:calc"><pair><a>1</a><b>2</b></pair><label>x</label></ns1:Add>');
    expect(codec.read(written.elements, add, 'input', { strict: true }).value).toEqual({
      pair: { a: 1, b: 2 },
      label: 'x',
    });
    expect(xml(codec.write({ sum: 3 }, add, 'output', { prefixes: new Prefixes() }))).toBe(
      '<ns1:AddResponse xmlns:ns1="urn:calc"><sum>3</sum></ns1:AddResponse>',
    );
    expect(codec.write(7, add, 'input', { prefixes: new Prefixes() }).problems).toEqual([
      "body must be an object of the message's parts, not a number",
    ]);
    expect(codec.write(null, add, 'input', { prefixes: new Prefixes() }).problems).toEqual([
      'body.pair is required',
      'body.label is required',
    ]);
    expect(codec.write({ pair: { a: 1 }, sum: 1 }, add, 'input', { prefixes: new Prefixes() }).problems).toEqual([
      'body.pair.b is required',
      'body.label is required',
      "body.sum isn't a part of the message",
    ]);
  });

  it('is the codec of an rpc operation, as document/literal is of a document one', () => {
    expect(bodyCodecOf(add, calc.schemas)).toBeInstanceOf(RpcLiteralCodec);
    expect(bodyCodecOf(order, shop.schemas)).toBeInstanceOf(DocumentLiteralCodec);
  });
});

describe('headers', () => {
  const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
  const WSA = 'http://www.w3.org/2005/08/addressing';

  it("reads declared header blocks as values, others as their XML, and leaves out WS-Security's and WS-Addressing's", () => {
    const headers = elements(
      `<Trace xmlns="urn:shop">42</Trace><Tags xmlns="urn:shop">a b</Tags>` +
        `<x:Session xmlns:x="urn:x">1</x:Session><x:Session xmlns:x="urn:x">2</x:Session>` +
        `<wsse:Security xmlns:wsse="${WSSE}"/><wsa:Action xmlns:wsa="${WSA}">urn:Order</wsa:Action>`,
    );
    expect(readHeaders(headers, order.input, shop.schemas, { strict: true })).toEqual({
      value: {
        Trace: 42,
        Tags: ['a', 'b'],
        Session: ['<x:Session xmlns:x="urn:x">1</x:Session>', '<x:Session xmlns:x="urn:x">2</x:Session>'],
      },
      problems: [],
      ignored: [],
    });
    expect(
      readHeaders(elements('<Trace xmlns="urn:shop">x</Trace>'), order.input, shop.schemas, { strict: true }).problems,
    ).toEqual(["Header/Trace: isn't an int"]);
    expect(
      readHeaders(elements('<Trace xmlns="urn:shop">x</Trace>'), undefined, shop.schemas, { strict: true }).value,
    ).toEqual({
      Trace: '<Trace xmlns="urn:shop">x</Trace>',
    });
    expect(isProcessorHeader(defined(elements(`<wsa:To xmlns:wsa="${WSA}"/>`)[0]))).toBe(true);
  });

  it("writes declared header blocks from values, a list's from one list, and others from their XML", () => {
    const written = writeHeaders(
      {
        Trace: 42,
        Tags: ['a', 'b'],
        Session: ['<x:Session xmlns:x="urn:x">1</x:Session>', '<x:Session xmlns:x="urn:x">2</x:Session>'],
        Skipped: undefined,
      },
      order.input,
      shop.schemas,
      { prefixes: new Prefixes() },
    );
    expect(written.problems).toEqual([]);
    expect(xml(written)).toBe(
      '<ns1:Trace xmlns:ns1="urn:shop">42</ns1:Trace><ns1:Tags xmlns:ns1="urn:shop">a b</ns1:Tags>' +
        '<x:Session xmlns:x="urn:x">1</x:Session><x:Session xmlns:x="urn:x">2</x:Session>',
    );
    expect(writeHeaders(undefined, order.input, shop.schemas, { prefixes: new Prefixes() })).toEqual({
      elements: [],
      problems: [],
    });
  });

  it("names header blocks that don't fit by their paths", () => {
    const problems = writeHeaders(
      {
        Trace: 'x',
        Number: 1,
        Broken: '<Broken>',
        Two: '<Two/><Two/>',
        Named: '<Other/>',
        Stray: 'text<Stray/>',
        Security: `<wsse:Security xmlns:wsse="${WSSE}"/>`,
        Action: [`<wsa:Action xmlns:wsa="${WSA}">a</wsa:Action>`],
      },
      order.input,
      shop.schemas,
      { prefixes: new Prefixes(), path: 'request.headers' },
    ).problems;
    expect(problems.map((problem) => problem.replace(/: The XML.*$/, ''))).toEqual([
      'request.headers.Trace must be a whole number, or one in a text, not a text',
      "request.headers.Number must be the XML of a header block, a text, since the binding doesn't declare it",
      'request.headers.Broken must be well-formed XML',
      'request.headers.Two must be the XML of one element, Two',
      'request.headers.Named must be the XML of one element, Named',
      'request.headers.Stray must be the XML of one element, Stray',
      'request.headers.Security is a header of WS-Security, which the settings give',
      'request.headers.Action[0] is a header of WS-Addressing, which the settings give',
    ]);
  });
});

describe('faultOf', () => {
  it("finds the declared fault whose element a detail's first entry is", () => {
    const detail = elements('<OutOfStock xmlns="urn:shop"><sku>A</sku></OutOfStock>');
    expect(faultOf(order, detail)?.name).toBe('OutOfStock');
    expect(faultOf(order, elements('<Other xmlns="urn:shop"/>'))).toBeUndefined();
    expect(faultOf(order, [])).toBeUndefined();
    expect(faultOf(order, undefined)).toBeUndefined();
    expect(faultOf(move, detail)).toBeUndefined();
  });

  it('leaves document read from the WSDL as it was', () => {
    expect(readXml(SHOP).root.local).toBe('definitions');
  });
});
