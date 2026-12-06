/** The namespaces of SOAP, WSDL, XML Schema, WS-Security and WS-Addressing that the package reads and writes. */
export const NS = {
  soap11: 'http://schemas.xmlsoap.org/soap/envelope/',
  soap12: 'http://www.w3.org/2003/05/soap-envelope',
  wsdl: 'http://schemas.xmlsoap.org/wsdl/',
  wsdlSoap11: 'http://schemas.xmlsoap.org/wsdl/soap/',
  wsdlSoap12: 'http://schemas.xmlsoap.org/wsdl/soap12/',
  wsdlMime: 'http://schemas.xmlsoap.org/wsdl/mime/',
  soapHttp: 'http://schemas.xmlsoap.org/soap/http',
  soapEncoding11: 'http://schemas.xmlsoap.org/soap/encoding/',
  soapEncoding12: 'http://www.w3.org/2003/05/soap-encoding',
  xsd: 'http://www.w3.org/2001/XMLSchema',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
  xml: 'http://www.w3.org/XML/1998/namespace',
  xmlns: 'http://www.w3.org/2000/xmlns/',
  wsse: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd',
  wsu: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd',
  wsa: 'http://www.w3.org/2005/08/addressing',
  wsam: 'http://www.w3.org/2007/05/addressing/metadata',
  wsaw: 'http://www.w3.org/2006/05/addressing/wsdl',
} as const;

/** A name in a namespace: `ns` is `''` for a name in none. */
export type QName = {
  readonly ns: string;
  readonly local: string;
};

/** A name as a text, in James Clark's notation: `{namespace}local`, or `local` for a name in no namespace. */
export function clark(name: QName): string {
  return name.ns === '' ? name.local : `{${name.ns}}${name.local}`;
}

/**
 * A name from a text in James Clark's notation, `{namespace}local`, or a
 * local name, in `ns`, which is no namespace if not given.
 */
export function parseClark(text: string, ns = ''): QName {
  const match = /^\{([^}]*)\}(.+)$/.exec(text);
  return match === null ? { ns, local: text } : { ns: match[1] ?? '', local: match[2] ?? '' };
}

/** Whether two names are the same. */
export function sameName(a: QName, b: QName): boolean {
  return a.ns === b.ns && a.local === b.local;
}
