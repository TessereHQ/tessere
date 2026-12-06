// WSDL 1.1, with its SOAP 1.1 and 1.2 bindings over HTTP, read into the
// contract of one service: its endpoints and their operations, with the
// schemas of their messages (the proposal's section 13).
import { SoapError, XmlError } from './Errors';
import { clark, NS } from './Names';
import type { QName } from './Names';
import { compileAll, SchemaSet } from './Schema';
import type { ElementDecl, SchemaSource, TypeDef } from './Schema';
import { attributeOf, childElement, childElements, readXml, resolveQName } from './Xml';
import type { XmlElement } from './Xml';

/** SOAP's versions: 1.1 and 1.2. */
export type SoapVersion = '1.1' | '1.2';

/** A part of a message: of an element, as document/literal has them, or of a type, as rpc/literal has them. */
export type MessagePart = {
  readonly name: string;
  readonly element: ElementDecl | undefined;
  readonly type: TypeDef | undefined;
};

/** A part of a message that a binding puts in a SOAP header block, of the part's element. */
export type HeaderPart = {
  readonly part: string;
  readonly message: QName;
  readonly element: ElementDecl;
};

/** An operation's input or output: its body's parts, its header blocks, its namespace for rpc, and its WS-Addressing action. */
export type MessageDescription = {
  readonly message: QName;
  readonly parts: readonly MessagePart[];
  readonly headers: readonly HeaderPart[];
  readonly namespace: string;
  readonly action: string;
};

/** A fault an operation declares: its name, the element of its detail, and its WS-Addressing action. */
export type FaultDescription = {
  readonly name: string;
  readonly element: ElementDecl | undefined;
  readonly action: string;
};

/** An operation of an endpoint, as its port type and binding declare it. */
export type Operation = {
  readonly name: string;
  readonly style: 'document' | 'rpc';
  readonly soapAction: string;
  readonly oneWay: boolean;
  readonly input: MessageDescription;
  readonly output: MessageDescription | undefined;
  readonly faults: readonly FaultDescription[];
  /** The name of the input body's first element, by which a call is dispatched, if it has one. */
  readonly dispatch: QName | undefined;
};

/** An endpoint, a port of the service, bound to SOAP 1.1 or 1.2 over HTTP. */
export type Endpoint = {
  readonly name: string;
  readonly version: SoapVersion;
  /** Its `soap:address`, `''` if it has none. */
  readonly address: string;
  /** The path of its address, `/` if it has none. */
  readonly path: string;
  readonly binding: QName;
  readonly portType: QName;
  readonly operations: readonly Operation[];
};

/** The service of a contract, with its endpoints of SOAP over HTTP. */
export type Service = {
  readonly name: QName;
  readonly endpoints: readonly Endpoint[];
};

/** A file of a contract: a WSDL or an XML Schema, its target namespace, and where it is in the list. */
export type ContractDocument = {
  readonly kind: 'wsdl' | 'schema';
  readonly root: XmlElement;
  readonly targetNamespace: string;
  readonly where: string;
  readonly index: number;
};

/** What a WSDL and its schemas declare of one service. */
export type Contract = {
  readonly service: Service;
  readonly schemas: SchemaSet;
  readonly documents: readonly ContractDocument[];
  /** What can't be checked or served, to say when the service starts. */
  readonly warnings: readonly string[];
};

/** What a WSDL is read for. */
export type ReadWsdlOptions = {
  /** The service, by name. Required where the WSDL declares more than one. */
  readonly service?: string | undefined;
};

type Located = {
  readonly node: XmlElement;
  readonly document: ContractDocument;
};

const WSDL_KINDS = ['message', 'portType', 'binding', 'service'] as const;

/**
 * Reads a WSDL, the first of the texts, and the WSDLs and schemas it
 * imports, the others, resolving every import by its namespace among them,
 * never by its location, which is never fetched.
 *
 * @throws SoapError `SOAP_INVALID_WSDL` naming the file, by its place in
 *   the list, and the line, if one can't be read, its names don't resolve,
 *   or it uses what isn't supported, such as rpc/encoded.
 */
export function readWsdl(texts: readonly (string | Uint8Array)[], options: ReadWsdlOptions = {}): Contract {
  if (texts.length === 0) {
    throw new SoapError('No WSDL is given', 'SOAP_INVALID_WSDL');
  }
  const documents = texts.map((text, index) => readDocument(text, index, texts.length));
  if (documents[0]?.kind !== 'wsdl') {
    throw new SoapError(`${documents[0]?.where ?? 'the WSDL'}: the first file isn't a WSDL`, 'SOAP_INVALID_WSDL');
  }
  const schemas = new SchemaSet(schemaSources(documents));
  const components = new Map<string, Map<string, Located>>(WSDL_KINDS.map((kind) => [kind, new Map()]));
  for (const document of documents) {
    if (document.kind !== 'wsdl') {
      continue;
    }
    for (const node of childElements(document.root)) {
      if (node.ns === NS.wsdl && (WSDL_KINDS as readonly string[]).includes(node.local)) {
        const name = attributeOf(node, 'name');
        const byName = components.get(node.local);
        if (name !== undefined && byName !== undefined) {
          const key = clark({ ns: document.targetNamespace, local: name });
          if (!byName.has(key)) {
            byName.set(key, { node, document });
          }
        }
      }
    }
  }
  const reader = new ContractReader(schemas, components);
  const service = reader.service(options.service);
  return { service, schemas, documents, warnings: [...schemas.warnings, ...reader.warnings] };
}

function readDocument(text: string | Uint8Array, index: number, count: number): ContractDocument {
  const where = count === 1 ? 'the WSDL' : `wsdl[${String(index)}]`;
  let root: XmlElement;
  try {
    root = readXml(text, { maxDepth: 256 }).root;
  } catch (error) {
    throw new SoapError(`${where}: ${error instanceof XmlError ? error.message : String(error)}`, 'SOAP_INVALID_WSDL', {
      cause: error,
    });
  }
  const targetNamespace = attributeOf(root, 'targetNamespace') ?? '';
  if (root.ns === NS.wsdl && root.local === 'definitions') {
    return { kind: 'wsdl', root, targetNamespace, where, index };
  }
  if (root.ns === NS.xsd && root.local === 'schema') {
    return { kind: 'schema', root, targetNamespace, where, index };
  }
  if (root.local === 'description') {
    throw new SoapError(`${where}: WSDL 2.0 isn't supported, only WSDL 1.1`, 'SOAP_INVALID_WSDL');
  }
  throw new SoapError(`${where}: isn't a WSDL 1.1 or an XML Schema, but ${clark(root)}`, 'SOAP_INVALID_WSDL');
}

// The schemas of the files: those in the WSDLs' types and those of their own.
// A schema without a target namespace, of a file of its own, is read as one of
// no namespace, and, where schemas include others, as one of each namespace
// that does (a chameleon include): the files have no names to match the
// includes' locations by.
function schemaSources(documents: readonly ContractDocument[]): SchemaSource[] {
  const sources: SchemaSource[] = [];
  const schemaElements: { schema: XmlElement; where: string }[] = [];
  for (const document of documents) {
    if (document.kind === 'schema') {
      schemaElements.push({ schema: document.root, where: document.where });
      continue;
    }
    const types = childElement(document.root, { ns: NS.wsdl, local: 'types' });
    for (const schema of types === undefined ? [] : childElements(types)) {
      if (schema.ns === NS.xsd && schema.local === 'schema') {
        schemaElements.push({ schema, where: document.where });
      }
    }
  }
  const including = new Set<string>();
  for (const { schema } of schemaElements) {
    const tns = attributeOf(schema, 'targetNamespace');
    if (tns !== undefined && childElements(schema).some((child) => child.ns === NS.xsd && child.local === 'include')) {
      including.add(tns);
    }
  }
  for (const { schema, where } of schemaElements) {
    sources.push({ schema, where });
    if (attributeOf(schema, 'targetNamespace') === undefined) {
      for (const tns of including) {
        sources.push({ schema, where, targetNamespace: tns });
      }
    }
  }
  return sources;
}

class ContractReader {
  readonly warnings: string[] = [];

  constructor(
    private readonly schemas: SchemaSet,
    private readonly components: Map<string, Map<string, Located>>,
  ) {}

  private error(located: Located | ContractDocument, node: XmlElement, message: string): SoapError {
    const where = 'document' in located ? located.document.where : located.where;
    const line = node.line === undefined ? '' : `, line ${String(node.line)}`;
    return new SoapError(`${where}${line}: ${message}`, 'SOAP_INVALID_WSDL');
  }

  private resolve(located: Located, node: XmlElement, text: string | undefined, what: string): QName {
    if (text === undefined) {
      throw this.error(located, node, `${what} isn't given`);
    }
    const name = resolveQName(node, text);
    if (name === undefined) {
      throw this.error(located, node, `${what}, ${text}, has a prefix that isn't declared`);
    }
    return name;
  }

  private find(kind: (typeof WSDL_KINDS)[number], name: QName, from: Located, node: XmlElement): Located {
    const found = this.components.get(kind)?.get(clark(name));
    if (found === undefined) {
      throw this.error(from, node, `the ${kind} ${clark(name)} isn't declared by the WSDLs given`);
    }
    return found;
  }

  service(wanted: string | undefined): Service {
    const services = [...(this.components.get('service')?.values() ?? [])];
    let located: Located | undefined;
    if (wanted !== undefined) {
      located = services.find((service) => attributeOf(service.node, 'name') === wanted);
      if (located === undefined) {
        const names = services.map((service) => attributeOf(service.node, 'name') ?? '').join(', ');
        throw new SoapError(
          `The WSDL has no service ${wanted}${names === '' ? '' : `; it has ${names}`}`,
          'SOAP_INVALID_WSDL',
        );
      }
    } else if (services.length === 1) {
      located = services[0];
    } else if (services.length === 0) {
      throw new SoapError('The WSDL declares no service', 'SOAP_INVALID_WSDL');
    } else {
      const names = services.map((service) => attributeOf(service.node, 'name') ?? '').join(', ');
      throw new SoapError(`The WSDL has more than one service, ${names}: name one with service`, 'SOAP_INVALID_WSDL');
    }
    if (located === undefined) {
      throw new SoapError('The WSDL declares no service', 'SOAP_INVALID_WSDL');
    }
    const name = { ns: located.document.targetNamespace, local: attributeOf(located.node, 'name') ?? '' };
    const endpoints: Endpoint[] = [];
    for (const port of childElements(located.node)) {
      if (port.ns === NS.wsdl && port.local === 'port') {
        const endpoint = this.endpoint(located, port);
        if (endpoint !== undefined) {
          endpoints.push(endpoint);
        }
      }
    }
    if (endpoints.length === 0) {
      throw this.error(located, located.node, `the service ${name.local} has no endpoint of SOAP 1.1 or 1.2 over HTTP`);
    }
    return { name, endpoints };
  }

  private endpoint(service: Located, port: XmlElement): Endpoint | undefined {
    const portName = attributeOf(port, 'name') ?? '';
    const bindingName = this.resolve(service, port, attributeOf(port, 'binding'), `the binding of port ${portName}`);
    const binding = this.find('binding', bindingName, service, port);
    const soapBinding = childElements(binding.node).find(
      (child) => (child.ns === NS.wsdlSoap11 || child.ns === NS.wsdlSoap12) && child.local === 'binding',
    );
    if (soapBinding === undefined) {
      this.warnings.push(`The port ${portName} isn't bound to SOAP, and isn't served or called`);
      return undefined;
    }
    const transport = attributeOf(soapBinding, 'transport') ?? '';
    if (transport !== NS.soapHttp) {
      this.warnings.push(
        `The port ${portName} is bound to SOAP over ${transport || 'no transport'}, not HTTP, and isn't served or called`,
      );
      return undefined;
    }
    const version: SoapVersion = soapBinding.ns === NS.wsdlSoap11 ? '1.1' : '1.2';
    const soapNs = soapBinding.ns;
    const address = attributeOf(
      childElements(port).find((child) => child.ns === soapNs && child.local === 'address') ?? port,
      'location',
    );
    const portTypeName = this.resolve(binding, binding.node, attributeOf(binding.node, 'type'), "the binding's type");
    const portType = this.find('portType', portTypeName, binding, binding.node);
    const style = attributeOf(soapBinding, 'style') === 'rpc' ? 'rpc' : 'document';
    const operations: Operation[] = [];
    for (const bound of childElements(binding.node)) {
      if (bound.ns === NS.wsdl && bound.local === 'operation') {
        const operation = this.operation(binding, bound, portType, soapNs, style);
        if (operation !== undefined) {
          operations.push(operation);
        }
      }
    }
    this.checkDispatch(binding, portName, operations);
    return {
      name: portName,
      version,
      address: address ?? '',
      path: pathOf(address),
      binding: bindingName,
      portType: portTypeName,
      operations,
    };
  }

  private operation(
    binding: Located,
    bound: XmlElement,
    portType: Located,
    soapNs: string,
    bindingStyle: 'document' | 'rpc',
  ): Operation | undefined {
    const name = attributeOf(bound, 'name') ?? '';
    const abstract = childElements(portType.node).find(
      (child) => child.ns === NS.wsdl && child.local === 'operation' && attributeOf(child, 'name') === name,
    );
    if (abstract === undefined) {
      throw this.error(binding, bound, `the operation ${name} isn't one of its port type's`);
    }
    const parts = childElements(abstract).filter((child) => child.ns === NS.wsdl);
    const input = parts.find((child) => child.local === 'input');
    const output = parts.find((child) => child.local === 'output');
    if (input === undefined || (output !== undefined && parts.indexOf(output) < parts.indexOf(input))) {
      this.warnings.push(
        `The operation ${name} is a notification or a solicit-response, which SOAP over HTTP doesn't carry, and isn't served or called`,
      );
      return undefined;
    }
    const soapOperation = childElements(bound).find((child) => child.ns === soapNs && child.local === 'operation');
    const style = (attributeOf(soapOperation ?? bound, 'style') ?? bindingStyle) === 'rpc' ? 'rpc' : 'document';
    const boundInput = childElement(bound, { ns: NS.wsdl, local: 'input' });
    const boundOutput = childElement(bound, { ns: NS.wsdl, local: 'output' });
    const tns = portType.document.targetNamespace;
    const portTypeName = attributeOf(portType.node, 'name') ?? '';
    const delimiter = tns.startsWith('urn:') ? ':' : '/';
    const base = tns.endsWith(delimiter) ? `${tns}${portTypeName}` : `${tns}${delimiter}${portTypeName}`;
    const inputMessage = this.message(binding, portType, input, boundInput, soapNs, style, name);
    const outputMessage =
      output === undefined ? undefined : this.message(binding, portType, output, boundOutput, soapNs, style, name);
    const inputAction =
      actionOf(input) ??
      `${base}${delimiter}${attributeOf(input, 'name') ?? (output === undefined ? name : `${name}Request`)}`;
    const outputAction =
      output === undefined
        ? ''
        : (actionOf(output) ?? `${base}${delimiter}${attributeOf(output, 'name') ?? `${name}Response`}`);
    const faults: FaultDescription[] = [];
    for (const fault of parts.filter((child) => child.local === 'fault')) {
      faults.push(
        this.fault(binding, bound, portType, fault, soapNs, `${base}${delimiter}${name}${delimiter}Fault${delimiter}`),
      );
    }
    const first = inputMessage.parts[0];
    const dispatch =
      style === 'rpc'
        ? { ns: inputMessage.namespace, local: name }
        : first?.element !== undefined
          ? first.element.name
          : undefined;
    return {
      name,
      style,
      soapAction: attributeOf(soapOperation ?? bound, 'soapAction') ?? '',
      oneWay: output === undefined,
      input: { ...inputMessage, action: inputAction },
      output: outputMessage === undefined ? undefined : { ...outputMessage, action: outputAction },
      faults,
      dispatch,
    };
  }

  private message(
    binding: Located,
    portType: Located,
    abstract: XmlElement,
    bound: XmlElement | undefined,
    soapNs: string,
    style: 'document' | 'rpc',
    operation: string,
  ): MessageDescription {
    const messageName = this.resolve(
      portType,
      abstract,
      attributeOf(abstract, 'message'),
      `the message of ${operation}`,
    );
    const message = this.find('message', messageName, portType, abstract);
    const body = bound === undefined ? undefined : childElement(bound, { ns: soapNs, local: 'body' });
    for (const extension of bound === undefined ? [] : childElements(bound)) {
      if (attributeOf(extension, 'use') === 'encoded') {
        throw this.error(
          binding,
          extension,
          `the operation ${operation} is rpc/encoded, SOAP's section 5 encoding, which isn't supported yet (#268)`,
        );
      }
      if (extension.ns === NS.wsdlMime && extension.local === 'multipartRelated') {
        throw this.error(
          binding,
          extension,
          `the operation ${operation} binds MIME parts, which aren't supported yet (#266)`,
        );
      }
    }
    const headers: HeaderPart[] = [];
    for (const header of bound === undefined ? [] : childElements(bound)) {
      if (header.ns === soapNs && header.local === 'header') {
        const headerMessage = this.resolve(binding, header, attributeOf(header, 'message'), `a header of ${operation}`);
        const partName = attributeOf(header, 'part') ?? '';
        const part = this.part(this.find('message', headerMessage, binding, header), partName, header, binding);
        if (part.element === undefined) {
          throw this.error(
            binding,
            header,
            `the header part ${partName} of ${operation} has a type, where an element is needed`,
          );
        }
        headers.push({ part: partName, message: headerMessage, element: part.element });
      }
    }
    const listed = body === undefined ? undefined : attributeOf(body, 'parts');
    const bodyParts: MessagePart[] = [];
    for (const part of childElements(message.node)) {
      if (part.ns !== NS.wsdl || part.local !== 'part') {
        continue;
      }
      const partName = attributeOf(part, 'name') ?? '';
      const inBody =
        listed !== undefined
          ? listed.split(/\s+/).includes(partName)
          : !headers.some((header) => clark(header.message) === clark(messageName) && header.part === partName);
      if (!inBody) {
        continue;
      }
      const read = this.part(message, partName, part, message);
      if (style === 'document' && read.element === undefined) {
        throw this.error(
          message,
          part,
          `the part ${partName} of ${operation} is document/literal, and has a type, where an element is needed`,
        );
      }
      bodyParts.push(read);
    }
    return {
      message: messageName,
      parts: bodyParts,
      headers,
      namespace: (body === undefined ? undefined : attributeOf(body, 'namespace')) ?? '',
      action: '',
    };
  }

  private part(message: Located, name: string, from: XmlElement, located: Located): MessagePart {
    const part = childElements(message.node).find(
      (child) => child.ns === NS.wsdl && child.local === 'part' && attributeOf(child, 'name') === name,
    );
    if (part === undefined) {
      throw this.error(located, from, `the message ${attributeOf(message.node, 'name') ?? ''} has no part ${name}`);
    }
    const where = `${message.document.where}, line ${String(part.line ?? 0)}`;
    const element = attributeOf(part, 'element');
    if (element !== undefined) {
      const decl = this.schemas.element(this.resolve(message, part, element, `the element of part ${name}`), where);
      compileAll(decl.type);
      return { name, element: decl, type: undefined };
    }
    const type = this.schemas.type(
      this.resolve(message, part, attributeOf(part, 'type'), `the type of part ${name}`),
      where,
    );
    compileAll(type);
    return { name, element: undefined, type };
  }

  private fault(
    binding: Located,
    bound: XmlElement,
    portType: Located,
    fault: XmlElement,
    soapNs: string,
    actionBase: string,
  ): FaultDescription {
    const name = attributeOf(fault, 'name') ?? '';
    const boundFault = childElements(bound).find(
      (child) => child.ns === NS.wsdl && child.local === 'fault' && attributeOf(child, 'name') === name,
    );
    const soapFault = boundFault === undefined ? undefined : childElement(boundFault, { ns: soapNs, local: 'fault' });
    if (soapFault !== undefined && attributeOf(soapFault, 'use') === 'encoded') {
      throw this.error(
        binding,
        soapFault,
        `the fault ${name} is encoded, SOAP's section 5 encoding, which isn't supported yet (#268)`,
      );
    }
    const messageName = this.resolve(portType, fault, attributeOf(fault, 'message'), `the message of fault ${name}`);
    const message = this.find('message', messageName, portType, fault);
    const part = childElements(message.node).find((child) => child.ns === NS.wsdl && child.local === 'part');
    let element: ElementDecl | undefined;
    if (part !== undefined) {
      const read = this.part(message, attributeOf(part, 'name') ?? '', part, message);
      element = read.element;
    }
    return { name, element, action: actionOf(fault) ?? `${actionBase}${name}` };
  }

  // Two operations that a call can't tell apart, by its body's element and its action, are refused.
  private checkDispatch(binding: Located, port: string, operations: readonly Operation[]): void {
    for (const [index, one] of operations.entries()) {
      for (const other of operations.slice(index + 1)) {
        const element = (operation: Operation): string =>
          operation.dispatch === undefined ? '' : clark(operation.dispatch);
        if (
          element(one) === element(other) &&
          one.soapAction === other.soapAction &&
          one.input.action === other.input.action
        ) {
          const what = one.dispatch === undefined ? 'no element' : `the element ${clark(one.dispatch)}`;
          throw this.error(
            binding,
            binding.node,
            `the operations ${one.name} and ${other.name} of port ${port} have ${what} and the same actions, so a call can't tell them apart`,
          );
        }
      }
    }
  }
}

function actionOf(node: XmlElement): string | undefined {
  return attributeOf(node, 'Action', NS.wsam) ?? attributeOf(node, 'Action', NS.wsaw);
}

function pathOf(address: string | undefined): string {
  if (address === undefined || address === '') {
    return '/';
  }
  try {
    return new URL(address).pathname || '/';
  } catch {
    return '/';
  }
}

/**
 * The operation of an endpoint that a call is for: by its body's first
 * element and its action. An empty action, which SOAP 1.1 allows, takes the
 * element's operation, when it has only one.
 *
 * @returns the operation, or why there is none: no operation has the
 *   element, or the action names another operation than the element's.
 */
export function dispatch(
  endpoint: Endpoint,
  element: QName | undefined,
  action: string,
): { readonly operation: Operation } | { readonly problem: 'operation' | 'action' } {
  const byElement = endpoint.operations.filter((operation) =>
    element === undefined
      ? operation.dispatch === undefined
      : operation.dispatch !== undefined && clark(operation.dispatch) === clark(element),
  );
  if (byElement.length === 0) {
    return { problem: 'operation' };
  }
  if (action === '') {
    const [only] = byElement;
    return byElement.length === 1 && only !== undefined ? { operation: only } : { problem: 'action' };
  }
  const byAction = byElement.find((operation) => operation.soapAction === action || operation.input.action === action);
  if (byAction !== undefined) {
    return { operation: byAction };
  }
  // A call whose action is no operation's but whose element is one's: an
  // action names another operation only when it is that operation's.
  const another = endpoint.operations.some(
    (operation) => operation.soapAction === action || operation.input.action === action,
  );
  const [only] = byElement;
  return another || byElement.length > 1 || only === undefined ? { problem: 'action' } : { operation: only };
}
