import { NS } from './Names';
import { SchemaSet } from './Schema';
import { childPath, Prefixes, XmlType } from './Values';
import { readXml, writeXml } from './Xml';

const SCHEMA = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:orders"
    targetNamespace="urn:orders" elementFormDefault="qualified">
  <xs:element name="Order" type="tns:Order"/>
  <xs:complexType name="Order">
    <xs:sequence>
      <xs:element name="id" type="xs:long"/>
      <xs:element name="customer" type="tns:Customer"/>
      <xs:element name="item" type="tns:Item" maxOccurs="unbounded"/>
      <xs:element name="note" type="xs:string" minOccurs="0" nillable="true"/>
      <xs:choice>
        <xs:element name="card" type="xs:string"/>
        <xs:element name="invoice" type="xs:boolean"/>
      </xs:choice>
      <xs:element name="total" type="tns:Amount"/>
      <xs:element name="tags" type="tns:Tags" minOccurs="0"/>
      <xs:element name="status" type="tns:Status" minOccurs="0"/>
    </xs:sequence>
    <xs:attribute name="id" type="xs:string"/>
    <xs:attribute name="version" type="xs:int" use="required"/>
  </xs:complexType>
  <xs:complexType name="Customer">
    <xs:all>
      <xs:element name="name" type="xs:string"/>
      <xs:element name="email" type="xs:string" minOccurs="0"/>
    </xs:all>
  </xs:complexType>
  <xs:complexType name="Item">
    <xs:sequence>
      <xs:element name="sku" type="xs:string"/>
      <xs:element name="quantity" type="xs:int"/>
    </xs:sequence>
  </xs:complexType>
  <xs:complexType name="Amount">
    <xs:simpleContent>
      <xs:extension base="xs:decimal"><xs:attribute name="currency" type="xs:string" use="required"/></xs:extension>
    </xs:simpleContent>
  </xs:complexType>
  <xs:simpleType name="Tags"><xs:list itemType="xs:string"/></xs:simpleType>
  <xs:simpleType name="Status">
    <xs:restriction base="xs:string"><xs:enumeration value="open"/><xs:enumeration value="closed"/></xs:restriction>
  </xs:simpleType>

  <xs:element name="Shape" type="tns:Shape"/>
  <xs:complexType name="Shape" abstract="true">
    <xs:sequence><xs:element name="name" type="xs:string"/></xs:sequence>
  </xs:complexType>
  <xs:complexType name="Circle">
    <xs:complexContent><xs:extension base="tns:Shape">
      <xs:sequence><xs:element name="radius" type="xs:double"/></xs:sequence>
    </xs:extension></xs:complexContent>
  </xs:complexType>

  <xs:element name="Tree" type="tns:Node"/>
  <xs:complexType name="Node">
    <xs:sequence>
      <xs:element name="value" type="xs:int"/>
      <xs:element name="child" type="tns:Node" minOccurs="0" maxOccurs="unbounded"/>
    </xs:sequence>
  </xs:complexType>

  <xs:element name="Open">
    <xs:complexType>
      <xs:sequence>
        <xs:element name="kind" type="xs:string"/>
        <xs:any namespace="##other" processContents="lax" minOccurs="0" maxOccurs="unbounded"/>
      </xs:sequence>
      <xs:anyAttribute/>
    </xs:complexType>
  </xs:element>
  <xs:element name="Blob" type="xs:anyType"/>
  <xs:element name="Untyped"/>
  <xs:element name="Text">
    <xs:complexType mixed="true">
      <xs:sequence><xs:element name="b" type="xs:string" minOccurs="0" maxOccurs="unbounded"/></xs:sequence>
    </xs:complexType>
  </xs:element>
  <xs:element name="Grouped">
    <xs:complexType>
      <xs:sequence><xs:group ref="tns:Pair"/></xs:sequence>
      <xs:attributeGroup ref="tns:Audit"/>
    </xs:complexType>
  </xs:element>
  <xs:group name="Pair">
    <xs:sequence><xs:element name="left" type="xs:int"/><xs:element name="right" type="xs:int"/></xs:sequence>
  </xs:group>
  <xs:attributeGroup name="Audit"><xs:attribute name="by" type="xs:string"/></xs:attributeGroup>
  <xs:element name="Empty"><xs:complexType/></xs:element>
  <xs:element name="Plain">
    <xs:complexType><xs:sequence><xs:element name="a" type="xs:string" form="unqualified"/></xs:sequence></xs:complexType>
  </xs:element>
  <xs:element name="Pairs">
    <xs:complexType>
      <xs:sequence maxOccurs="unbounded"><xs:element name="k" type="xs:string"/><xs:element name="v" type="xs:int"/></xs:sequence>
    </xs:complexType>
  </xs:element>
  <xs:element name="Fixed" type="xs:string" fixed="x"/>
  <xs:element name="Code" type="xs:QName"/>
  <xs:element name="Count" type="xs:int" nillable="true"/>
  <xs:element name="Options">
    <xs:complexType>
      <xs:choice minOccurs="0" maxOccurs="unbounded">
        <xs:element name="flag" type="xs:string"/>
        <xs:element name="level" type="xs:int"/>
      </xs:choice>
    </xs:complexType>
  </xs:element>
  <xs:element name="Head" type="xs:string" abstract="true"/>
  <xs:element name="Holder">
    <xs:complexType><xs:sequence><xs:element ref="tns:Head" minOccurs="0"/></xs:sequence></xs:complexType>
  </xs:element>
</xs:schema>`;

// A value a test expects to be there.
function defined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('the value expected is missing');
  }
  return value;
}

const schemas = new SchemaSet([{ schema: readXml(SCHEMA).root, where: 'test' }]);
const typeOf = (local: string): XmlType => new XmlType(schemas, schemas.element({ ns: 'urn:orders', local }));
const strict = (local: string, xml: string): ReturnType<XmlType['read']> =>
  typeOf(local).read(readXml(xml).root, { strict: true });
const lenient = (local: string, xml: string): ReturnType<XmlType['read']> =>
  typeOf(local).read(readXml(xml).root, { strict: false });
const written = (local: string, value: unknown): string => {
  const result = typeOf(local).write(value);
  if (result.element === undefined) {
    throw new Error(result.problems.join('; '));
  }
  return writeXml(result.element);
};
const problemsOf = (local: string, value: unknown): readonly string[] => typeOf(local).write(value).problems;

// An order as .NET writes one: a default namespace, and xsi declared at the root.
const ORDER = `<Order xmlns="urn:orders" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="o-1" version="2">
  <id>12</id>
  <customer><name>Ann</name></customer>
  <item><sku>A</sku><quantity>1</quantity></item>
  <item><sku>B</sku><quantity>2</quantity></item>
  <note xsi:nil="true"/>
  <card>4111</card>
  <total currency="EUR">12.50</total>
  <tags>a b</tags>
  <status>open</status>
</Order>`;

const ORDER_VALUE = {
  '@id': 'o-1',
  version: 2,
  id: '12',
  customer: { name: 'Ann' },
  item: [
    { sku: 'A', quantity: 1 },
    { sku: 'B', quantity: 2 },
  ],
  note: null,
  card: '4111',
  total: { currency: 'EUR', $value: '12.50' },
  tags: ['a', 'b'],
  status: 'open',
};

describe('XmlType reading', () => {
  it('reads a message into a value, whatever its prefixes', () => {
    expect(strict('Order', ORDER)).toEqual({ value: ORDER_VALUE, problems: [], ignored: [] });
    const java = ORDER.replace(/<(\/?)(\w)/g, '<$1ns2:$2').replace('xmlns="urn:orders"', 'xmlns:ns2="urn:orders"');
    expect(strict('Order', java).value).toEqual(ORDER_VALUE);
  });

  it('gives a repeating element a list, even of one, and leaves an absent optional one out', () => {
    const value = strict(
      'Order',
      '<Order xmlns="urn:orders" version="1"><id>1</id><customer><name>A</name></customer><item><sku>A</sku><quantity>1</quantity></item><invoice>true</invoice><total currency="EUR">1</total></Order>',
    ).value;
    expect(value).toEqual({
      version: 1,
      id: '1',
      customer: { name: 'A' },
      item: [{ sku: 'A', quantity: 1 }],
      invoice: true,
      total: { currency: 'EUR', $value: '1' },
    });
  });

  it('names every problem by its path, never a value', () => {
    const result = strict(
      'Order',
      `<Order xmlns="urn:orders"><id>x</id><item><sku>A</sku><quantity>secret</quantity></item><item><sku>B</sku></item><card>1</card><total>1</total><status>gone</status></Order>`,
    );
    expect(result.problems).toEqual([
      'Order/@version: is required',
      "Order/id: isn't a long",
      'Order/customer: is required, and missing',
      "Order/item[1]/quantity: isn't an int",
      'Order/item[2]/quantity: is required, and missing',
      'Order/total/@currency: is required',
      "Order/status: isn't one of the values its type allows",
    ]);
    expect(result.problems.join()).not.toContain('secret');
  });

  it("refuses what the type doesn't declare when strict, and leaves it out when lenient", () => {
    const extra = ORDER.replace('<id>12</id>', '<id>12</id><extra>1</extra>').replace(
      'version="2"',
      'version="2" added="1"',
    );
    expect(strict('Order', extra).problems).toEqual([
      "Order/@added: isn't an attribute of its type",
      "Order/extra: isn't an element of its type",
    ]);
    expect(lenient('Order', extra)).toEqual({
      value: ORDER_VALUE,
      problems: [],
      ignored: ['Order/@added', 'Order/extra'],
    });
  });

  it('refuses a value of the wrong kind, or a required element missing, even when lenient', () => {
    expect(lenient('Order', ORDER.replace('<id>12</id>', '<id>twelve</id>')).problems).toEqual([
      "Order/id: isn't a long",
    ]);
    expect(lenient('Order', ORDER.replace('<customer><name>Ann</name></customer>', '')).problems).toEqual([
      'Order/customer: is required, and missing',
    ]);
  });

  it('reads xsi:nil only of a nillable element', () => {
    const nil = '<Count xmlns="urn:orders" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:nil="1"/>';
    expect(strict('Count', nil).value).toBeNull();
    expect(strict('Count', nil.replace('/>', '>1</Count>')).problems).toEqual(['Count: is nil, but has content']);
    expect(strict('Fixed', nil.replace(/Count/g, 'Fixed')).problems).toEqual([
      "Fixed: is nil, but its element isn't nillable",
    ]);
  });

  it('reads a derived type by its xsi:type, with "$type"', () => {
    const circle = `<s:Shape xmlns:s="urn:orders" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="s:Circle"><s:name>c</s:name><s:radius>2.5</s:radius></s:Shape>`;
    expect(strict('Shape', circle).value).toEqual({ name: 'c', radius: 2.5, $type: 'Circle' });
    expect(strict('Shape', circle.replace(' xsi:type="s:Circle"', '')).problems).toEqual([
      'Shape: is of an abstract type, Shape, without an xsi:type',
    ]);
    expect(strict('Shape', circle.replace('s:Circle', 's:Missing')).problems).toEqual([
      "Shape: its xsi:type names a type that its schemas don't declare",
    ]);
    expect(strict('Shape', circle.replace('s:Circle', 's:Item')).problems).toEqual([
      "Shape: its xsi:type, Item, isn't derived from the type of its element",
    ]);
  });

  it('reads a type that holds itself', () => {
    expect(
      strict('Tree', '<Tree xmlns="urn:orders"><value>1</value><child><value>2</value></child></Tree>').value,
    ).toEqual({
      value: 1,
      child: [{ value: 2, child: [] }],
    });
  });

  it('reads wildcards, anyType and mixed content as their XML', () => {
    expect(
      strict('Open', '<Open xmlns="urn:orders" x:k="1" xmlns:x="urn:x"><kind>a</kind><x:extra>1</x:extra></Open>')
        .value,
    ).toEqual({ kind: 'a', $any: ['<x:extra xmlns:x="urn:x">1</x:extra>'] });
    expect(strict('Blob', '<Blob xmlns="urn:orders">a <b>c</b></Blob>').value).toBe('a <b xmlns="urn:orders">c</b>');
    expect(strict('Untyped', '<Untyped xmlns="urn:orders">x</Untyped>').value).toBe('x');
    expect(strict('Text', '<Text xmlns="urn:orders">Hello <b>you</b>!</Text>').value).toBe(
      'Hello <b xmlns="urn:orders">you</b>!',
    );
  });

  it('reads an anyType element by its xsi:type', () => {
    const blob = `<o:Blob xmlns:o="urn:orders" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xsi:type="xsd:int">7</o:Blob>`;
    expect(strict('Blob', blob).value).toBe(7);
    expect(
      strict('Blob', blob.replace('xsd:int', 'o:Item').replace('7', '<o:sku>A</o:sku><o:quantity>1</o:quantity>'))
        .value,
    ).toEqual({
      sku: 'A',
      quantity: 1,
      $type: 'Item',
    });
  });

  it('reads groups, attribute groups, unqualified elements and repeated sequences', () => {
    expect(
      strict('Grouped', '<Grouped xmlns="urn:orders" by="me"><left>1</left><right>2</right></Grouped>').value,
    ).toEqual({
      by: 'me',
      left: 1,
      right: 2,
    });
    expect(strict('Plain', '<p:Plain xmlns:p="urn:orders"><a>x</a></p:Plain>').value).toEqual({ a: 'x' });
    expect(strict('Plain', '<Plain xmlns="urn:orders"><a>x</a></Plain>').problems).toEqual([
      "Plain/a: isn't an element of its type",
      'Plain/a: is required, and missing',
    ]);
    expect(strict('Pairs', '<Pairs xmlns="urn:orders"><v>1</v><k>a</k></Pairs>').problems).toEqual([
      'Pairs/k: is required, and missing',
      'Pairs/v: is required, and missing',
      "Pairs/v: isn't expected here",
      "Pairs/k: isn't expected here",
    ]);
    expect(lenient('Pairs', '<Pairs xmlns="urn:orders"><k>a</k><v>1</v><k>b</k></Pairs>').problems).toEqual([
      'Pairs/v: is required, and missing',
    ]);
    expect(strict('Pairs', '<Pairs xmlns="urn:orders"><k>a</k><v>1</v><k>b</k><v>2</v></Pairs>').value).toEqual({
      k: ['a', 'b'],
      v: [1, 2],
    });
    expect(
      strict('Options', '<Options xmlns="urn:orders"><flag>a</flag><level>1</level><flag>b</flag></Options>').value,
    ).toEqual({
      flag: ['a', 'b'],
      level: [1],
    });
    expect(strict('Options', '<Options xmlns="urn:orders"/>').value).toEqual({});
  });

  it('reads qualified names, fixed values and empty types', () => {
    expect(strict('Code', '<Code xmlns="urn:orders" xmlns:e="urn:e">e:Fail</Code>').value).toBe('{urn:e}Fail');
    expect(strict('Fixed', '<Fixed xmlns="urn:orders">y</Fixed>').problems).toEqual([
      "Fixed: isn't its element's fixed value",
    ]);
    expect(strict('Fixed', '<Fixed xmlns="urn:orders"><a/></Fixed>').problems).toEqual([
      'Fixed: has elements, where its type holds a text',
    ]);
    expect(strict('Empty', '<Empty xmlns="urn:orders">x</Empty>').problems).toEqual([
      'Empty: has content, where its type has none',
    ]);
    expect(lenient('Empty', '<Empty xmlns="urn:orders">x</Empty>').ignored).toEqual(['Empty/*']);
    expect(strict('Order', ORDER.replace('<id>12</id>', '<id>12</id>text')).problems).toEqual([
      'Order: has text, where its type holds elements',
    ]);
    expect(lenient('Order', ORDER.replace('<id>12</id>', '<id>12</id>text')).ignored).toEqual(['Order/text()']);
    expect(strict('Order', ORDER.replace('12.50', '<x/>')).problems).toEqual([
      'Order/total: has elements, where its type holds a text',
    ]);
  });

  it('refuses an abstract element and an element of another name', () => {
    expect(strict('Holder', '<Holder xmlns="urn:orders"><Head>x</Head></Holder>').problems).toEqual([
      "Holder/Head: is an abstract element, which can't be given",
    ]);
    expect(strict('Order', '<Other xmlns="urn:orders"/>').problems).toEqual([
      'Other: is {urn:orders}Other, where {urn:orders}Order is expected',
    ]);
  });

  it('reports a missing choice and wildcard', () => {
    const noChoice = ORDER.replace('<card>4111</card>', '');
    expect(strict('Order', noChoice).problems).toEqual(['Order: needs one of card, invoice']);
  });
});

describe('XmlType writing', () => {
  it("writes a value as its schema says, in its order, whatever its keys'", () => {
    const shuffled = Object.fromEntries(Object.entries(ORDER_VALUE).reverse());
    const xml = written('Order', shuffled);
    expect(xml).toBe(
      '<ns1:Order xmlns:ns1="urn:orders" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="o-1" version="2">' +
        '<ns1:id>12</ns1:id><ns1:customer><ns1:name>Ann</ns1:name></ns1:customer>' +
        '<ns1:item><ns1:sku>A</ns1:sku><ns1:quantity>1</ns1:quantity></ns1:item>' +
        '<ns1:item><ns1:sku>B</ns1:sku><ns1:quantity>2</ns1:quantity></ns1:item>' +
        '<ns1:note xsi:nil="true"/><ns1:card>4111</ns1:card><ns1:total currency="EUR">12.50</ns1:total>' +
        '<ns1:tags>a b</ns1:tags><ns1:status>open</ns1:status></ns1:Order>',
    );
    expect(strict('Order', xml).value).toEqual(ORDER_VALUE);
  });

  it('takes the kinds of value it reads, and texts for numbers', () => {
    const value = { ...ORDER_VALUE, id: 12, version: '2', total: { currency: 'EUR', $value: 12.5 } };
    expect(strict('Order', written('Order', value)).value).toEqual({
      ...ORDER_VALUE,
      total: { currency: 'EUR', $value: '12.5' },
    });
  });

  it('names every problem by its path, as an expression reads it', () => {
    expect(
      problemsOf('Order', {
        version: 'two',
        id: 1.5,
        item: [{ sku: 'A', quantity: 'x' }, { sku: 'B' }],
        card: '1',
        invoice: true,
        total: { currency: 'EUR' },
        extra: 1,
        tags: 'a',
      }),
    ).toEqual([
      "Order.extra isn't a field of Order",
      'Order.version must be a whole number, or one in a text, not a text',
      'Order.id must be a whole number, or one in a text, not a number',
      'Order.customer is required',
      'Order.item[0].quantity must be a whole number, or one in a text, not a text',
      'Order.item[1].quantity is required',
      'Order gives card and invoice, of which its type takes one',
      "Order.total.$value is required: the element's text",
      'Order.tags must be a list, not a text',
    ]);
  });

  it("checks a list key, a list's nulls, and items beyond what its type takes", () => {
    expect(problemsOf('Order', { ...ORDER_VALUE, item: { sku: 'A', quantity: 1 } })).toEqual([
      'Order.item must be a list, not an object',
      'Order.item is required',
    ]);
    expect(problemsOf('Order', { ...ORDER_VALUE, item: [null] })).toEqual([
      "Order.item[0] can't be null: its element isn't nillable",
      'Order.item is required',
    ]);
    expect(problemsOf('Order', { ...ORDER_VALUE, customer: { name: 'A', email: ['x', 'y'] } })).toEqual([
      'Order.customer.email must be a text, not a list',
    ]);
  });

  it('writes null as xsi:nil for a nillable element, and leaves out an optional one', () => {
    expect(written('Count', null)).toBe(
      '<ns1:Count xmlns:ns1="urn:orders" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:nil="true"/>',
    );
    expect(written('Order', { ...ORDER_VALUE, note: undefined, status: null })).not.toContain('note');
    expect(problemsOf('Order', { ...ORDER_VALUE, customer: null })).toEqual(['Order.customer is required']);
    expect(problemsOf('Fixed', null)).toEqual(["Fixed is required, and can't be null: its element isn't nillable"]);
    expect(problemsOf('Fixed', undefined)).toEqual(['Fixed is required']);
  });

  it('writes a derived type with its xsi:type', () => {
    const xml = written('Shape', { $type: 'Circle', name: 'c', radius: 2 });
    expect(xml).toContain('xsi:type="ns1:Circle"');
    expect(strict('Shape', xml).value).toEqual({ name: 'c', radius: 2, $type: 'Circle' });
    expect(written('Shape', { $type: '{urn:orders}Circle', name: 'c', radius: 2 })).toBe(xml);
    expect(problemsOf('Shape', { name: 'c' })).toEqual([
      'Shape is of an abstract type, Shape: give "$type", the type it is',
    ]);
    expect(problemsOf('Shape', { $type: 'Square', name: 'c' })).toEqual([
      'Shape.$type must name a type derived from Shape',
    ]);
  });

  it("writes anyType and mixed content from XML, numbers and booleans, and refuses what isn't well-formed", () => {
    expect(written('Blob', 'a <x:b xmlns:x="urn:x">c</x:b>')).toBe(
      '<ns1:Blob xmlns:ns1="urn:orders" xmlns:x="urn:x">a <x:b>c</x:b></ns1:Blob>',
    );
    expect(written('Blob', 3)).toBe('<ns1:Blob xmlns:ns1="urn:orders">3</ns1:Blob>');
    expect(written('Blob', { $type: 'Item', sku: 'A', quantity: 1 })).toContain('xsi:type="ns1:Item"');
    expect(problemsOf('Blob', '<a>')[0]).toMatch(/^Blob must be well-formed XML: /);
    expect(problemsOf('Blob', [1])).toEqual(['Blob must be its XML, a text, not a list']);
    expect(written('Text', 'Hi <b>x</b>')).toBe('<ns1:Text xmlns:ns1="urn:orders">Hi <b>x</b></ns1:Text>');
  });

  it('writes wildcards from XML, groups, attribute groups and repeated sequences', () => {
    expect(written('Open', { kind: 'a', $any: ['<x:e xmlns:x="urn:x"/>'] })).toBe(
      '<ns1:Open xmlns:ns1="urn:orders" xmlns:x="urn:x"><ns1:kind>a</ns1:kind><x:e/></ns1:Open>',
    );
    expect(problemsOf('Open', { kind: 'a', $any: [1] })).toEqual(['Open.$any[0] must be XML, a text, not a number']);
    expect(written('Grouped', { by: 'me', left: 1, right: 2 })).toBe(
      '<ns1:Grouped xmlns:ns1="urn:orders" by="me"><ns1:left>1</ns1:left><ns1:right>2</ns1:right></ns1:Grouped>',
    );
    expect(written('Pairs', { k: ['a', 'b'], v: [1, 2] })).toBe(
      '<ns1:Pairs xmlns:ns1="urn:orders"><ns1:k>a</ns1:k><ns1:v>1</ns1:v><ns1:k>b</ns1:k><ns1:v>2</ns1:v></ns1:Pairs>',
    );
    expect(written('Plain', { a: 'x' })).toBe('<ns1:Plain xmlns:ns1="urn:orders"><a>x</a></ns1:Plain>');
    expect(written('Options', { flag: ['a'], level: [1] })).toBe(
      '<ns1:Options xmlns:ns1="urn:orders"><ns1:flag>a</ns1:flag><ns1:level>1</ns1:level></ns1:Options>',
    );
    expect(written('Options', {})).toBe('<ns1:Options xmlns:ns1="urn:orders"/>');
  });

  it('writes qualified names with their prefixes declared, and checks fixed values', () => {
    const xml = written('Code', '{urn:e}Fail');
    expect(xml).toBe('<ns1:Code xmlns:ns1="urn:orders" xmlns:ns2="urn:e">ns2:Fail</ns1:Code>');
    expect(strict('Code', xml).value).toBe('{urn:e}Fail');
    expect(problemsOf('Holder', { Head: 'x' })).toEqual([
      "Holder.Head is of an abstract element, which can't be given",
    ]);
    expect(problemsOf('Empty', [])).toEqual(['Empty must be an object, not a list']);
    expect(problemsOf('Order', { ...ORDER_VALUE, card: undefined })).toEqual(['Order needs one of card, invoice']);
  });

  it('shares the prefixes of a message', () => {
    const prefixes = new Prefixes({ o: 'urn:orders' });
    const element = defined(typeOf('Count').write(1, { prefixes, path: 'body' }).element);
    expect(writeXml(element)).toBe('<o:Count xmlns:o="urn:orders">1</o:Count>');
    expect(prefixes.of('urn:other')).toBe('ns2');
    expect(prefixes.of('')).toBe('');
    expect(prefixes.of(NS.xsi)).toBe('xsi');
  });
});

describe('childPath', () => {
  it('writes paths as expressions read them', () => {
    expect(childPath('body', 'item')).toBe('body.item');
    expect(childPath('body', 1)).toBe('body[1]');
    expect(childPath('body', '@id')).toBe('body["@id"]');
    expect(childPath('', 'a')).toBe('a');
  });
});
