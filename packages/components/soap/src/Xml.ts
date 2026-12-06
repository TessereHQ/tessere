// The one module that reads XML with saxes, so that the parser can be
// replaced without anything else changing.
import { SaxesParser } from 'saxes';
import type { SaxesTagNS } from 'saxes';
import { XmlError } from './Errors';
import { NS } from './Names';
import type { QName } from './Names';

/** An attribute, with its namespace, its local name and the prefix it was written with. */
export type XmlAttribute = {
  readonly ns: string;
  readonly local: string;
  readonly prefix: string;
  readonly value: string;
};

/**
 * An element, with its namespace, its local name and the prefix it was
 * written with, its attributes but for namespace declarations, the
 * namespaces it declares, by prefix (`''` for the default namespace), and
 * its children. An element that was read has the namespaces in scope at it
 * and its line too.
 */
export type XmlElement = {
  readonly type: 'element';
  readonly ns: string;
  readonly local: string;
  readonly prefix: string;
  readonly attributes: XmlAttribute[];
  readonly namespaces: Record<string, string>;
  readonly children: XmlNode[];
  readonly scope?: Readonly<Record<string, string>>;
  readonly line?: number;
};

/** A text, or a CDATA section. */
export type XmlText = {
  readonly type: 'text';
  readonly text: string;
  readonly cdata?: boolean;
};

/** A comment. */
export type XmlComment = {
  readonly type: 'comment';
  readonly text: string;
};

export type XmlNode = XmlElement | XmlText | XmlComment;

/** A document that was read: its root, the text it was decoded to, the bytes it came as, and their encoding. */
export type XmlDocument = {
  readonly root: XmlElement;
  readonly text: string;
  readonly bytes: Uint8Array | undefined;
  readonly encoding: string;
};

/** How much of a document is read. */
export type XmlLimits = {
  /** How deep elements may nest, 64 if not given. */
  readonly maxDepth?: number | undefined;
  /** The largest document, in bytes, unlimited if not given. */
  readonly maxSize?: number | undefined;
};

/** What a document is read with. */
export type ReadXmlOptions = XmlLimits & {
  /** The media type it came with, such as `text/xml; charset=utf-8`, whose `charset` names its encoding. */
  readonly contentType?: string | undefined;
};

export const DEFAULT_MAX_DEPTH = 64;

const ENCODINGS: Record<string, string> = {
  'utf-8': 'utf-8',
  utf8: 'utf-8',
  'us-ascii': 'utf-8',
  ascii: 'utf-8',
  'utf-16': 'utf-16',
  'utf-16le': 'utf-16le',
  'utf-16be': 'utf-16be',
  'iso-8859-1': 'iso-8859-1',
  'iso8859-1': 'iso-8859-1',
  latin1: 'iso-8859-1',
  'latin-1': 'iso-8859-1',
};

/** Makes an element, of a name, with what is given. */
export function xmlElement(
  name: QName,
  options: {
    readonly prefix?: string;
    readonly attributes?: XmlAttribute[];
    readonly namespaces?: Record<string, string>;
    readonly children?: XmlNode[];
  } = {},
): XmlElement {
  return {
    type: 'element',
    ns: name.ns,
    local: name.local,
    prefix: options.prefix ?? '',
    attributes: options.attributes ?? [],
    namespaces: options.namespaces ?? {},
    children: options.children ?? [],
  };
}

/** Makes a text. */
export function xmlText(text: string): XmlText {
  return { type: 'text', text };
}

/** Makes an attribute, of a name. */
export function xmlAttribute(name: QName, value: string, prefix = ''): XmlAttribute {
  return { ns: name.ns, local: name.local, prefix, value };
}

/**
 * Reads a document: decodes its bytes, by their byte order mark, the
 * `charset` of its media type, or its XML declaration, in UTF-8, UTF-16 or
 * ISO-8859-1, and reads them into a tree that keeps every namespace
 * declaration, prefix, text and comment.
 *
 * @throws XmlError if it isn't well-formed XML with its namespaces declared,
 *   holds a document type declaration or a processing instruction, nests
 *   deeper than `maxDepth`, is larger than `maxSize`, or isn't in an
 *   encoding it reads.
 */
export function readXml(input: Uint8Array | string, options: ReadXmlOptions = {}): XmlDocument {
  const size = typeof input === 'string' ? Buffer.byteLength(input) : input.byteLength;
  if (options.maxSize !== undefined && size > options.maxSize) {
    throw new XmlError(`The document is larger than ${String(options.maxSize)} bytes`, 'size');
  }
  const { text, encoding } = typeof input === 'string' ? { text: input, encoding: 'utf-8' } : decode(input, options);
  const nodes = parse(text, options.maxDepth ?? DEFAULT_MAX_DEPTH, false);
  const root = nodes.find((node): node is XmlElement => node.type === 'element');
  if (root === undefined) {
    throw new XmlError('The document has no element', 'syntax');
  }
  return { root, text, bytes: typeof input === 'string' ? undefined : input, encoding };
}

/**
 * Reads a fragment of XML, such as an element's content: texts and
 * elements, any number of each, whose namespaces it declares itself.
 *
 * @throws XmlError as `readXml` does.
 */
export function readXmlFragment(text: string, limits: XmlLimits = {}): XmlNode[] {
  if (limits.maxSize !== undefined && Buffer.byteLength(text) > limits.maxSize) {
    throw new XmlError(`The XML is larger than ${String(limits.maxSize)} bytes`, 'size');
  }
  return parse(text, limits.maxDepth ?? DEFAULT_MAX_DEPTH, true);
}

function decode(bytes: Uint8Array, options: ReadXmlOptions): { text: string; encoding: string } {
  const encoding = encodingOf(bytes, options.contentType);
  const name = ENCODINGS[encoding];
  if (name === undefined) {
    throw new XmlError(`The document's encoding, ${encoding}, isn't UTF-8, UTF-16 or ISO-8859-1`, 'encoding');
  }
  try {
    return { text: new TextDecoder(name, { fatal: true }).decode(bytes), encoding: name };
  } catch {
    throw new XmlError(`The document isn't in ${name}, its encoding`, 'encoding');
  }
}

// The encoding of a document: by its byte order mark, then the charset of its
// media type, then its XML declaration, else UTF-8.
function encodingOf(bytes: Uint8Array, contentType: string | undefined): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'utf-8';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return 'utf-16le';
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return 'utf-16be';
  }
  // UTF-16 without a byte order mark, starting with '<'.
  if (bytes[0] === 0x3c && bytes[1] === 0x00) {
    return 'utf-16le';
  }
  if (bytes[0] === 0x00 && bytes[1] === 0x3c) {
    return 'utf-16be';
  }
  const charset = contentType === undefined ? undefined : /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1];
  if (charset !== undefined) {
    return charset.toLowerCase();
  }
  const head = Buffer.from(bytes.subarray(0, 200)).toString('latin1');
  const declared = /^<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/.exec(head)?.[1];
  return declared === undefined ? 'utf-8' : declared.toLowerCase();
}

function parse(text: string, maxDepth: number, fragment: boolean): XmlNode[] {
  const parser = new SaxesParser({ xmlns: true, position: true, fragment });
  const top: XmlNode[] = [];
  const stack: XmlElement[] = [];
  const scopes: Readonly<Record<string, string>>[] = [{ xml: NS.xml }];
  const add = (node: XmlNode): void => {
    const parent = stack[stack.length - 1];
    (parent === undefined ? top : parent.children).push(node);
  };
  parser.on('error', (error) => {
    throw new XmlError(`The XML isn't well-formed: ${error.message}`, 'syntax');
  });
  parser.on('doctype', () => {
    throw new XmlError(`The XML holds a document type declaration, line ${String(parser.line)}`, 'doctype');
  });
  parser.on('processinginstruction', (instruction) => {
    throw new XmlError(
      `The XML holds a processing instruction, ${instruction.target}, line ${String(parser.line)}`,
      'instruction',
    );
  });
  parser.on('opentag', (tag: SaxesTagNS) => {
    if (stack.length >= maxDepth) {
      throw new XmlError(
        `The XML nests elements deeper than ${String(maxDepth)}, line ${String(parser.line)}`,
        'depth',
      );
    }
    const outer = scopes[scopes.length - 1] ?? {};
    const declared = Object.keys(tag.ns).length > 0;
    const scope = declared ? { ...outer, ...tag.ns } : outer;
    const element: XmlElement = {
      type: 'element',
      ns: tag.uri,
      local: tag.local,
      prefix: tag.prefix,
      attributes: Object.values(tag.attributes)
        .filter((attribute) => attribute.uri !== NS.xmlns)
        .map((attribute) => ({
          ns: attribute.uri,
          local: attribute.local,
          prefix: attribute.prefix,
          value: attribute.value,
        })),
      namespaces: { ...tag.ns },
      children: [],
      scope,
      line: parser.line,
    };
    add(element);
    stack.push(element);
    scopes.push(scope);
  });
  parser.on('closetag', () => {
    stack.pop();
    scopes.pop();
  });
  parser.on('text', (value) => {
    if (stack.length > 0 || fragment) {
      add({ type: 'text', text: value });
    }
  });
  parser.on('cdata', (value) => {
    add({ type: 'text', text: value, cdata: true });
  });
  parser.on('comment', (value) => {
    add({ type: 'comment', text: value });
  });
  parser.write(text).close();
  return top;
}

/** What `writeXml` writes. */
export type WriteXmlOptions = {
  /** Whether to start with an XML declaration of UTF-8. */
  readonly declaration?: boolean;
};

/**
 * Writes an element, with its descendants, as XML text: each name with the
 * prefix it has where that prefix is declared to its namespace, in the
 * element or an ancestor, or declared where it isn't, so that what is
 * written always has its namespaces right, and what was read is written as
 * it was, but for the form of its tags and its escapes.
 */
export function writeXml(element: XmlElement, options: WriteXmlOptions = {}): string {
  const out: string[] = [];
  if (options.declaration === true) {
    out.push('<?xml version="1.0" encoding="utf-8"?>');
  }
  writeElement(element, new Map([['xml', NS.xml]]), out);
  return out.join('');
}

/** Writes nodes, such as an element's content, as XML text, each element declaring the namespaces it uses. */
export function writeXmlNodes(nodes: readonly XmlNode[]): string {
  const out: string[] = [];
  for (const node of nodes) {
    writeNode(node, new Map([['xml', NS.xml]]), out);
  }
  return out.join('');
}

function writeNode(node: XmlNode, scope: Map<string, string>, out: string[]): void {
  switch (node.type) {
    case 'element':
      writeElement(node, scope, out);
      return;
    case 'text':
      out.push(
        node.cdata === true ? `<![CDATA[${node.text.split(']]>').join(']]]]><![CDATA[>')}]]>` : escapeText(node.text),
      );
      return;
    case 'comment':
      out.push(`<!--${node.text}-->`);
      return;
  }
}

function writeElement(element: XmlElement, outer: Map<string, string>, out: string[]): void {
  const scope = new Map(outer);
  const declarations = new Map<string, string>();
  const declare = (prefix: string, ns: string): void => {
    declarations.set(prefix, ns);
    scope.set(prefix, ns);
  };
  for (const [prefix, ns] of Object.entries(element.namespaces)) {
    if (prefix !== 'xml') {
      declare(prefix, ns);
    }
  }
  // A prefix of its own, unused by the element and every ancestor.
  const freshPrefix = (): string => {
    for (let n = 1; ; n += 1) {
      if (!scope.has(`ns${String(n)}`)) {
        return `ns${String(n)}`;
      }
    }
  };
  let prefix = element.ns === '' ? '' : element.prefix;
  if ((scope.get(prefix) ?? '') !== element.ns) {
    if (prefix !== '' && (declarations.has(prefix) || prefix === 'xml')) {
      prefix = freshPrefix();
    }
    declare(prefix, element.ns);
  }
  const attributes: string[] = [];
  for (const attribute of element.attributes) {
    let name = attribute.local;
    if (attribute.ns === NS.xml) {
      name = `xml:${attribute.local}`;
    } else if (attribute.ns !== '') {
      let attributePrefix = attribute.prefix;
      if (attributePrefix === '' || scope.get(attributePrefix) !== attribute.ns) {
        attributePrefix = [...scope].find(([p, ns]) => p !== '' && ns === attribute.ns)?.[0] ?? '';
        if (attributePrefix === '') {
          attributePrefix =
            attribute.prefix !== '' && !declarations.has(attribute.prefix) && attribute.prefix !== 'xml'
              ? attribute.prefix
              : freshPrefix();
          declare(attributePrefix, attribute.ns);
        }
      }
      name = `${attributePrefix}:${attribute.local}`;
    }
    attributes.push(` ${name}="${escapeAttribute(attribute.value)}"`);
  }
  const name = prefix === '' ? element.local : `${prefix}:${element.local}`;
  out.push(`<${name}`);
  for (const [declared, ns] of declarations) {
    out.push(declared === '' ? ` xmlns="${escapeAttribute(ns)}"` : ` xmlns:${declared}="${escapeAttribute(ns)}"`);
  }
  out.push(...attributes);
  if (element.children.length === 0) {
    out.push('/>');
    return;
  }
  out.push('>');
  for (const child of element.children) {
    writeNode(child, scope, out);
  }
  out.push(`</${name}>`);
}

function escapeText(text: string): string {
  return text.replace(/[&<>\r]/g, (char) => TEXT_ESCAPES[char] ?? char);
}

function escapeAttribute(text: string): string {
  return text.replace(/[&<"\t\n\r]/g, (char) => ATTRIBUTE_ESCAPES[char] ?? char);
}

const TEXT_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\r': '&#13;' };
const ATTRIBUTE_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '"': '&quot;',
  '\t': '&#9;',
  '\n': '&#10;',
  '\r': '&#13;',
};

const XML_CHARACTERS = /^[\t\n\r -퟿-�\u{10000}-\u{10FFFF}]*$/u;

/** Whether XML can hold a text: whether it has only the characters XML 1.0 allows. */
export function isXmlText(text: string): boolean {
  return XML_CHARACTERS.test(text);
}

/** The element children of an element, without its texts and comments. */
export function childElements(element: XmlElement): XmlElement[] {
  return element.children.filter((child): child is XmlElement => child.type === 'element');
}

/** The first child element of an element of a name, if it has one. */
export function childElement(element: XmlElement, name: QName): XmlElement | undefined {
  return element.children.find(
    (child): child is XmlElement => child.type === 'element' && child.ns === name.ns && child.local === name.local,
  );
}

/** The text an element holds, its texts and CDATA sections joined, without its descendants'. */
export function textOf(element: XmlElement): string {
  let text = '';
  for (const child of element.children) {
    if (child.type === 'text') {
      text += child.text;
    }
  }
  return text;
}

/** Whether an element holds text other than whitespace, outside its child elements. */
export function hasText(element: XmlElement): boolean {
  return element.children.some((child) => child.type === 'text' && /\S/.test(child.text));
}

/** The value of an attribute of an element, by its local name and its namespace, none if not given. */
export function attributeOf(element: XmlElement, local: string, ns = ''): string | undefined {
  return element.attributes.find((attribute) => attribute.local === local && attribute.ns === ns)?.value;
}

/** Whether an element has a name. */
export function isNamed(element: XmlElement, name: QName): boolean {
  return element.ns === name.ns && element.local === name.local;
}

/**
 * The name a qualified name in an element's text or attribute gives, such as
 * `tns:Order`, by the namespaces in scope at the element, or undefined if its
 * prefix isn't declared there, or it isn't a qualified name. A name without
 * a prefix is in the default namespace, as XML Schema reads it.
 */
export function resolveQName(element: XmlElement, text: string): QName | undefined {
  const trimmed = text.trim();
  const match = /^(?:([^\s:]+):)?([^\s:]+)$/.exec(trimmed);
  if (match === null) {
    return undefined;
  }
  const prefix = match[1] ?? '';
  const local = match[2] ?? '';
  const ns = element.scope?.[prefix] ?? element.namespaces[prefix];
  if (ns === undefined) {
    return prefix === '' ? { ns: '', local } : undefined;
  }
  return { ns, local };
}

/**
 * Declares, on an element, every namespace that it and its descendants name
 * with a prefix, where none of them binds the prefix otherwise, so that they
 * are declared once, at the element, rather than at each, and takes out the
 * declarations below it that it makes again.
 */
export function hoistNamespaces(element: XmlElement): XmlElement {
  const found = new Map<string, string>();
  const conflicts = new Set<string>();
  const note = (prefix: string, ns: string): void => {
    if (prefix === '' || prefix === 'xml' || ns === '') {
      return;
    }
    const known = found.get(prefix);
    if (known !== undefined && known !== ns) {
      conflicts.add(prefix);
    }
    found.set(prefix, ns);
  };
  const visit = (node: XmlElement): void => {
    note(node.prefix, node.ns);
    for (const attribute of node.attributes) {
      note(attribute.prefix, attribute.ns);
    }
    for (const [prefix, ns] of Object.entries(node.namespaces)) {
      note(prefix, ns);
    }
    for (const child of node.children) {
      if (child.type === 'element') {
        visit(child);
      }
    }
  };
  visit(element);
  const namespaces: Record<string, string> = {};
  for (const [prefix, ns] of found) {
    if (!conflicts.has(prefix)) {
      namespaces[prefix] = ns;
    }
  }
  for (const [prefix, ns] of Object.entries(element.namespaces)) {
    if (!(prefix in namespaces)) {
      namespaces[prefix] = ns;
    }
  }
  const strip = (node: XmlElement, scope: ReadonlyMap<string, string>): XmlElement => {
    const own: Record<string, string> = {};
    const inner = new Map(scope);
    for (const [prefix, ns] of Object.entries(node.namespaces)) {
      if (scope.get(prefix) !== ns) {
        own[prefix] = ns;
        inner.set(prefix, ns);
      }
    }
    return {
      ...node,
      namespaces: own,
      children: node.children.map((child) => (child.type === 'element' ? strip(child, inner) : child)),
    };
  };
  const scope = new Map(Object.entries(namespaces));
  return {
    ...element,
    namespaces,
    children: element.children.map((child) => (child.type === 'element' ? strip(child, scope) : child)),
  };
}
