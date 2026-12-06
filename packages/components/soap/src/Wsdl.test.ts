import { SoapError } from './Errors';
import { dispatch, readWsdl } from './Wsdl';
import type { Endpoint, Operation } from './Wsdl';

// A WSDL as WCF writes one: an endpoint of each version, wrapped
// document/literal, WS-Addressing's actions, a header part and a fault.
const ORDERS = `<?xml version="1.0" encoding="utf-8"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:wsaw="http://www.w3.org/2006/05/addressing/wsdl"
    xmlns:tns="http://example.com/orders" xmlns:xs="http://www.w3.org/2001/XMLSchema"
    targetNamespace="http://example.com/orders" name="OrderService">
  <wsdl:types>
    <xs:schema targetNamespace="http://example.com/orders" elementFormDefault="qualified">
      <xs:element name="PlaceOrder"><xs:complexType><xs:sequence>
        <xs:element name="customerId" type="xs:string"/>
        <xs:element name="item" maxOccurs="unbounded"><xs:complexType><xs:sequence>
          <xs:element name="sku" type="xs:string"/><xs:element name="quantity" type="xs:int"/>
        </xs:sequence></xs:complexType></xs:element>
      </xs:sequence></xs:complexType></xs:element>
      <xs:element name="PlaceOrderResponse"><xs:complexType><xs:sequence>
        <xs:element name="orderId" type="xs:long"/><xs:element name="total" type="xs:decimal"/>
      </xs:sequence></xs:complexType></xs:element>
      <xs:element name="GetOrder"><xs:complexType><xs:sequence><xs:element name="orderId" type="xs:long"/></xs:sequence></xs:complexType></xs:element>
      <xs:element name="GetOrderResponse"><xs:complexType><xs:sequence><xs:element name="status" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
      <xs:element name="Notify"><xs:complexType><xs:sequence><xs:element name="message" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
      <xs:element name="OutOfStock"><xs:complexType><xs:sequence>
        <xs:element name="sku" type="xs:string"/><xs:element name="available" type="xs:int"/>
      </xs:sequence></xs:complexType></xs:element>
      <xs:element name="CorrelationId" type="xs:string"/>
    </xs:schema>
  </wsdl:types>
  <wsdl:message name="PlaceOrderIn"><wsdl:part name="parameters" element="tns:PlaceOrder"/><wsdl:part name="correlation" element="tns:CorrelationId"/></wsdl:message>
  <wsdl:message name="PlaceOrderOut"><wsdl:part name="parameters" element="tns:PlaceOrderResponse"/></wsdl:message>
  <wsdl:message name="GetOrderIn"><wsdl:part name="parameters" element="tns:GetOrder"/></wsdl:message>
  <wsdl:message name="GetOrderOut"><wsdl:part name="parameters" element="tns:GetOrderResponse"/></wsdl:message>
  <wsdl:message name="NotifyIn"><wsdl:part name="parameters" element="tns:Notify"/></wsdl:message>
  <wsdl:message name="OutOfStockFault"><wsdl:part name="detail" element="tns:OutOfStock"/></wsdl:message>
  <wsdl:portType name="Orders">
    <wsdl:operation name="PlaceOrder">
      <wsdl:input message="tns:PlaceOrderIn" wsaw:Action="http://example.com/orders/Orders/PlaceOrder"/>
      <wsdl:output message="tns:PlaceOrderOut" wsaw:Action="http://example.com/orders/Orders/PlaceOrderResponse"/>
      <wsdl:fault name="OutOfStock" message="tns:OutOfStockFault"/>
    </wsdl:operation>
    <wsdl:operation name="GetOrder"><wsdl:input message="tns:GetOrderIn"/><wsdl:output message="tns:GetOrderOut"/></wsdl:operation>
    <wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="OrdersSoap" type="tns:Orders">
    <soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="PlaceOrder">
      <soap:operation soapAction="http://example.com/orders/Orders/PlaceOrder" style="document"/>
      <wsdl:input><soap:body use="literal" parts="parameters"/><soap:header message="tns:PlaceOrderIn" part="correlation" use="literal"/></wsdl:input>
      <wsdl:output><soap:body use="literal"/></wsdl:output>
      <wsdl:fault name="OutOfStock"><soap:fault name="OutOfStock" use="literal"/></wsdl:fault>
    </wsdl:operation>
    <wsdl:operation name="GetOrder"><soap:operation soapAction="urn:GetOrder"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
    <wsdl:operation name="Notify"><soap:operation soapAction="urn:Notify"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
  </wsdl:binding>
  <wsdl:binding name="OrdersSoap12" type="tns:Orders">
    <soap12:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="PlaceOrder">
      <soap12:operation soapAction="http://example.com/orders/Orders/PlaceOrder" style="document"/>
      <wsdl:input><soap12:body use="literal" parts="parameters"/><soap12:header message="tns:PlaceOrderIn" part="correlation" use="literal"/></wsdl:input>
      <wsdl:output><soap12:body use="literal"/></wsdl:output>
      <wsdl:fault name="OutOfStock"><soap12:fault name="OutOfStock" use="literal"/></wsdl:fault>
    </wsdl:operation>
    <wsdl:operation name="GetOrder"><soap12:operation soapAction="urn:GetOrder"/>
      <wsdl:input><soap12:body use="literal"/></wsdl:input><wsdl:output><soap12:body use="literal"/></wsdl:output></wsdl:operation>
    <wsdl:operation name="Notify"><soap12:operation soapAction="urn:Notify"/><wsdl:input><soap12:body use="literal"/></wsdl:input></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="OrderService">
    <wsdl:port name="OrdersSoap" binding="tns:OrdersSoap"><soap:address location="http://localhost:8080/orders"/></wsdl:port>
    <wsdl:port name="OrdersSoap12" binding="tns:OrdersSoap12"><soap12:address location="http://localhost:8080/orders"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

// rpc/literal, as JAX-WS writes it, with a default namespace of WSDL's.
const CALC = `<definitions xmlns="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:calc" xmlns:xsd="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:calc" name="Calc">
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
  <service name="CalcService"><port name="CalcPort" binding="tns:CalcBinding"><soap:address location="http://localhost/calc"/></port></service>
</definitions>`;

// A value a test expects to be there.
function defined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('the value expected is missing');
  }
  return value;
}

function operationOf(endpoint: Endpoint | undefined, name: string): Operation {
  const operation = endpoint?.operations.find((candidate) => candidate.name === name);
  if (operation === undefined) {
    throw new Error(`no operation ${name}`);
  }
  return operation;
}

// A WSDL of one service, with the given definitions in place of CALC's binding and service.
function calcWith(binding: string): string {
  return CALC.replace(/<binding[\s\S]*<\/service>/, binding);
}

describe('readWsdl', () => {
  it("reads a service's endpoints of both versions, at the paths of their addresses", () => {
    const contract = readWsdl([ORDERS]);
    expect(contract.service.name).toEqual({ ns: 'http://example.com/orders', local: 'OrderService' });
    expect(
      contract.service.endpoints.map((endpoint) => [endpoint.name, endpoint.version, endpoint.path, endpoint.address]),
    ).toEqual([
      ['OrdersSoap', '1.1', '/orders', 'http://localhost:8080/orders'],
      ['OrdersSoap12', '1.2', '/orders', 'http://localhost:8080/orders'],
    ]);
    expect(contract.warnings).toEqual([]);
    expect(contract.documents.map((document) => [document.kind, document.where])).toEqual([['wsdl', 'the WSDL']]);
  });

  it("reads an operation's messages, header parts, faults, actions and dispatch", () => {
    const [soap11] = readWsdl([ORDERS]).service.endpoints;
    const place = operationOf(soap11, 'PlaceOrder');
    expect(place).toMatchObject({
      style: 'document',
      soapAction: 'http://example.com/orders/Orders/PlaceOrder',
      oneWay: false,
      dispatch: { ns: 'http://example.com/orders', local: 'PlaceOrder' },
      input: { action: 'http://example.com/orders/Orders/PlaceOrder', namespace: '' },
      output: { action: 'http://example.com/orders/Orders/PlaceOrderResponse' },
    });
    expect(place.input.parts.map((part) => [part.name, part.element?.name.local])).toEqual([
      ['parameters', 'PlaceOrder'],
    ]);
    expect(place.input.headers.map((header) => [header.part, header.element.name.local])).toEqual([
      ['correlation', 'CorrelationId'],
    ]);
    expect(place.faults.map((fault) => [fault.name, fault.element?.name.local, fault.action])).toEqual([
      ['OutOfStock', 'OutOfStock', 'http://example.com/orders/Orders/PlaceOrder/Fault/OutOfStock'],
    ]);
    const get = operationOf(soap11, 'GetOrder');
    expect([get.soapAction, get.input.action, get.output?.action]).toEqual([
      'urn:GetOrder',
      'http://example.com/orders/Orders/GetOrderRequest',
      'http://example.com/orders/Orders/GetOrderResponse',
    ]);
    const notify = operationOf(soap11, 'Notify');
    expect([notify.oneWay, notify.output, notify.input.action]).toEqual([
      true,
      undefined,
      'http://example.com/orders/Orders/Notify',
    ]);
  });

  it("reads rpc/literal, with parts of types, dispatched by the operation's name", () => {
    const add = operationOf(readWsdl([CALC]).service.endpoints[0], 'Add');
    expect(add).toMatchObject({ style: 'rpc', soapAction: '', dispatch: { ns: 'urn:calc', local: 'Add' } });
    expect(add.input.namespace).toBe('urn:calc');
    expect(add.input.parts.map((part) => [part.name, part.type?.name?.local])).toEqual([
      ['pair', 'Pair'],
      ['label', 'string'],
    ]);
    // A namespace of urn: delimits its default actions with colons.
    expect(add.input.action).toBe('urn:calc:Calc:AddRequest');
  });

  it('resolves imports by namespace among the files given, WSDLs and schemas', () => {
    const abstract = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:t="urn:t" xmlns:x="urn:x" targetNamespace="urn:t">
        <wsdl:types><xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t">
          <xs:import namespace="urn:x" schemaLocation="http://elsewhere.example/x.xsd"/></xs:schema></wsdl:types>
        <wsdl:message name="In"><wsdl:part name="p" element="x:Ping"/></wsdl:message>
        <wsdl:portType name="P"><wsdl:operation name="Ping"><wsdl:input message="t:In"/></wsdl:operation></wsdl:portType>
      </wsdl:definitions>`;
    const concrete = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
          xmlns:t="urn:t" targetNamespace="urn:c">
        <wsdl:import namespace="urn:t" location="https://elsewhere.example/abstract.wsdl"/>
        <wsdl:binding name="B" type="t:P"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
          <wsdl:operation name="Ping"><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
        <wsdl:service name="S"><wsdl:port name="Port" binding="c:B" xmlns:c="urn:c"><soap:address location="http://h/ping"/></wsdl:port></wsdl:service>
      </wsdl:definitions>`;
    const schema = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:x"><xs:element name="Ping" type="xs:string"/></xs:schema>`;
    const contract = readWsdl([concrete, abstract, schema]);
    expect(operationOf(contract.service.endpoints[0], 'Ping').dispatch).toEqual({ ns: 'urn:x', local: 'Ping' });
    expect(contract.documents.map((document) => [document.kind, document.targetNamespace, document.where])).toEqual([
      ['wsdl', 'urn:c', 'wsdl[0]'],
      ['wsdl', 'urn:t', 'wsdl[1]'],
      ['schema', 'urn:x', 'wsdl[2]'],
    ]);
    expect(() => readWsdl([concrete, abstract])).toThrow(
      'the element {urn:x}Ping is of a namespace that none of the files given declares',
    );
  });

  it('takes a schema without a namespace into the namespace that includes it', () => {
    const wsdl = calcWith(`<binding name="CalcBinding" type="tns:Calc">
        <soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
        <operation name="Add"><input><soap:body use="literal" namespace="urn:calc"/></input><output><soap:body use="literal" namespace="urn:calc"/></output></operation>
      </binding>
      <service name="CalcService"><port name="CalcPort" binding="tns:CalcBinding"><soap:address location="http://localhost/calc"/></port></service>`)
      .replace(
        '<xsd:complexType name="Pair">',
        '<xsd:include schemaLocation="pair.xsd"/><xsd:complexType name="Unused">',
      )
      .replace('type="tns:Pair"', 'type="tns:Point"');
    const chameleon = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:complexType name="Point"><xs:sequence>
      <xs:element name="x" type="xs:int"/></xs:sequence></xs:complexType></xs:schema>`;
    const add = operationOf(readWsdl([wsdl, chameleon]).service.endpoints[0], 'Add');
    expect(add.input.parts[0]?.type?.name).toEqual({ ns: 'urn:calc', local: 'Point' });
  });

  it('takes a service by name, and needs one where the WSDL has several', () => {
    const two = ORDERS.replace(
      '</wsdl:definitions>',
      `<wsdl:service name="Other"><wsdl:port name="P" binding="tns:OrdersSoap"><soap:address location="http://h/other"/></wsdl:port></wsdl:service></wsdl:definitions>`,
    );
    expect(readWsdl([two], { service: 'Other' }).service.endpoints.map((endpoint) => endpoint.path)).toEqual([
      '/other',
    ]);
    expect(() => readWsdl([two])).toThrow(
      'The WSDL has more than one service, OrderService, Other: name one with service',
    );
    expect(() => readWsdl([two], { service: 'Missing' })).toThrow(
      'The WSDL has no service Missing; it has OrderService, Other',
    );
    expect(() => readWsdl([ORDERS.replace(/<wsdl:service[\s\S]*<\/wsdl:service>/, '')])).toThrow(
      'The WSDL declares no service',
    );
  });

  it("leaves out the ports and operations SOAP over HTTP doesn't carry, with warnings", () => {
    const wsdl = ORDERS.replace(
      '</wsdl:service>',
      `<wsdl:port name="Jms" binding="tns:OrdersJms"><soap:address location="jms:queue"/></wsdl:port>
       <wsdl:port name="Get" binding="tns:OrdersGet"/></wsdl:service>
       <wsdl:binding name="OrdersJms" type="tns:Orders"><soap:binding transport="http://www.w3.org/2010/soapjms/"/></wsdl:binding>
       <wsdl:binding name="OrdersGet" type="tns:Orders"><http:binding xmlns:http="http://schemas.xmlsoap.org/wsdl/http/" verb="GET"/></wsdl:binding>`,
    )
      .replace(
        '<wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn"/></wsdl:operation>',
        `<wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn"/></wsdl:operation>
       <wsdl:operation name="Push"><wsdl:output message="tns:NotifyIn"/><wsdl:input message="tns:NotifyIn"/></wsdl:operation>`,
      )
      .replace(
        '<wsdl:operation name="Notify"><soap:operation soapAction="urn:Notify"/>',
        '<wsdl:operation name="Push"/><wsdl:operation name="Notify"><soap:operation soapAction="urn:Notify"/>',
      );
    const contract = readWsdl([wsdl]);
    expect(contract.service.endpoints.map((endpoint) => endpoint.name)).toEqual(['OrdersSoap', 'OrdersSoap12']);
    expect(contract.warnings).toEqual([
      "The operation Push is a notification or a solicit-response, which SOAP over HTTP doesn't carry, and isn't served or called",
      "The port Jms is bound to SOAP over http://www.w3.org/2010/soapjms/, not HTTP, and isn't served or called",
      "The port Get isn't bound to SOAP, and isn't served or called",
    ]);
  });

  it("refuses rpc/encoded and MIME, which aren't supported yet, naming their tickets", () => {
    expect(() =>
      readWsdl([
        CALC.replace(/use="literal" namespace="urn:calc"\/><\/input>/, 'use="encoded" namespace="urn:calc"/></input>'),
      ]),
    ).toThrow(
      /the WSDL, line \d+: the operation Add is rpc\/encoded, SOAP's section 5 encoding, which isn't supported yet \(#268\)/,
    );
    const mime = CALC.replace(
      '<output><soap:body use="literal" namespace="urn:calc"/></output>',
      '<output><mime:multipartRelated xmlns:mime="http://schemas.xmlsoap.org/wsdl/mime/"/></output>',
    );
    expect(() => readWsdl([mime])).toThrow("the operation Add binds MIME parts, which aren't supported yet (#266)");
    const encodedFault = ORDERS.replace(
      '<soap:fault name="OutOfStock" use="literal"/>',
      '<soap:fault name="OutOfStock" use="encoded"/>',
    );
    expect(() => readWsdl([encodedFault])).toThrow(
      "the fault OutOfStock is encoded, SOAP's section 5 encoding, which isn't supported yet (#268)",
    );
  });

  it("refuses what can't be read, naming the file and line", () => {
    const expectWsdlError = (texts: string[], message: string | RegExp): void => {
      let caught: unknown;
      try {
        readWsdl(texts);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SoapError);
      expect((caught as SoapError).code).toBe('SOAP_INVALID_WSDL');
      expect((caught as SoapError).message).toMatch(message);
    };
    expectWsdlError([], 'No WSDL is given');
    expectWsdlError(['<wsdl:definitions'], /^the WSDL: The XML isn't well-formed/);
    expectWsdlError(
      ['<description xmlns="http://www.w3.org/ns/wsdl"/>'],
      "the WSDL: WSDL 2.0 isn't supported, only WSDL 1.1",
    );
    expectWsdlError(['<html/>'], "the WSDL: isn't a WSDL 1.1 or an XML Schema, but html");
    expectWsdlError(
      ['<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>', CALC],
      "wsdl[0]: the first file isn't a WSDL",
    );
    expectWsdlError(
      [CALC.replace('message="tns:AddResponse"', 'message="tns:Missing"')],
      /line \d+: the message \{urn:calc\}Missing isn't declared by the WSDLs given/,
    );
    expectWsdlError(
      [CALC.replace('message="tns:AddResponse"', 'message="u:Missing"')],
      /the message of Add, u:Missing, has a prefix that isn't declared/,
    );
    expectWsdlError(
      [CALC.replace('<operation name="Add"><soap:operation', '<operation name="Sub"><soap:operation')],
      "the operation Sub isn't one of its port type's",
    );
    expectWsdlError(
      [CALC.replace('binding="tns:CalcBinding"', 'binding="tns:Missing"')],
      "the binding {urn:calc}Missing isn't declared by the WSDLs given",
    );
    expectWsdlError([CALC.replace(' binding="tns:CalcBinding"', '')], "the binding of port CalcPort isn't given");
    expectWsdlError(
      [CALC.replace('<soap:binding style="rpc"', '<soap:binding style="document"')],
      'the part pair of Add is document/literal, and has a type, where an element is needed',
    );
    expectWsdlError(
      [ORDERS.replace('part="correlation"', 'part="missing"')],
      'the message PlaceOrderIn has no part missing',
    );
    expectWsdlError(
      [
        ORDERS.replace(
          '<wsdl:part name="correlation" element="tns:CorrelationId"/>',
          '<wsdl:part name="correlation" type="xs:string"/>',
        ),
      ],
      'the header part correlation of PlaceOrder has a type, where an element is needed',
    );
    expectWsdlError(
      [
        CALC.replace(/<port name="CalcPort"[\s\S]*<\/port>/, '<port name="X" binding="tns:CalcBinding"/>').replace(
          '<soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>',
          '',
        ),
      ],
      'the service CalcService has no endpoint of SOAP 1.1 or 1.2 over HTTP',
    );
  });

  it("refuses two operations a call can't tell apart", () => {
    const twin = ORDERS.replace(
      '<wsdl:part name="parameters" element="tns:GetOrder"/>',
      '<wsdl:part name="parameters" element="tns:Notify"/>',
    )
      .replace(/soapAction="urn:GetOrder"/g, 'soapAction="urn:Notify"')
      .replace(
        '<wsdl:operation name="GetOrder"><wsdl:input message="tns:GetOrderIn"/>',
        '<wsdl:operation name="GetOrder"><wsdl:input message="tns:GetOrderIn" wsaw:Action="same"/>',
      )
      .replace(
        '<wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn"/>',
        '<wsdl:operation name="Notify"><wsdl:input message="tns:NotifyIn" wsaw:Action="same"/>',
      );
    expect(() => readWsdl([twin])).toThrow(
      "the operations GetOrder and Notify of port OrdersSoap have the element {http://example.com/orders}Notify and the same actions, so a call can't tell them apart",
    );
  });
});

describe('dispatch', () => {
  const [endpoint] = readWsdl([ORDERS]).service.endpoints;
  const target = defined(endpoint);
  const place = { ns: 'http://example.com/orders', local: 'PlaceOrder' };

  it('finds an operation by its element, with its action or an empty one', () => {
    expect(dispatch(target, place, '')).toMatchObject({ operation: { name: 'PlaceOrder' } });
    expect(dispatch(target, place, 'http://example.com/orders/Orders/PlaceOrder')).toMatchObject({
      operation: { name: 'PlaceOrder' },
    });
    expect(dispatch(target, place, 'urn:unknown')).toMatchObject({ operation: { name: 'PlaceOrder' } });
  });

  it('refuses an element of no operation, and an action of another operation', () => {
    expect(dispatch(target, { ns: 'urn:x', local: 'X' }, '')).toEqual({ problem: 'operation' });
    expect(dispatch(target, undefined, '')).toEqual({ problem: 'operation' });
    expect(dispatch(target, place, 'urn:GetOrder')).toEqual({ problem: 'action' });
  });
});
