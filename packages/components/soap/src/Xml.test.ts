import { XmlError } from './Errors';
import { NS } from './Names';
import {
  attributeOf,
  childElement,
  childElements,
  hasText,
  hoistNamespaces,
  isNamed,
  isXmlText,
  readXml,
  readXmlFragment,
  resolveQName,
  textOf,
  writeXml,
  writeXmlNodes,
  xmlAttribute,
  xmlElement,
  xmlText,
} from './Xml';

// An envelope as .NET's WCF writes one, with its prefixes.
// Why reading failed, as its XmlError says.
function reasonOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof XmlError ? error.reason : 'another error';
  }
  return undefined;
}

const WCF = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"><GetOrder xmlns="http://example.com/orders"><orderId>12</orderId></GetOrder></s:Body></s:Envelope>`;

// An envelope as Java's JAX-WS writes one.
const JAXWS = `<?xml version="1.0" ?><S:Envelope xmlns:S="http://schemas.xmlsoap.org/soap/envelope/"><S:Body><ns2:GetOrder xmlns:ns2="http://example.com/orders"><orderId>12</orderId></ns2:GetOrder></S:Body></S:Envelope>`;

describe('readXml', () => {
  it('reads names by namespace, whatever their prefixes', () => {
    for (const text of [WCF, JAXWS]) {
      const { root } = readXml(text);
      expect(root).toMatchObject({ ns: NS.soap11, local: 'Envelope' });
      const body = childElements(root)[0];
      const order = body === undefined ? undefined : childElements(body)[0];
      expect(order).toMatchObject({ ns: 'http://example.com/orders', local: 'GetOrder' });
      expect(order === undefined ? undefined : textOf(childElements(order)[0] ?? order)).toBe('12');
    }
  });

  it('keeps every prefix, declaration, text, comment and line', () => {
    const { root } = readXml(
      '<a:x xmlns:a="urn:a" xmlns="urn:d"><!-- note -->\n  <y a:k="v">t &amp; &#65;<![CDATA[<c>]]></y></a:x>',
    );
    expect(root.prefix).toBe('a');
    expect(root.namespaces).toEqual({ a: 'urn:a', '': 'urn:d' });
    expect(root.children[0]).toEqual({ type: 'comment', text: ' note ' });
    const y = childElement(root, { ns: 'urn:d', local: 'y' });
    expect(y?.line).toBe(2);
    expect(y?.attributes).toEqual([{ ns: 'urn:a', local: 'k', prefix: 'a', value: 'v' }]);
    expect(y === undefined ? '' : textOf(y)).toBe('t & A<c>');
    expect(y?.scope).toMatchObject({ a: 'urn:a', '': 'urn:d' });
  });

  it('keeps the bytes it read, and their encoding', () => {
    const bytes = Buffer.from('<a>é</a>', 'utf8');
    const document = readXml(bytes);
    expect(document.bytes).toBe(bytes);
    expect(document.encoding).toBe('utf-8');
    expect(textOf(document.root)).toBe('é');
  });

  it('decodes UTF-16 by its byte order mark, or without one', () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<a>é</a>', 'utf16le')]);
    expect(textOf(readXml(le).root)).toBe('é');
    const be = Buffer.from('<a>é</a>', 'utf16le').swap16();
    expect(readXml(Buffer.concat([Buffer.from([0xfe, 0xff]), be])).encoding).toBe('utf-16be');
    expect(readXml(be).encoding).toBe('utf-16be');
    expect(readXml(Buffer.from('<a>é</a>', 'utf16le')).encoding).toBe('utf-16le');
    expect(readXml(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<a/>')])).encoding).toBe('utf-8');
  });

  it('decodes ISO-8859-1 by the charset of its media type, or its declaration', () => {
    const bytes = Buffer.from('<a>é</a>', 'latin1');
    expect(textOf(readXml(bytes, { contentType: 'text/xml; charset="ISO-8859-1"' }).root)).toBe('é');
    const declared = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>é</a>', 'latin1');
    expect(textOf(readXml(declared).root)).toBe('é');
  });

  it("refuses an encoding it doesn't read, and bytes that aren't in theirs", () => {
    expect(reasonOf(() => readXml(Buffer.from('<?xml version="1.0" encoding="Shift_JIS"?><a/>')))).toBe('encoding');
    expect(reasonOf(() => readXml(Buffer.from([0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e])))).toBe('encoding');
  });

  it('refuses a document type declaration, so that no entity of its own is expanded', () => {
    const attack = '<!DOCTYPE a [<!ENTITY x "xxxxxxxx"><!ENTITY y "&x;&x;&x;">]><a>&y;</a>';
    expect(() => readXml(attack)).toThrow(XmlError);
    expect(reasonOf(() => readXml(attack))).toBe('doctype');
    expect(reasonOf(() => readXml('<!DOCTYPE a SYSTEM "file:///etc/passwd"><a/>'))).toBe('doctype');
  });

  it('refuses processing instructions', () => {
    expect(reasonOf(() => readXml('<a><?php echo 1 ?></a>'))).toBe('instruction');
  });

  it("refuses XML that isn't well-formed, or whose prefixes aren't declared", () => {
    expect(reasonOf(() => readXml('<a><b></a>'))).toBe('syntax');
    expect(reasonOf(() => readXml('<x:a/>'))).toBe('syntax');
    expect(reasonOf(() => readXml('<a>&undefined;</a>'))).toBe('syntax');
    expect(reasonOf(() => readXml('<!-- only -->'))).toBe('syntax');
  });

  it('stops at its depth and size', () => {
    const deep = `${'<a>'.repeat(5)}${'</a>'.repeat(5)}`;
    expect(readXml(deep, { maxDepth: 5 }).root.local).toBe('a');
    expect(reasonOf(() => readXml(deep, { maxDepth: 4 }))).toBe('depth');
    expect(reasonOf(() => readXml('<a>12345</a>', { maxSize: 5 }))).toBe('size');
    expect(reasonOf(() => readXml(Buffer.from('<a>12345</a>'), { maxSize: 5 }))).toBe('size');
  });
});

describe('readXmlFragment', () => {
  it('reads texts and elements that declare their namespaces', () => {
    const nodes = readXmlFragment('one <b:x xmlns:b="urn:b">two</b:x> three');
    expect(nodes.map((node) => node.type)).toEqual(['text', 'element', 'text']);
    expect(nodes[1]).toMatchObject({ ns: 'urn:b', local: 'x' });
  });

  it('refuses what readXml refuses', () => {
    expect(() => readXmlFragment('<a>')).toThrow(XmlError);
    expect(() => readXmlFragment('<x:a/>')).toThrow(XmlError);
    expect(reasonOf(() => readXmlFragment('12345', { maxSize: 2 }))).toBe('size');
  });
});

describe('writeXml', () => {
  it("writes what it read as it was, but for its tags' form", () => {
    const text = '<a:x xmlns:a="urn:a" xmlns="urn:d"><!-- c --><y a:k="v">t &amp; &lt;</y><z/></a:x>';
    expect(writeXml(readXml(text).root)).toBe(text);
    expect(writeXml(readXml(JAXWS).root)).toBe(JAXWS.replace('<?xml version="1.0" ?>', ''));
  });

  it('escapes texts and attributes', () => {
    const element = xmlElement({ ns: '', local: 'a' }, { children: [xmlText('<&>\r')] });
    element.attributes.push(xmlAttribute({ ns: '', local: 'k' }, '"<&\t\n\r'));
    expect(writeXml(element)).toBe('<a k="&quot;&lt;&amp;&#9;&#10;&#13;">&lt;&amp;&gt;&#13;</a>');
    const cdata = xmlElement({ ns: '', local: 'a' }, { children: [{ type: 'text', text: 'x]]>y', cdata: true }] });
    expect(writeXml(cdata)).toBe('<a><![CDATA[x]]]]><![CDATA[>y]]></a>');
  });

  it("declares the namespaces names need, where they aren't", () => {
    const child = xmlElement({ ns: 'urn:a', local: 'c' }, { prefix: 'p' });
    child.attributes.push(xmlAttribute({ ns: 'urn:b', local: 'k' }, '1'));
    child.attributes.push(xmlAttribute({ ns: NS.xml, local: 'lang' }, 'en'));
    const root = xmlElement(
      { ns: 'urn:a', local: 'r' },
      { prefix: 'p', children: [child, xmlElement({ ns: '', local: 'u' })] },
    );
    expect(writeXml(root, { declaration: true })).toBe(
      '<?xml version="1.0" encoding="utf-8"?><p:r xmlns:p="urn:a"><p:c xmlns:ns1="urn:b" ns1:k="1" xml:lang="en"/><u/></p:r>',
    );
    const defaulted = xmlElement({ ns: 'urn:a', local: 'r' }, { children: [xmlElement({ ns: '', local: 'u' })] });
    expect(writeXml(defaulted)).toBe('<r xmlns="urn:a"><u xmlns=""/></r>');
  });

  it('declares a prefix again where an element names another namespace with it', () => {
    const inner = xmlElement({ ns: 'urn:b', local: 'c' }, { prefix: 'p' });
    const root = xmlElement({ ns: 'urn:a', local: 'r' }, { prefix: 'p', children: [inner] });
    expect(writeXml(root)).toBe('<p:r xmlns:p="urn:a"><p:c xmlns:p="urn:b"/></p:r>');
    const clash = xmlElement({ ns: 'urn:a', local: 'r' }, { prefix: 'p', namespaces: { p: 'urn:z' } });
    expect(writeXml(clash)).toBe('<ns1:r xmlns:p="urn:z" xmlns:ns1="urn:a"/>');
  });

  it("uses a prefix in scope for an attribute's namespace", () => {
    const child = xmlElement({ ns: '', local: 'c' });
    child.attributes.push(xmlAttribute({ ns: 'urn:a', local: 'k' }, '1'));
    const root = xmlElement({ ns: 'urn:a', local: 'r' }, { prefix: 'a', children: [child] });
    expect(writeXml(root)).toBe('<a:r xmlns:a="urn:a"><c a:k="1"/></a:r>');
  });
});

describe('the helpers', () => {
  const { root } = readXml('<r xmlns:t="urn:t" xmlns="urn:d" k="1"> <t:a>x</t:a><b/></r>');

  it('find children, attributes and texts', () => {
    expect(childElements(root).map((child) => child.local)).toEqual(['a', 'b']);
    expect(childElement(root, { ns: 'urn:t', local: 'a' })?.local).toBe('a');
    expect(childElement(root, { ns: 'urn:x', local: 'a' })).toBeUndefined();
    expect(attributeOf(root, 'k')).toBe('1');
    expect(attributeOf(root, 'missing')).toBeUndefined();
    expect(hasText(root)).toBe(false);
    expect(isNamed(root, { ns: 'urn:d', local: 'r' })).toBe(true);
  });

  it('resolve qualified names by the namespaces in scope', () => {
    expect(resolveQName(root, 't:Order')).toEqual({ ns: 'urn:t', local: 'Order' });
    expect(resolveQName(root, 'Order')).toEqual({ ns: 'urn:d', local: 'Order' });
    expect(resolveQName(root, 'x:Order')).toBeUndefined();
    expect(resolveQName(root, 'not a name')).toBeUndefined();
    expect(resolveQName(xmlElement({ ns: '', local: 'a' }), 'Order')).toEqual({ ns: '', local: 'Order' });
  });

  it('write nodes with the namespaces they need', () => {
    const a = childElement(root, { ns: 'urn:t', local: 'a' });
    expect(writeXmlNodes(a === undefined ? [] : [a])).toBe('<t:a xmlns:t="urn:t">x</t:a>');
  });

  it('hoist namespace declarations to the top', () => {
    const inner = xmlElement({ ns: 'urn:b', local: 'c' }, { prefix: 'b' });
    const hoisted = hoistNamespaces(xmlElement({ ns: 'urn:a', local: 'r' }, { prefix: 'a', children: [inner] }));
    expect(hoisted.namespaces).toEqual({ a: 'urn:a', b: 'urn:b' });
    expect(writeXml(hoisted)).toBe('<a:r xmlns:a="urn:a" xmlns:b="urn:b"><b:c/></a:r>');
    const conflict = hoistNamespaces(
      xmlElement(
        { ns: 'urn:a', local: 'r' },
        { prefix: 'p', children: [xmlElement({ ns: 'urn:b', local: 'c' }, { prefix: 'p' })] },
      ),
    );
    expect(conflict.namespaces).toEqual({});
  });

  it('tell texts XML can hold', () => {
    expect(isXmlText('a\tb\nc')).toBe(true);
    expect(isXmlText('a\u0000b')).toBe(false);
    expect(isXmlText('￾')).toBe(false);
  });
});
