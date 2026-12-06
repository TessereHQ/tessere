import { SoapError } from './Errors';
import { NS } from './Names';
import { ANY_TYPE, compileAll, isDerivedFrom, SchemaSet } from './Schema';
import type { ComplexType, TypeDef } from './Schema';
import { builtinType } from './Types';
import { readXml } from './Xml';

const XS = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';

function schemas(...texts: string[]): SchemaSet {
  return new SchemaSet(texts.map((text, index) => ({ schema: readXml(text).root, where: `wsdl[${String(index)}]` })));
}

function complex(type: TypeDef): ComplexType {
  if (type.kind !== 'complex') {
    throw new Error('not a complex type');
  }
  return type;
}

describe('SchemaSet', () => {
  it('compiles elements and types, by namespace, across schemas', () => {
    const set = schemas(
      `<xs:schema ${XS} xmlns:c="urn:common" targetNamespace="urn:orders" elementFormDefault="qualified">
         <xs:import namespace="urn:common"/>
         <xs:element name="Order"><xs:complexType><xs:sequence>
           <xs:element name="money" type="c:Money"/>
           <xs:element ref="c:Note" minOccurs="0"/>
         </xs:sequence></xs:complexType></xs:element>
       </xs:schema>`,
      `<xs:schema ${XS} targetNamespace="urn:common">
         <xs:simpleType name="Money"><xs:restriction base="xs:decimal"><xs:fractionDigits value="2"/></xs:restriction></xs:simpleType>
         <xs:element name="Note" type="xs:string"/>
       </xs:schema>`,
    );
    const order = set.element({ ns: 'urn:orders', local: 'Order' });
    expect(order.name).toEqual({ ns: 'urn:orders', local: 'Order' });
    const type = complex(order.type);
    expect(type.content.kind).toBe('elements');
    compileAll(type);
    expect(set.type({ ns: 'urn:common', local: 'Money' })).toMatchObject({ kind: 'simple', builtin: 'decimal' });
    expect(set.element({ ns: 'urn:orders', local: 'Order' })).toBe(order);
    expect(set.hasNamespace('urn:common')).toBe(true);
    expect(set.hasNamespace('urn:other')).toBe(false);
  });

  it("knows XML Schema's types, SOAP encoding's, and anyType", () => {
    const set = schemas(`<xs:schema ${XS} targetNamespace="urn:t"/>`);
    expect(set.type({ ns: NS.xsd, local: 'int' })).toBe(builtinType('int'));
    expect(set.type({ ns: NS.soapEncoding11, local: 'string' })).toBe(builtinType('string'));
    expect(set.type({ ns: NS.soapEncoding11, local: 'Array' })).toBe(ANY_TYPE);
    expect(set.type({ ns: NS.xsd, local: 'anyType' })).toBe(ANY_TYPE);
    expect(set.findType({ ns: NS.xsd, local: 'nothing' })).toBeUndefined();
  });

  it("names what isn't declared, and the namespaces none of the files declares", () => {
    const set = schemas(`<xs:schema ${XS} targetNamespace="urn:t"/>`);
    expect(() => set.element({ ns: 'urn:t', local: 'Missing' })).toThrow(
      "the WSDL: the element {urn:t}Missing isn't declared by the schemas of its namespace",
    );
    expect(() => set.type({ ns: 'urn:x', local: 'T' }, 'here')).toThrow(
      'here: the type {urn:x}T is of a namespace that none of the files given declares',
    );
    try {
      set.type({ ns: 'urn:x', local: 'T' });
    } catch (error) {
      expect(error).toBeInstanceOf(SoapError);
      expect((error as SoapError).code).toBe('SOAP_INVALID_WSDL');
    }
  });

  it('compiles extensions and restrictions, and finds the types derived from one', () => {
    const set = schemas(
      `<xs:schema ${XS} xmlns:t="urn:t" targetNamespace="urn:t">
         <xs:complexType name="Base"><xs:sequence><xs:element name="a" type="xs:string"/></xs:sequence>
           <xs:attribute name="x" type="xs:string"/><xs:attribute name="y" type="xs:string"/></xs:complexType>
         <xs:complexType name="Derived"><xs:complexContent><xs:extension base="t:Base">
           <xs:sequence><xs:element name="b" type="xs:int"/></xs:sequence>
           <xs:attribute name="z" type="xs:int"/>
         </xs:extension></xs:complexContent></xs:complexType>
         <xs:complexType name="Narrow"><xs:complexContent><xs:restriction base="t:Base">
           <xs:sequence><xs:element name="a" type="xs:string"/></xs:sequence>
           <xs:attribute name="y" use="prohibited"/>
         </xs:restriction></xs:complexContent></xs:complexType>
         <xs:complexType name="Priced"><xs:simpleContent><xs:extension base="xs:decimal">
           <xs:attribute name="currency" type="xs:string"/></xs:extension></xs:simpleContent></xs:complexType>
         <xs:complexType name="Euro"><xs:simpleContent><xs:restriction base="t:Priced">
           <xs:maxInclusive value="100"/></xs:restriction></xs:simpleContent></xs:complexType>
       </xs:schema>`,
    );
    const base = complex(set.type({ ns: 'urn:t', local: 'Base' }));
    const derived = complex(set.type({ ns: 'urn:t', local: 'Derived' }));
    expect(derived.attributes.map((attribute) => attribute.name.local)).toEqual(['x', 'y', 'z']);
    expect(derived.content).toMatchObject({ kind: 'elements', particle: { kind: 'sequence' } });
    const narrow = complex(set.type({ ns: 'urn:t', local: 'Narrow' }));
    expect(narrow.attributes.map((attribute) => attribute.name.local)).toEqual(['x']);
    const euro = complex(set.type({ ns: 'urn:t', local: 'Euro' }));
    expect(euro.content).toMatchObject({
      kind: 'simple',
      type: { builtin: 'decimal', facets: { maxInclusive: '100' } },
    });
    expect(euro.attributes.map((attribute) => attribute.name.local)).toEqual(['currency']);
    expect(isDerivedFrom(derived, base)).toBe(true);
    expect(isDerivedFrom(base, derived)).toBe(false);
    expect(set.derivedTypes(base).map((type) => type.name?.local)).toEqual(['Base', 'Derived', 'Narrow']);
  });

  it('compiles a type that holds itself', () => {
    const set = schemas(
      `<xs:schema ${XS} xmlns:t="urn:t" targetNamespace="urn:t">
         <xs:complexType name="Node"><xs:sequence>
           <xs:element name="child" type="t:Node" minOccurs="0" maxOccurs="unbounded"/>
         </xs:sequence></xs:complexType>
       </xs:schema>`,
    );
    const node = complex(set.type({ ns: 'urn:t', local: 'Node' }));
    compileAll(node);
    expect(node.content).toMatchObject({ kind: 'elements', particle: { particles: [{ decl: { type: node } }] } });
  });

  it('expands groups and attribute groups, and reads wildcards', () => {
    const set = schemas(
      `<xs:schema ${XS} xmlns:t="urn:t" targetNamespace="urn:t">
         <xs:group name="Pair"><xs:sequence><xs:element name="l" type="xs:int"/></xs:sequence></xs:group>
         <xs:attributeGroup name="Audit"><xs:attribute name="by" type="xs:string"/><xs:anyAttribute/></xs:attributeGroup>
         <xs:attribute name="global" type="xs:int"/>
         <xs:complexType name="T"><xs:sequence>
           <xs:group ref="t:Pair" maxOccurs="2"/>
           <xs:any namespace="##targetNamespace ##local urn:x"/>
           <xs:any namespace="##other"/>
           <xs:element name="never" type="xs:int" maxOccurs="0"/>
         </xs:sequence>
         <xs:attributeGroup ref="t:Audit"/>
         <xs:attribute ref="t:global" use="required"/>
         <xs:attribute ref="xml:lang"/></xs:complexType>
       </xs:schema>`,
    );
    const type = complex(set.type({ ns: 'urn:t', local: 'T' }));
    expect(type.content).toMatchObject({
      kind: 'elements',
      particle: {
        particles: [
          { kind: 'sequence', max: 2 },
          { kind: 'any', wildcard: { kind: 'list', namespaces: ['urn:t', '', 'urn:x'] } },
          { kind: 'any', wildcard: { kind: 'other', ns: 'urn:t' } },
        ],
      },
    });
    expect(type.anyAttribute).toBe(true);
    expect(type.attributes.map((attribute) => [attribute.name.ns, attribute.name.local, attribute.required])).toEqual([
      ['', 'by', false],
      ['urn:t', 'global', true],
      [NS.xml, 'lang', false],
    ]);
  });

  it('compiles simple types: restrictions, lists and unions, inline or named', () => {
    const set = schemas(
      `<xs:schema ${XS} xmlns:t="urn:t" targetNamespace="urn:t">
         <xs:simpleType name="Codes"><xs:list><xs:simpleType><xs:restriction base="xs:string">
           <xs:pattern value="[A-Z]+"/><xs:length value="3"/></xs:restriction></xs:simpleType></xs:list></xs:simpleType>
         <xs:simpleType name="IntOrBool"><xs:union memberTypes="xs:int xs:boolean"><xs:simpleType>
           <xs:restriction base="xs:string"><xs:enumeration value="none"/></xs:restriction></xs:simpleType></xs:union></xs:simpleType>
         <xs:simpleType name="Names"><xs:list itemType="xs:NCName"/></xs:simpleType>
         <xs:simpleType name="Kind"><xs:restriction base="xs:QName"><xs:enumeration value="t:A"/></xs:restriction></xs:simpleType>
         <xs:simpleType name="Spaced"><xs:restriction><xs:simpleType><xs:restriction base="xs:string"/></xs:simpleType>
           <xs:whiteSpace value="collapse"/><xs:minExclusive value=" 1 "/></xs:restriction></xs:simpleType>
       </xs:schema>`,
    );
    expect(set.type({ ns: 'urn:t', local: 'Codes' })).toMatchObject({
      variety: 'list',
      item: { facets: { length: 3 } },
    });
    expect(set.type({ ns: 'urn:t', local: 'IntOrBool' })).toMatchObject({ variety: 'union' });
    expect(set.type({ ns: 'urn:t', local: 'Names' })).toMatchObject({ variety: 'list', item: { builtin: 'NCName' } });
    expect(set.type({ ns: 'urn:t', local: 'Kind' })).toMatchObject({ facets: { enumeration: ['{urn:t}A'] } });
    expect(set.type({ ns: 'urn:t', local: 'Spaced' })).toMatchObject({
      facets: { whiteSpace: 'collapse', minExclusive: '1' },
    });
  });

  it("warns of patterns it can't translate, and leaves them unchecked", () => {
    const set = schemas(
      `<xs:schema ${XS} targetNamespace="urn:t">
         <xs:simpleType name="Vowelless"><xs:restriction base="xs:string"><xs:pattern value="[a-z-[aeiou]]+"/></xs:restriction></xs:simpleType>
       </xs:schema>`,
    );
    expect(set.type({ ns: 'urn:t', local: 'Vowelless' })).toMatchObject({ facets: { patterns: [] } });
    expect(set.warnings).toEqual([
      "wsdl[0], line 2: a pattern of the type Vowelless can't be translated to JavaScript's regular expressions, and is left unchecked",
    ]);
  });

  it('gives a schema without a namespace that of the schema that includes it', () => {
    const chameleon = readXml(`<xs:schema ${XS}><xs:complexType name="Point"><xs:sequence>
      <xs:element name="next" type="Point" minOccurs="0"/></xs:sequence></xs:complexType></xs:schema>`).root;
    const set = new SchemaSet([
      { schema: chameleon, where: 'wsdl[1]' },
      { schema: chameleon, where: 'wsdl[1]', targetNamespace: 'urn:geo' },
    ]);
    const point = complex(set.type({ ns: 'urn:geo', local: 'Point' }));
    compileAll(point);
    expect(point.content).toMatchObject({ particle: { particles: [{ decl: { type: point } }] } });
    expect(set.type({ ns: '', local: 'Point' })).toMatchObject({ kind: 'complex' });
  });

  it("refuses what isn't supported, naming the file and line", () => {
    expect(() => schemas(`<xs:schema ${XS}>\n<xs:redefine schemaLocation="a.xsd"/></xs:schema>`)).toThrow(
      "wsdl[0], line 2: xs:redefine isn't supported",
    );
    expect(() => schemas(`<xs:schema ${XS}><xs:element type="xs:int"/></xs:schema>`)).toThrow(
      'wsdl[0], line 1: a global xs:element has no name',
    );
    const set = schemas(
      `<xs:schema ${XS} xmlns:t="urn:t" targetNamespace="urn:t">
        <xs:element name="Head" type="xs:string" abstract="true"/>
        <xs:element name="Member" type="xs:string" substitutionGroup="t:Head"/>
        <xs:complexType name="Loop"><xs:complexContent><xs:extension base="t:Loop"/></xs:complexContent></xs:complexType>
        <xs:simpleType name="Spin"><xs:restriction base="t:Spin"/></xs:simpleType>
        <xs:simpleType name="Nothing"/>
        <xs:element name="Bad" type="u:T"/>
        <xs:complexType name="FromSimple"><xs:complexContent><xs:extension base="xs:int"/></xs:complexContent></xs:complexType>
        <xs:complexType name="SimpleFromComplex"><xs:simpleContent><xs:extension base="t:Loop"/></xs:simpleContent></xs:complexType>
        <xs:complexType name="NoDerivation"><xs:simpleContent/></xs:complexType>
        <xs:complexType name="NoBase"><xs:complexContent><xs:extension/></xs:complexContent></xs:complexType>
        <xs:complexType name="Complexly"><xs:sequence><xs:element name="a" type="t:NotSimple"/></xs:sequence></xs:complexType>
        <xs:complexType name="Fine"/>
        <xs:complexType name="ComplexAttribute"><xs:attribute name="b" type="t:Fine"/></xs:complexType>
        <xs:complexType name="GroupLess"><xs:group/></xs:complexType>
        <xs:complexType name="UnknownGroup"><xs:group ref="t:Missing"/></xs:complexType>
        <xs:complexType name="UnknownAttribute"><xs:attribute ref="t:missing"/></xs:complexType>
        <xs:complexType name="UnknownAttributeGroup"><xs:attributeGroup ref="t:Missing"/></xs:complexType>
        <xs:group name="Cycle"><xs:sequence><xs:group ref="t:Cycle"/></xs:sequence></xs:group>
        <xs:complexType name="Cyclic"><xs:group ref="t:Cycle"/></xs:complexType>
        <xs:attributeGroup name="ACycle"><xs:attributeGroup ref="t:ACycle"/></xs:attributeGroup>
        <xs:complexType name="ACyclic"><xs:attributeGroup ref="t:ACycle"/></xs:complexType>
      </xs:schema>`,
    );
    const type = (local: string): TypeDef => set.type({ ns: 'urn:t', local });
    expect(() => set.element({ ns: 'urn:t', local: 'Member' })).toThrow(
      "is in a substitution group, which isn't supported",
    );
    expect(() => type('Loop')).toThrow('the type Loop derives from itself');
    expect(() => type('Spin')).toThrow('the type Spin derives from itself');
    expect(() => type('Nothing')).toThrow('the simple type Nothing has no restriction, list or union');
    expect(() => set.element({ ns: 'urn:t', local: 'Bad' }).type).toThrow(
      "the name u:T has a prefix that isn't declared",
    );
    expect(() => type('FromSimple')).toThrow('xs:complexContent derives from a simple type');
    expect(() => type('NoDerivation')).toThrow('xs:simpleContent has no extension or restriction');
    expect(() => type('NoBase')).toThrow('xs:extension has no base');
    expect(() => type('SimpleFromComplex')).toThrow();
    expect(() => {
      compileAll(type('Complexly'));
    }).toThrow("the type {urn:t}NotSimple isn't declared");
    expect(() => type('ComplexAttribute')).toThrow('{urn:t}Fine is a complex type, where a simple one is needed');
    expect(() => type('GroupLess')).toThrow('a local xs:group has no ref');
    expect(() => type('UnknownGroup')).toThrow("the group {urn:t}Missing isn't declared");
    expect(() => type('UnknownAttribute')).toThrow("the attribute {urn:t}missing isn't declared");
    expect(() => type('UnknownAttributeGroup')).toThrow("the attribute group {urn:t}Missing isn't declared");
    expect(() => type('Cyclic')).toThrow('the group Cycle holds itself');
    expect(() => type('ACyclic')).toThrow('the attribute group ACycle holds itself');
  });

  it('refuses a simple type where a complex one is', () => {
    const set = schemas(
      `<xs:schema ${XS} xmlns:t="urn:t" targetNamespace="urn:t">
        <xs:complexType name="C"/>
        <xs:simpleType name="S"><xs:restriction base="t:C"/></xs:simpleType>
      </xs:schema>`,
    );
    expect(() => set.type({ ns: 'urn:t', local: 'S' })).toThrow(
      '{urn:t}C is a complex type, where a simple one is needed',
    );
  });
});
