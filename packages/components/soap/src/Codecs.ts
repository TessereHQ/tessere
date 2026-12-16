// How a message's bytes become a message, by their media type (the
// `MessageCodec`s), and how a message's body and header blocks become
// values, by the binding's style (the `BodyCodec`s), and back. MTOM's would
// be another message codec (#266), and rpc/encoded another body codec (#268).
import { XmlError } from './Errors';
import { NS } from './Names';
import type { QName } from './Names';
import type { ElementDecl, SchemaSet } from './Schema';
import { describe } from './Types';
import { childPath, Prefixes, XmlType } from './Values';
import type { WriteOptions, WriteResult } from './Values';
import type { MessageDescription, MessagePart, Operation, SoapVersion } from './Wsdl';
import { childElements, readXmlFragment, writeXmlNodes } from './Xml';
import type { XmlElement } from './Xml';

/** A media type, with its parameters, by lower-case name. */
export type MediaType = {
  readonly type: string;
  readonly parameters: Readonly<Record<string, string>>;
};

/** Reads a `Content-Type`, such as `application/soap+xml; charset=utf-8; action="urn:a"`. */
export function parseMediaType(text: string | undefined): MediaType | undefined {
  if (text === undefined) {
    return undefined;
  }
  const [type = '', ...rest] = splitParameters(text);
  const parameters: Record<string, string> = {};
  for (const parameter of rest) {
    const equals = parameter.indexOf('=');
    if (equals > 0) {
      const name = parameter.slice(0, equals).trim().toLowerCase();
      let value = parameter.slice(equals + 1).trim();
      if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
        value = value.slice(1, -1).replace(/\\(.)/g, '$1');
      }
      parameters[name] = value;
    }
  }
  return { type: type.trim().toLowerCase(), parameters };
}

// Splits a header's parameters at the semicolons outside quotes.
function splitParameters(text: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? '';
    if (char === '\\' && quoted) {
      current += char + (text[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
    }
    if (char === ';' && !quoted) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/**
 * How messages of a media type are carried over HTTP: their version, the
 * headers a message is sent with, and the action a request gives.
 */
export interface IMessageCodec {
  readonly version: SoapVersion;
  readonly mediaType: string;
  /** The HTTP headers to send a message with, of its action. */
  headersOf(action: string, request: boolean): Record<string, string>;
  /** The action a request gives: SOAP 1.1's `SOAPAction`, or SOAP 1.2's media type's `action`. */
  actionOf(mediaType: MediaType, soapAction: string | undefined): string;
}

function quote(text: string): string {
  return `"${text.replace(/["\\]/g, '\\$&')}"`;
}

/** SOAP 1.1's, `text/xml`, with the action in `SOAPAction`. */
export const SOAP11_CODEC: IMessageCodec = {
  version: '1.1',
  mediaType: 'text/xml',
  headersOf(action: string, request: boolean): Record<string, string> {
    const headers: Record<string, string> = { 'content-type': 'text/xml; charset=utf-8' };
    if (request) {
      headers.soapaction = quote(action);
    }
    return headers;
  },
  actionOf(_mediaType: MediaType, soapAction: string | undefined): string {
    const text = (soapAction ?? '').trim();
    return text.startsWith('"') && text.endsWith('"') && text.length >= 2 ? text.slice(1, -1) : text;
  },
};

/** SOAP 1.2's, `application/soap+xml`, with the action as its parameter. */
export const SOAP12_CODEC: IMessageCodec = {
  version: '1.2',
  mediaType: 'application/soap+xml',
  headersOf(action: string): Record<string, string> {
    return { 'content-type': `application/soap+xml; charset=utf-8${action === '' ? '' : `; action=${quote(action)}`}` };
  },
  actionOf(mediaType: MediaType): string {
    return mediaType.parameters.action ?? '';
  },
};

/** The codec of a version. */
export function codecOf(version: SoapVersion): IMessageCodec {
  return version === '1.1' ? SOAP11_CODEC : SOAP12_CODEC;
}

/**
 * The codec of a media type, or why there is none: `mtom` for a
 * `multipart/related` message of MTOM or SOAP with Attachments, which isn't
 * supported yet (#266), or `unknown`.
 */
export function codecFor(mediaType: MediaType | undefined): IMessageCodec | 'mtom' | 'unknown' {
  switch (mediaType?.type ?? '') {
    case 'text/xml':
      return SOAP11_CODEC;
    case 'application/soap+xml':
      return SOAP12_CODEC;
    case 'multipart/related':
      return 'mtom';
    default:
      return 'unknown';
  }
}

/** What reading a message's body or header blocks gave: its value, what was wrong, and what was left out. */
export type CodecRead = {
  readonly value: unknown;
  readonly problems: readonly string[];
  readonly ignored: readonly string[];
};

/** What writing a message's body or header blocks gave: its elements, or what was wrong. */
export type CodecWrite = {
  readonly elements: readonly XmlElement[];
  readonly problems: readonly string[];
};

/** Whether a message is the call or the answer, which names its wrapper in rpc. */
export type Direction = 'input' | 'output';

/**
 * How a binding's style puts a message in a body: document/literal, the
 * elements of its parts, or rpc/literal, a wrapper of the operation's name
 * holding an accessor of each part. rpc/encoded would be a third (#268).
 */
export interface IBodyCodec {
  /** Reads a body's elements into the message, as a value. */
  read(
    body: readonly XmlElement[],
    operation: Operation,
    direction: Direction,
    options: { readonly strict: boolean },
  ): CodecRead;
  /** Writes a message, a value, into a body's elements. */
  write(
    value: unknown,
    operation: Operation,
    direction: Direction,
    options: { readonly prefixes: Prefixes },
  ): CodecWrite;
}

function descriptionOf(operation: Operation, direction: Direction): MessageDescription {
  const description = direction === 'input' ? operation.input : operation.output;
  if (description === undefined) {
    throw new Error(`The operation ${operation.name} has no output`);
  }
  return description;
}

/**
 * document/literal: a message of one part is the value of its element; of
 * several, an object of their values by the parts' names; of none, `{}`.
 */
export class DocumentLiteralCodec implements IBodyCodec {
  constructor(private readonly schemas: SchemaSet) {}

  read(
    body: readonly XmlElement[],
    operation: Operation,
    direction: Direction,
    options: { readonly strict: boolean },
  ): CodecRead {
    const description = descriptionOf(operation, direction);
    const problems: string[] = [];
    const ignored: string[] = [];
    const values: Record<string, unknown> = {};
    let index = 0;
    for (const part of description.parts) {
      const decl = elementOf(part);
      const element = body[index];
      if (element?.ns !== decl.name.ns || element.local !== decl.name.local) {
        problems.push(`Body/${decl.name.local}: is required, and missing`);
        continue;
      }
      index += 1;
      const read = new XmlType(this.schemas, decl).read(element, { strict: options.strict });
      problems.push(...read.problems);
      ignored.push(...read.ignored);
      values[part.name] = read.value;
    }
    for (const extra of body.slice(index)) {
      if (options.strict) {
        problems.push(`Body/${extra.local}: isn't expected here`);
      } else {
        ignored.push(`Body/${extra.local}`);
      }
    }
    const [only] = description.parts;
    const value = description.parts.length === 1 && only !== undefined ? values[only.name] : values;
    return { value, problems, ignored };
  }

  write(
    value: unknown,
    operation: Operation,
    direction: Direction,
    options: { readonly prefixes: Prefixes },
  ): CodecWrite {
    const description = descriptionOf(operation, direction);
    const [only] = description.parts;
    if (description.parts.length === 0) {
      const empty = value === undefined || value === null || (isRecord(value) && Object.keys(value).length === 0);
      return { elements: [], problems: empty ? [] : [`body must be empty, {}: the message has no parts`] };
    }
    if (description.parts.length === 1 && only !== undefined) {
      const written = writePart(new XmlType(this.schemas, elementOf(only)), value, {
        path: 'body',
        prefixes: options.prefixes,
      });
      return { elements: written.element === undefined ? [] : [written.element], problems: written.problems };
    }
    const given = value ?? {};
    if (!isRecord(given)) {
      return { elements: [], problems: [`body must be an object of the message's parts, not ${describe(value)}`] };
    }
    const elements: XmlElement[] = [];
    const problems: string[] = [];
    for (const part of description.parts) {
      const written = writePart(new XmlType(this.schemas, elementOf(part)), given[part.name], {
        path: childPath('body', part.name),
        prefixes: options.prefixes,
      });
      problems.push(...written.problems);
      if (written.element !== undefined) {
        elements.push(written.element);
      }
    }
    for (const key of Object.keys(given)) {
      if (!description.parts.some((part) => part.name === key)) {
        problems.push(`${childPath('body', key)} isn't a part of the message`);
      }
    }
    return { elements, problems };
  }
}

/**
 * rpc/literal: the body holds one element, of the operation's name, or for
 * an answer its name and `Response`, in the namespace of the binding's
 * `soap:body`, which holds an accessor of each part, of the part's name and
 * type, or the part's element. A message is an object of its parts by name.
 */
export class RpcLiteralCodec implements IBodyCodec {
  constructor(private readonly schemas: SchemaSet) {}

  /** The name of a message's wrapper. */
  static wrapperOf(operation: Operation, direction: Direction): QName {
    const description = descriptionOf(operation, direction);
    return { ns: description.namespace, local: direction === 'input' ? operation.name : `${operation.name}Response` };
  }

  private accessorOf(part: MessageDescription['parts'][number]): ElementDecl {
    if (part.element !== undefined) {
      return part.element;
    }
    if (part.type === undefined) {
      throw new Error(`The part ${part.name} has neither an element nor a type`);
    }
    return {
      name: { ns: '', local: part.name },
      type: part.type,
      nillable: true,
      abstract: false,
      fixed: undefined,
    };
  }

  read(
    body: readonly XmlElement[],
    operation: Operation,
    direction: Direction,
    options: { readonly strict: boolean },
  ): CodecRead {
    const description = descriptionOf(operation, direction);
    const wrapper = RpcLiteralCodec.wrapperOf(operation, direction);
    const [element, ...extra] = body;
    const problems: string[] = [];
    const ignored: string[] = [];
    const nameOk =
      element?.ns === wrapper.ns && (element.local === wrapper.local || (direction === 'output' && !options.strict));
    if (element === undefined || !nameOk) {
      return { value: undefined, problems: [`Body/${wrapper.local}: is required, and missing`], ignored };
    }
    for (const other of extra) {
      if (options.strict) {
        problems.push(`Body/${other.local}: isn't expected here`);
      } else {
        ignored.push(`Body/${other.local}`);
      }
    }
    const value: Record<string, unknown> = {};
    const accessors = childElements(element);
    const used = new Set<XmlElement>();
    for (const part of description.parts) {
      const decl = this.accessorOf(part);
      const accessor = accessors.find(
        (candidate) =>
          !used.has(candidate) &&
          candidate.local === decl.name.local &&
          (candidate.ns === decl.name.ns || (part.element === undefined && candidate.ns === wrapper.ns)),
      );
      if (accessor === undefined) {
        problems.push(`${element.local}/${decl.name.local}: is required, and missing`);
        continue;
      }
      used.add(accessor);
      const read = new XmlType(this.schemas, { ...decl, name: { ns: accessor.ns, local: decl.name.local } }).read(
        accessor,
        {
          strict: options.strict,
          path: `${element.local}/${decl.name.local}`,
        },
      );
      problems.push(...read.problems);
      ignored.push(...read.ignored);
      value[part.name] = read.value;
    }
    for (const accessor of accessors) {
      if (!used.has(accessor)) {
        if (options.strict) {
          problems.push(`${element.local}/${accessor.local}: isn't a part of the message`);
        } else {
          ignored.push(`${element.local}/${accessor.local}`);
        }
      }
    }
    return { value, problems, ignored };
  }

  write(
    value: unknown,
    operation: Operation,
    direction: Direction,
    options: { readonly prefixes: Prefixes },
  ): CodecWrite {
    const description = descriptionOf(operation, direction);
    const given = value ?? {};
    if (!isRecord(given)) {
      return { elements: [], problems: [`body must be an object of the message's parts, not ${describe(value)}`] };
    }
    const wrapper = RpcLiteralCodec.wrapperOf(operation, direction);
    const element: XmlElement = {
      type: 'element',
      ns: wrapper.ns,
      local: wrapper.local,
      prefix: options.prefixes.of(wrapper.ns),
      attributes: [],
      namespaces: {},
      children: [],
    };
    const problems: string[] = [];
    for (const part of description.parts) {
      const written = writePart(new XmlType(this.schemas, this.accessorOf(part)), given[part.name], {
        path: childPath('body', part.name),
        prefixes: options.prefixes,
      });
      problems.push(...written.problems);
      if (written.element !== undefined) {
        element.children.push(written.element);
      }
    }
    for (const key of Object.keys(given)) {
      if (!description.parts.some((part) => part.name === key)) {
        problems.push(`${childPath('body', key)} isn't a part of the message`);
      }
    }
    return { elements: [element], problems };
  }
}

// A part's value written as its element. A value that is missing, or null
// where the element isn't nillable, is the element empty, `{}`, when its type
// allows that, such as an element of no content or of optional elements only,
// and is otherwise required.
function writePart(type: XmlType, value: unknown, options: WriteOptions): WriteResult {
  const written = type.write(value, options);
  if ((value !== undefined && value !== null) || written.problems.length === 0) {
    return written;
  }
  const empty = type.write({}, options);
  return empty.problems.length === 0 ? empty : written;
}

// A document/literal part's element, which reading the WSDL made sure of.
function elementOf(part: MessagePart): ElementDecl {
  if (part.element === undefined) {
    throw new Error(`The part ${part.name} has no element`);
  }
  return part.element;
}

/** The body codec of an operation's style. */
export function bodyCodecOf(operation: Operation, schemas: SchemaSet): IBodyCodec {
  return operation.style === 'rpc' ? new RpcLiteralCodec(schemas) : new DocumentLiteralCodec(schemas);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Header blocks the processors read and write, which aren't among a message's `headers`. */
export function isProcessorHeader(header: XmlElement): boolean {
  return header.ns === NS.wsse || header.ns === NS.wsa;
}

/**
 * Reads a message's header blocks into an object by their local names:
 * those the binding declares for the message as values of their elements,
 * others as their XML, a text; a name given more than once as a list.
 * WS-Security's and WS-Addressing's aren't among them.
 */
export function readHeaders(
  headers: readonly XmlElement[],
  description: MessageDescription | undefined,
  schemas: SchemaSet,
  options: { readonly strict: boolean },
): CodecRead {
  const found = new Map<string, unknown[]>();
  const problems: string[] = [];
  const ignored: string[] = [];
  const add = (key: string, entry: unknown): void => {
    const entries = found.get(key) ?? [];
    entries.push(entry);
    found.set(key, entries);
  };
  for (const header of headers) {
    if (isProcessorHeader(header)) {
      continue;
    }
    const declared = description?.headers.find(
      (part) => part.element.name.ns === header.ns && part.element.name.local === header.local,
    );
    if (declared === undefined) {
      add(header.local, writeXmlNodes([header]));
      continue;
    }
    const read = new XmlType(schemas, declared.element).read(header, {
      strict: options.strict,
      path: `Header/${header.local}`,
    });
    problems.push(...read.problems);
    ignored.push(...read.ignored);
    add(header.local, read.value);
  }
  const value: Record<string, unknown> = {};
  for (const [key, entries] of found) {
    value[key] = entries.length === 1 ? entries[0] : entries;
  }
  return { value, problems, ignored };
}

/**
 * Writes a message's header blocks from an object by their local names:
 * those the binding declares for the message from values of their
 * elements, others from their XML, a text, which must be the element of
 * that name; a list gives the block more than once.
 */
export function writeHeaders(
  headers: Readonly<Record<string, unknown>> | undefined,
  description: MessageDescription | undefined,
  schemas: SchemaSet,
  options: { readonly prefixes: Prefixes; readonly path?: string },
): CodecWrite {
  const elements: XmlElement[] = [];
  const problems: string[] = [];
  const path = options.path ?? 'headers';
  for (const [key, given] of Object.entries(headers ?? {})) {
    if (given === undefined) {
      continue;
    }
    const declared = description?.headers.find((part) => part.element.name.local === key);
    const listed = Array.isArray(given) && (declared === undefined || !isListValue(declared.element));
    const entries = listed ? (given as unknown[]) : [given];
    for (const [index, entry] of entries.entries()) {
      const entryPath = listed ? childPath(childPath(path, key), index) : childPath(path, key);
      if (declared !== undefined) {
        const written = new XmlType(schemas, declared.element).write(entry, {
          path: entryPath,
          prefixes: options.prefixes,
        });
        problems.push(...written.problems);
        if (written.element !== undefined) {
          elements.push(written.element);
        }
        continue;
      }
      if (typeof entry !== 'string') {
        problems.push(`${entryPath} must be the XML of a header block, a text, since the binding doesn't declare it`);
        continue;
      }
      let nodes;
      try {
        nodes = readXmlFragment(entry);
      } catch (error) {
        problems.push(
          `${entryPath} must be well-formed XML: ${error instanceof XmlError ? error.message : String(error)}`,
        );
        continue;
      }
      const blocks = nodes.filter((node): node is XmlElement => node.type === 'element');
      const stray = nodes.some((node) => node.type === 'text' && /\S/.test(node.text));
      const [block] = blocks;
      if (blocks.length !== 1 || stray || block?.local !== key) {
        problems.push(`${entryPath} must be the XML of one element, ${key}`);
        continue;
      }
      if (isProcessorHeader(block)) {
        problems.push(
          `${entryPath} is a header of ${block.ns === NS.wsse ? 'WS-Security' : 'WS-Addressing'}, which the settings give`,
        );
        continue;
      }
      elements.push(block);
    }
  }
  return { elements, problems };
}

// Whether a header's element is itself a list's, so that a list given for it is one value.
function isListValue(decl: ElementDecl): boolean {
  return decl.type.kind === 'simple' && decl.type.variety === 'list';
}

/** The fault an answer's detail names: the operation's whose element its first entry is. */
export function faultOf(
  operation: Operation,
  detail: readonly XmlElement[] | undefined,
): Operation['faults'][number] | undefined {
  const [entry] = detail ?? [];
  if (entry === undefined) {
    return undefined;
  }
  return operation.faults.find(
    (fault) => fault.element?.name.ns === entry.ns && fault.element.name.local === entry.local,
  );
}
