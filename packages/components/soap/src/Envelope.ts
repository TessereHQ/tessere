// SOAP 1.1's and 1.2's envelopes and faults, written and read the same way
// for both, as the proposal's sections 6, 7 and 11 say.
import { clark, NS, parseClark } from './Names';
import type { QName } from './Names';
import { Prefixes } from './Values';
import type { SoapVersion } from './Wsdl';
import {
  attributeOf,
  childElements,
  hasText,
  hoistNamespaces,
  resolveQName,
  textOf,
  xmlAttribute,
  xmlElement,
  xmlText,
} from './Xml';
import type { XmlDocument, XmlElement } from './Xml';

/** Why a call is refused before it reaches an operation, as `request.rejected` names it. */
export type RejectReason =
  | 'method'
  | 'media-type'
  | 'size'
  | 'xml'
  | 'envelope'
  | 'version'
  | 'must-understand'
  | 'operation'
  | 'action'
  | 'message'
  | 'header'
  | 'security'
  | 'addressing';

/** The fault codes of a message that can't be taken: the sender's, a version, or a header not understood. */
export type RejectCode = 'Sender' | 'VersionMismatch' | 'MustUnderstand';

/**
 * A message that can't be taken, with why, the fault code it is answered
 * with, its subcodes, and what was wrong, each naming where, never a value.
 */
export class MessageError extends Error {
  readonly code: RejectCode;
  readonly subcodes: readonly string[];
  readonly problems: readonly string[];
  /** The header blocks not understood, for a `MustUnderstand` fault. */
  readonly notUnderstood: readonly QName[];

  constructor(
    message: string,
    readonly reason: RejectReason,
    options: {
      readonly code?: RejectCode;
      readonly subcodes?: readonly string[];
      readonly problems?: readonly string[];
      readonly notUnderstood?: readonly QName[];
    } = {},
  ) {
    super(message);
    this.code = options.code ?? 'Sender';
    this.subcodes = options.subcodes ?? [];
    this.problems = options.problems ?? [];
    this.notUnderstood = options.notUnderstood ?? [];
  }
}

/** A message's envelope, as it was read: its version, its header blocks and its body's elements. */
export type Envelope = {
  readonly version: SoapVersion;
  readonly element: XmlElement;
  readonly headers: readonly XmlElement[];
  readonly body: readonly XmlElement[];
  /** The body's fault, if it holds one. */
  readonly fault: XmlElement | undefined;
};

/** The namespace of a version's envelope. */
export function envelopeNamespace(version: SoapVersion): string {
  return version === '1.1' ? NS.soap11 : NS.soap12;
}

/**
 * Reads a document's envelope.
 *
 * @throws MessageError `version`, a `VersionMismatch`, for an envelope of
 *   another namespace than SOAP 1.1's or 1.2's; `envelope` for one that
 *   isn't an envelope, or whose header and body aren't as SOAP says.
 */
export function readEnvelope(document: XmlDocument | XmlElement): Envelope {
  const element = 'root' in document ? document.root : document;
  if (element.local !== 'Envelope') {
    throw new MessageError(`The message isn't a SOAP envelope`, 'envelope');
  }
  if (element.ns !== NS.soap11 && element.ns !== NS.soap12) {
    throw new MessageError(`The envelope is of a version that isn't served`, 'version', { code: 'VersionMismatch' });
  }
  const version: SoapVersion = element.ns === NS.soap11 ? '1.1' : '1.2';
  if (hasText(element)) {
    throw new MessageError(`The envelope holds text`, 'envelope');
  }
  const children = childElements(element);
  let index = 0;
  let headers: XmlElement[] = [];
  const first = children[0];
  if (first?.ns === element.ns && first.local === 'Header') {
    headers = childElements(first);
    index = 1;
  }
  const body = children[index];
  if (body?.ns !== element.ns || body.local !== 'Body') {
    throw new MessageError(`The envelope has no Body where SOAP puts it`, 'envelope');
  }
  if (version === '1.2' && children.length > index + 1) {
    throw new MessageError(`The envelope has elements after its Body`, 'envelope');
  }
  const elements = childElements(body);
  const [head] = elements;
  const fault = head?.ns === element.ns && head.local === 'Fault' ? head : undefined;
  return { version, element, headers, body: elements, fault };
}

/** Writes an envelope of a version with its header blocks and body elements. */
export function writeEnvelope(
  version: SoapVersion,
  headers: readonly XmlElement[],
  body: readonly XmlElement[],
): XmlElement {
  const ns = envelopeNamespace(version);
  const children: XmlElement[] = [];
  if (headers.length > 0) {
    children.push(xmlElement({ ns, local: 'Header' }, { prefix: 'soap', children: [...headers] }));
  }
  children.push(xmlElement({ ns, local: 'Body' }, { prefix: 'soap', children: [...body] }));
  return hoistNamespaces(xmlElement({ ns, local: 'Envelope' }, { prefix: 'soap', children }));
}

/**
 * A fault, the same for both versions: its `code`, by SOAP 1.2's names,
 * `Sender`, `Receiver`, `MustUnderstand`, `VersionMismatch` or
 * `DataEncodingUnknown`, or `{namespace}local` for one of a service's own;
 * its `subcodes`, each `{namespace}local`; its `reason` and its `lang`; its
 * `role`, SOAP 1.1's `faultactor`; its `node`, SOAP 1.2's; and its
 * `detail`'s elements, undefined when it has none.
 */
export type SoapFault = {
  readonly code: string;
  readonly subcodes: readonly string[];
  readonly reason: string;
  readonly lang: string;
  readonly role: string | undefined;
  readonly node: string | undefined;
  readonly detail: readonly XmlElement[] | undefined;
};

const CODES_11: Record<string, string> = {
  Client: 'Sender',
  Server: 'Receiver',
  VersionMismatch: 'VersionMismatch',
  MustUnderstand: 'MustUnderstand',
};

const STANDARD_CODES = new Set(['Sender', 'Receiver', 'VersionMismatch', 'MustUnderstand', 'DataEncodingUnknown']);

/** A fault code as SOAP 1.2 names it: `Client` and `Server`, SOAP 1.1's, are `Sender` and `Receiver`. */
export function normalizeCode(code: string): string {
  return code === 'Client' ? 'Sender' : code === 'Server' ? 'Receiver' : code;
}

/** Whether a code is one of SOAP's own, by SOAP 1.2's names or SOAP 1.1's. */
export function isStandardCode(code: string): boolean {
  return STANDARD_CODES.has(normalizeCode(code));
}

/** Reads a body's fault, of either version. */
export function readFault(fault: XmlElement, version: SoapVersion): SoapFault {
  return version === '1.1' ? readFault11(fault) : readFault12(fault);
}

// SOAP 1.1's fault's children aren't qualified, though some servers qualify them.
function child11(fault: XmlElement, local: string): XmlElement | undefined {
  return childElements(fault).find((child) => child.local === local && (child.ns === '' || child.ns === NS.soap11));
}

function readFault11(fault: XmlElement): SoapFault {
  const codeElement = child11(fault, 'faultcode');
  const codeText = codeElement === undefined ? '' : textOf(codeElement).trim();
  const name = codeElement === undefined ? undefined : resolveQName(codeElement, codeText);
  let code = 'Receiver';
  let subcodes: string[] = [];
  if (name !== undefined) {
    if (name.ns === NS.soap11) {
      const [head = '', ...rest] = name.local.split('.');
      code = CODES_11[head] ?? clark(name);
      subcodes = CODES_11[head] === undefined ? [] : rest;
    } else {
      code = clark(name);
    }
  }
  const reason = child11(fault, 'faultstring');
  const actor = child11(fault, 'faultactor');
  const detail = child11(fault, 'detail');
  return {
    code,
    subcodes,
    reason: reason === undefined ? '' : textOf(reason),
    lang: (reason === undefined ? undefined : attributeOf(reason, 'lang', NS.xml)) ?? 'en',
    role: actor === undefined ? undefined : textOf(actor).trim(),
    node: undefined,
    detail: detail === undefined ? undefined : childElements(detail),
  };
}

function child12(element: XmlElement, local: string): XmlElement | undefined {
  return childElements(element).find((child) => child.ns === NS.soap12 && child.local === local);
}

function readFault12(fault: XmlElement): SoapFault {
  const codeElement = child12(fault, 'Code');
  const valueOf = (holder: XmlElement | undefined): QName | undefined => {
    const value = holder === undefined ? undefined : child12(holder, 'Value');
    return value === undefined ? undefined : resolveQName(value, textOf(value));
  };
  const name = valueOf(codeElement);
  const code = name === undefined ? 'Receiver' : name.ns === NS.soap12 ? name.local : clark(name);
  const subcodes: string[] = [];
  for (
    let subcode = codeElement === undefined ? undefined : child12(codeElement, 'Subcode');
    subcode !== undefined;
    subcode = child12(subcode, 'Subcode')
  ) {
    const value = valueOf(subcode);
    if (value !== undefined) {
      subcodes.push(clark(value));
    }
  }
  const reason = child12(fault, 'Reason');
  const texts = reason === undefined ? [] : childElements(reason).filter((child) => child.local === 'Text');
  const text = texts.find((candidate) => attributeOf(candidate, 'lang', NS.xml)?.startsWith('en') === true) ?? texts[0];
  const node = child12(fault, 'Node');
  const role = child12(fault, 'Role');
  const detail = child12(fault, 'Detail');
  return {
    code,
    subcodes,
    reason: text === undefined ? '' : textOf(text),
    lang: (text === undefined ? undefined : attributeOf(text, 'lang', NS.xml)) ?? 'en',
    role: role === undefined ? undefined : textOf(role).trim(),
    node: node === undefined ? undefined : textOf(node).trim(),
    detail: detail === undefined ? undefined : childElements(detail),
  };
}

/** Writes a fault in a version: SOAP 1.1's subcodes dotted onto its code, and a code of a service's own, which SOAP 1.2 doesn't have, as a `Receiver` fault's first subcode. */
export function writeFault(fault: SoapFault, version: SoapVersion, prefixes = new Prefixes()): XmlElement {
  const code = normalizeCode(fault.code);
  const element = version === '1.1' ? writeFault11(fault, code, prefixes) : writeFault12(fault, code, prefixes);
  return hoistNamespaces(element);
}

function qnameText(element: XmlElement, name: QName, prefixes: Prefixes): string {
  if (name.ns === '') {
    return name.local;
  }
  const prefix = prefixes.of(name.ns);
  element.namespaces[prefix] = name.ns;
  return `${prefix}:${name.local}`;
}

function writeFault11(fault: SoapFault, code: string, prefixes: Prefixes): XmlElement {
  const element = xmlElement({ ns: NS.soap11, local: 'Fault' }, { prefix: 'soap' });
  const names: Record<string, string> = { Sender: 'Client', Receiver: 'Server' };
  const local = names[code] ?? code;
  const codeText = STANDARD_CODES.has(code)
    ? `soap:${[local, ...fault.subcodes.map((subcode) => parseClark(subcode).local)].join('.')}`
    : qnameText(element, parseClark(code), prefixes);
  const reasonAttributes = fault.lang === 'en' ? [] : [xmlAttribute({ ns: NS.xml, local: 'lang' }, fault.lang, 'xml')];
  element.children.push(
    xmlElement({ ns: '', local: 'faultcode' }, { children: [xmlText(codeText)] }),
    xmlElement({ ns: '', local: 'faultstring' }, { attributes: reasonAttributes, children: [xmlText(fault.reason)] }),
  );
  if (fault.role !== undefined) {
    element.children.push(xmlElement({ ns: '', local: 'faultactor' }, { children: [xmlText(fault.role)] }));
  }
  if (fault.detail !== undefined) {
    element.children.push(xmlElement({ ns: '', local: 'detail' }, { children: [...fault.detail] }));
  }
  return element;
}

function writeFault12(fault: SoapFault, code: string, prefixes: Prefixes): XmlElement {
  const env = (local: string, children: XmlElement['children'] = []): XmlElement =>
    xmlElement({ ns: NS.soap12, local }, { prefix: 'soap', children });
  const element = env('Fault');
  const standard = STANDARD_CODES.has(code);
  const subcodes = standard ? fault.subcodes : [code, ...fault.subcodes];
  const codeElement = env('Code', [env('Value', [xmlText(`soap:${standard ? code : 'Receiver'}`)])]);
  let holder = codeElement;
  for (const subcode of subcodes) {
    const value = env('Value');
    value.children.push(xmlText(qnameText(element, parseClark(subcode), prefixes)));
    const next = env('Subcode', [value]);
    holder.children.push(next);
    holder = next;
  }
  element.children.push(
    codeElement,
    env('Reason', [
      xmlElement(
        { ns: NS.soap12, local: 'Text' },
        {
          prefix: 'soap',
          attributes: [xmlAttribute({ ns: NS.xml, local: 'lang' }, fault.lang, 'xml')],
          children: [xmlText(fault.reason)],
        },
      ),
    ]),
  );
  if (fault.node !== undefined) {
    element.children.push(env('Node', [xmlText(fault.node)]));
  }
  if (fault.role !== undefined) {
    element.children.push(env('Role', [xmlText(fault.role)]));
  }
  if (fault.detail !== undefined) {
    element.children.push(env('Detail', [...fault.detail]));
  }
  return element;
}

/** The HTTP status of a fault: 500 in SOAP 1.1 (WS-I's R1126), and in SOAP 1.2 400 for a `Sender` fault and 500 for others. */
export function faultStatus(version: SoapVersion, code: string): number {
  return version === '1.2' && normalizeCode(code) === 'Sender' ? 400 : 500;
}

const ROLE_NEXT_11 = 'http://schemas.xmlsoap.org/soap/actor/next';
const ROLE_NEXT_12 = 'http://www.w3.org/2003/05/soap-envelope/role/next';
const ROLE_ULTIMATE_12 = 'http://www.w3.org/2003/05/soap-envelope/role/ultimateReceiver';

/** Whether a header block is meant for the ultimate receiver: without a role, or of SOAP's `next` or `ultimateReceiver` role. */
export function isForUs(header: XmlElement, version: SoapVersion): boolean {
  const role = version === '1.1' ? attributeOf(header, 'actor', NS.soap11) : attributeOf(header, 'role', NS.soap12);
  if (role === undefined || role === '') {
    return true;
  }
  return version === '1.1' ? role === ROLE_NEXT_11 : role === ROLE_NEXT_12 || role === ROLE_ULTIMATE_12;
}

/** Whether a header block is marked `mustUnderstand`. */
export function mustUnderstand(header: XmlElement, version: SoapVersion): boolean {
  const value = attributeOf(header, 'mustUnderstand', envelopeNamespace(version))?.trim();
  return value === '1' || value === 'true';
}

/**
 * Checks that every header block meant for the receiver and marked
 * `mustUnderstand` is understood.
 *
 * @throws MessageError `must-understand`, a `MustUnderstand` fault, naming those that aren't.
 */
export function checkMustUnderstand(envelope: Envelope, understands: (header: XmlElement) => boolean): void {
  const missing = envelope.headers.filter(
    (header) => isForUs(header, envelope.version) && mustUnderstand(header, envelope.version) && !understands(header),
  );
  if (missing.length > 0) {
    throw new MessageError(`A header block that must be understood isn't`, 'must-understand', {
      code: 'MustUnderstand',
      problems: missing.map((header) => `${clark(header)}: isn't understood`),
      notUnderstood: missing.map((header) => ({ ns: header.ns, local: header.local })),
    });
  }
}

/** SOAP 1.2's `NotUnderstood` header blocks of a `MustUnderstand` fault, one for each header block not understood. */
export function notUnderstoodHeaders(names: readonly QName[], prefixes = new Prefixes()): XmlElement[] {
  return names.map((name) => {
    const element = xmlElement({ ns: NS.soap12, local: 'NotUnderstood' }, { prefix: 'soap' });
    element.attributes.push(xmlAttribute({ ns: '', local: 'qname' }, qnameText(element, name, prefixes)));
    return element;
  });
}

/** SOAP 1.2's `Upgrade` header block of a `VersionMismatch` fault, naming the versions served. */
export function upgradeHeader(versions: readonly SoapVersion[]): XmlElement {
  const upgrade = xmlElement({ ns: NS.soap12, local: 'Upgrade' }, { prefix: 'soap12' });
  for (const version of versions) {
    const supported = xmlElement({ ns: NS.soap12, local: 'SupportedEnvelope' }, { prefix: 'soap12' });
    const prefix = version === '1.1' ? 'soap11' : 'soap12';
    supported.namespaces[prefix] = envelopeNamespace(version);
    supported.attributes.push(xmlAttribute({ ns: '', local: 'qname' }, `${prefix}:Envelope`));
    upgrade.children.push(supported);
  }
  return upgrade;
}
