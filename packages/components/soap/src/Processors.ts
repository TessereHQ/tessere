// The processors that read and write a message's header blocks of
// WS-Security and WS-Addressing, run in order on each message, in and out
// (the proposal's section 15). A signature's would be one more (#265).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { clark, NS } from './Names';
import type { QName } from './Names';
import { envelopeNamespace, isForUs, MessageError } from './Envelope';
import { builtinType, readSimple } from './Types';
import type { SoapVersion } from './Wsdl';
import { attributeOf, childElement, childElements, textOf, xmlAttribute, xmlElement, xmlText } from './Xml';
import type { XmlElement } from './Xml';

/** A username token, as a call carried it: the password as it came, the text or its digest. */
export type UsernameTokenInfo = {
  readonly username: string;
  readonly password: string;
  readonly passwordType: 'text' | 'digest';
  readonly nonce: string | null;
  readonly created: string | null;
};

/** A WS-Security timestamp, as a call carried it. */
export type TimestampInfo = {
  readonly created: string | null;
  readonly expires: string | null;
};

/** What a call's WS-Security header held, each `null` when it had none. */
export type SecurityInfo = {
  usernameToken: UsernameTokenInfo | null;
  timestamp: TimestampInfo | null;
};

/** A call's WS-Addressing headers, each `null` when it had none. */
export type AddressingInfo = {
  readonly action: string | null;
  readonly messageId: string | null;
  readonly to: string | null;
  readonly from: string | null;
  readonly replyTo: string | null;
  readonly relatesTo: string | null;
};

/**
 * A message as the processors see it: its header blocks, which those that
 * write add to; its action and, for a call, its address; for an answer, the
 * WS-Addressing of the call it answers; and what those that read found.
 */
export type SoapMessage = {
  readonly version: SoapVersion;
  readonly headers: XmlElement[];
  readonly action: string;
  readonly to?: string | undefined;
  /** For an answer: the WS-Addressing of the call, which it relates to. */
  readonly request?: AddressingInfo | null | undefined;
  security: SecurityInfo;
  addressing: AddressingInfo | null;
};

/**
 * A processor of a message's header blocks: on the way in, it reads its
 * header blocks into the message, or refuses the message; on the way out, it
 * adds its header blocks. It says which header blocks it understands, for
 * `mustUnderstand`.
 */
export interface IEnvelopeProcessor {
  /** Whether it understands a header block. */
  understands(header: XmlElement): boolean;
  /**
   * Reads a message that came in.
   *
   * @throws MessageError if the message can't be taken.
   */
  receive(message: SoapMessage): void;
  /** Adds its header blocks to a message that goes out. */
  send(message: SoapMessage): void;
}

/** Makes a message for the processors, with nothing found yet. */
export function soapMessage(
  version: SoapVersion,
  headers: XmlElement[],
  options: { action?: string; to?: string | undefined; request?: AddressingInfo | null | undefined } = {},
): SoapMessage {
  return {
    version,
    headers,
    action: options.action ?? '',
    to: options.to,
    request: options.request,
    security: { usernameToken: null, timestamp: null },
    addressing: null,
  };
}

/** Runs processors on a message that came in: in reverse order, so that the last to write is the first to read. */
export function receive(processors: readonly IEnvelopeProcessor[], message: SoapMessage): void {
  for (const processor of [...processors].reverse()) {
    processor.receive(message);
  }
}

/** Runs processors on a message that goes out, in order. */
export function send(processors: readonly IEnvelopeProcessor[], message: SoapMessage): void {
  for (const processor of processors) {
    processor.send(message);
  }
}

/** Whether any of the processors understands a header block. */
export function understood(processors: readonly IEnvelopeProcessor[], header: XmlElement): boolean {
  return processors.some((processor) => processor.understands(header));
}

const WSSE_SECURITY: QName = { ns: NS.wsse, local: 'Security' };
const PASSWORD_TEXT = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText';
const PASSWORD_DIGEST =
  'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest';
const BASE64_BINARY = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary';
const DSIG = 'http://www.w3.org/2000/09/xmldsig#';
const XENC = 'http://www.w3.org/2001/04/xmlenc#';
const ANONYMOUS = 'http://www.w3.org/2005/08/addressing/anonymous';
const NONE = 'http://www.w3.org/2005/08/addressing/none';

function securityError(message: string, subcode: string, problem: string): MessageError {
  return new MessageError(message, 'security', {
    subcodes: [clark({ ns: NS.wsse, local: subcode })],
    problems: [problem],
  });
}

// The message's WS-Security header meant for the receiver, if it has one.
function securityHeader(message: SoapMessage): XmlElement | undefined {
  const headers = message.headers.filter(
    (header) => header.ns === NS.wsse && header.local === 'Security' && isForUs(header, message.version),
  );
  if (headers.length > 1) {
    throw securityError(
      'The message has more than one WS-Security header for the receiver',
      'InvalidSecurity',
      'wsse:Security: is given more than once for the receiver',
    );
  }
  return headers[0];
}

// The message's WS-Security header, added if it has none, marked mustUnderstand.
function ensureSecurityHeader(message: SoapMessage): XmlElement {
  const found = message.headers.find((header) => header.ns === NS.wsse && header.local === 'Security');
  if (found !== undefined) {
    return found;
  }
  const header = xmlElement(WSSE_SECURITY, { prefix: 'wsse' });
  header.attributes.push(
    xmlAttribute(
      { ns: envelopeNamespace(message.version), local: 'mustUnderstand' },
      message.version === '1.1' ? '1' : 'true',
      'soap',
    ),
  );
  message.headers.push(header);
  return header;
}

/**
 * The WS-Security header itself: it understands it, and, on the way in,
 * refuses one that holds a signature, encryption or a binary security
 * token, which aren't supported yet (#265), so that a client that signs never
 * believes its signature was checked; or, as the connector does with a
 * response, reads past them.
 */
export class SecurityHeaderProcessor implements IEnvelopeProcessor {
  constructor(private readonly options: { readonly refuseUnsupported: boolean }) {}

  understands(header: XmlElement): boolean {
    return header.ns === NS.wsse && header.local === 'Security';
  }

  receive(message: SoapMessage): void {
    const header = securityHeader(message);
    if (header === undefined || !this.options.refuseUnsupported) {
      return;
    }
    for (const child of childElements(header)) {
      const unsupported =
        (child.ns === DSIG && child.local === 'Signature') ||
        (child.ns === XENC &&
          (child.local === 'EncryptedKey' || child.local === 'EncryptedData' || child.local === 'ReferenceList')) ||
        (child.ns === NS.wsse && child.local === 'BinarySecurityToken');
      if (unsupported) {
        throw securityError(
          `The WS-Security header holds ${child.local}, which isn't supported yet`,
          'UnsupportedSecurityToken',
          `wsse:Security/${child.local}: isn't supported`,
        );
      }
    }
  }

  send(): void {
    // The processors of its contents add it.
  }
}

/** What a timestamp is checked and written with. */
export type TimestampOptions = {
  /** Milliseconds a timestamp written expires after; none is written without it. */
  readonly ttl?: number | undefined;
  /** Milliseconds a timestamp read may be off from the clock, 300000 by default. */
  readonly clockSkew?: number | undefined;
  /** The clock, in milliseconds since 1970, `Date.now` by default. */
  readonly now?: (() => number) | undefined;
};

/**
 * WS-Security's timestamp: on the way in, it reads it, and refuses one that
 * expired more than `clockSkew` ago, or is created more than `clockSkew`
 * from now, with `wsse:MessageExpired`; on the way out, with a `ttl`, it
 * writes one, created now.
 */
export class TimestampProcessor implements IEnvelopeProcessor {
  private readonly clockSkew: number;
  private readonly now: () => number;

  constructor(private readonly options: TimestampOptions = {}) {
    this.clockSkew = options.clockSkew ?? 300_000;
    this.now = options.now ?? Date.now;
  }

  understands(): boolean {
    return false;
  }

  receive(message: SoapMessage): void {
    const header = securityHeader(message);
    const timestamp = header === undefined ? undefined : childElement(header, { ns: NS.wsu, local: 'Timestamp' });
    if (timestamp === undefined) {
      return;
    }
    const created = childElement(timestamp, { ns: NS.wsu, local: 'Created' });
    const expires = childElement(timestamp, { ns: NS.wsu, local: 'Expires' });
    const info: TimestampInfo = {
      created: created === undefined ? null : textOf(created).trim(),
      expires: expires === undefined ? null : textOf(expires).trim(),
    };
    const now = this.now();
    for (const [name, text] of [
      ['Created', info.created],
      ['Expires', info.expires],
    ] as const) {
      if (text === null) {
        continue;
      }
      const time = parseTime(text);
      if (time === undefined) {
        throw securityError(
          `The WS-Security timestamp's ${name} isn't a time`,
          'InvalidSecurity',
          `wsse:Security/wsu:Timestamp/wsu:${name}: isn't a dateTime`,
        );
      }
      const expired = name === 'Created' ? time > now + this.clockSkew : time < now - this.clockSkew;
      if (expired) {
        throw securityError(
          'The message has expired',
          'MessageExpired',
          `wsse:Security/wsu:Timestamp/wsu:${name}: is ${name === 'Created' ? 'in the future' : 'past'}, beyond the clock skew allowed`,
        );
      }
    }
    message.security.timestamp = info;
  }

  send(message: SoapMessage): void {
    if (this.options.ttl === undefined) {
      return;
    }
    const now = this.now();
    const timestamp = xmlElement({ ns: NS.wsu, local: 'Timestamp' }, { prefix: 'wsu' });
    timestamp.attributes.push(xmlAttribute({ ns: NS.wsu, local: 'Id' }, `TS-${randomUUID()}`, 'wsu'));
    timestamp.children.push(
      xmlElement({ ns: NS.wsu, local: 'Created' }, { prefix: 'wsu', children: [xmlText(isoTime(now))] }),
      xmlElement(
        { ns: NS.wsu, local: 'Expires' },
        { prefix: 'wsu', children: [xmlText(isoTime(now + this.options.ttl))] },
      ),
    );
    ensureSecurityHeader(message).children.unshift(timestamp);
  }
}

function parseTime(text: string): number | undefined {
  if (!readSimple(builtinType('dateTime'), text, () => undefined).ok) {
    return undefined;
  }
  // A time without a zone is UTC, as WS-Security's are.
  const time = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(time) ? undefined : time;
}

function isoTime(time: number): string {
  return new Date(time).toISOString();
}

/** What a username token is written with. */
export type UsernameTokenOptions = {
  readonly username: string;
  readonly password: string;
  /** `text`, the default, sends the password, which only TLS protects; `digest` its digest with a nonce and the time. */
  readonly passwordType?: 'text' | 'digest' | undefined;
  /** The clock, in milliseconds since 1970, `Date.now` by default. */
  readonly now?: (() => number) | undefined;
};

/**
 * The digest of a password, as WS-Security's username token profile says:
 * Base64 of the SHA-1 of the nonce's bytes, the time created, and the
 * password.
 */
export function passwordDigest(nonce: string, created: string, password: string): string {
  return createHash('sha1')
    .update(Buffer.from(nonce, 'base64'))
    .update(created, 'utf8')
    .update(password, 'utf8')
    .digest('base64');
}

/**
 * WS-Security's username token: on the way in, it reads one, with the
 * password as it came; on the way out, given a username and password, it
 * writes one, with the password as text, or its digest, with a fresh nonce
 * and time.
 */
export class UsernameTokenProcessor implements IEnvelopeProcessor {
  constructor(private readonly options?: UsernameTokenOptions) {}

  understands(): boolean {
    return false;
  }

  receive(message: SoapMessage): void {
    const header = securityHeader(message);
    const token = header === undefined ? undefined : childElement(header, { ns: NS.wsse, local: 'UsernameToken' });
    if (token === undefined) {
      return;
    }
    const username = childElement(token, { ns: NS.wsse, local: 'Username' });
    if (username === undefined) {
      throw securityError(
        'The username token has no username',
        'InvalidSecurityToken',
        'wsse:Security/wsse:UsernameToken/wsse:Username: is required, and missing',
      );
    }
    const password = childElement(token, { ns: NS.wsse, local: 'Password' });
    const type = password === undefined ? undefined : attributeOf(password, 'Type');
    if (type !== undefined && type !== PASSWORD_TEXT && type !== PASSWORD_DIGEST) {
      throw securityError(
        "The username token has a password of a type that isn't supported",
        'UnsupportedSecurityToken',
        'wsse:Security/wsse:UsernameToken/wsse:Password/@Type: is neither PasswordText nor PasswordDigest',
      );
    }
    const nonce = childElement(token, { ns: NS.wsse, local: 'Nonce' });
    const created = childElement(token, { ns: NS.wsu, local: 'Created' });
    message.security.usernameToken = {
      username: textOf(username).trim(),
      password: password === undefined ? '' : textOf(password),
      passwordType: type === PASSWORD_DIGEST ? 'digest' : 'text',
      nonce: nonce === undefined ? null : textOf(nonce).trim(),
      created: created === undefined ? null : textOf(created).trim(),
    };
  }

  send(message: SoapMessage): void {
    if (this.options === undefined) {
      return;
    }
    const { username, password } = this.options;
    const digest = this.options.passwordType === 'digest';
    const wsse = (local: string, children: XmlElement['children'] = []): XmlElement =>
      xmlElement({ ns: NS.wsse, local }, { prefix: 'wsse', children });
    const token = wsse('UsernameToken', [wsse('Username', [xmlText(username)])]);
    token.attributes.push(xmlAttribute({ ns: NS.wsu, local: 'Id' }, `UsernameToken-${randomUUID()}`, 'wsu'));
    if (digest) {
      const nonce = randomBytes(16).toString('base64');
      const created = isoTime((this.options.now ?? Date.now)());
      const passwordElement = wsse('Password', [xmlText(passwordDigest(nonce, created, password))]);
      passwordElement.attributes.push(xmlAttribute({ ns: '', local: 'Type' }, PASSWORD_DIGEST));
      const nonceElement = wsse('Nonce', [xmlText(nonce)]);
      nonceElement.attributes.push(xmlAttribute({ ns: '', local: 'EncodingType' }, BASE64_BINARY));
      token.children.push(
        passwordElement,
        nonceElement,
        xmlElement({ ns: NS.wsu, local: 'Created' }, { prefix: 'wsu', children: [xmlText(created)] }),
      );
    } else {
      const passwordElement = wsse('Password', [xmlText(password)]);
      passwordElement.attributes.push(xmlAttribute({ ns: '', local: 'Type' }, PASSWORD_TEXT));
      token.children.push(passwordElement);
    }
    ensureSecurityHeader(message).children.push(token);
  }
}

const ADDRESSING_HEADERS = ['Action', 'MessageID', 'To', 'From', 'ReplyTo', 'FaultTo', 'RelatesTo'];

/**
 * WS-Addressing 1.0. On the way in, it reads a message's headers into
 * `addressing`, and the server's refuses a `ReplyTo` or `FaultTo` that isn't
 * anonymous, since it answers only on the call's own connection. On the way
 * out, the client's writes a call's `Action`, `MessageID`, `To` and an
 * anonymous `ReplyTo`; the server's writes an answer's `Action` and
 * `RelatesTo` when the call it answers had WS-Addressing.
 */
export class AddressingProcessor implements IEnvelopeProcessor {
  constructor(private readonly side: 'client' | 'server') {}

  understands(header: XmlElement): boolean {
    return header.ns === NS.wsa && ADDRESSING_HEADERS.includes(header.local);
  }

  receive(message: SoapMessage): void {
    const headers = message.headers.filter((header) => this.understands(header) && isForUs(header, message.version));
    if (headers.length === 0) {
      return;
    }
    const text = (local: string): string | null => {
      const found = headers.filter((header) => header.local === local);
      if (found.length > 1) {
        throw new MessageError(`The message has more than one wsa:${local}`, 'addressing', {
          subcodes: [clark({ ns: NS.wsa, local: 'InvalidAddressingHeader' })],
          problems: [`wsa:${local}: is given more than once`],
        });
      }
      const [header] = found;
      if (header === undefined) {
        return null;
      }
      const address = childElement(header, { ns: NS.wsa, local: 'Address' });
      return textOf(address ?? header).trim();
    };
    const addressing: AddressingInfo = {
      action: text('Action'),
      messageId: text('MessageID'),
      to: text('To'),
      from: text('From'),
      replyTo: text('ReplyTo'),
      relatesTo: text('RelatesTo'),
    };
    if (this.side === 'server') {
      if (addressing.action === null) {
        throw new MessageError('The message has WS-Addressing headers without wsa:Action', 'addressing', {
          subcodes: [clark({ ns: NS.wsa, local: 'MessageAddressingHeaderRequired' })],
          problems: ['wsa:Action: is required, and missing'],
        });
      }
      const faultTo = text('FaultTo');
      for (const [local, address] of [
        ['ReplyTo', addressing.replyTo],
        ['FaultTo', faultTo],
      ] as const) {
        if (address !== null && address !== ANONYMOUS && address !== NONE) {
          throw new MessageError(`The message's wsa:${local} isn't anonymous`, 'addressing', {
            subcodes: [clark({ ns: NS.wsa, local: 'OnlyAnonymousAddressSupported' })],
            problems: [`wsa:${local}: isn't anonymous, and only anonymous addresses are supported`],
          });
        }
      }
    }
    message.addressing = addressing;
  }

  send(message: SoapMessage): void {
    const header = (local: string, value: string, understand: boolean): void => {
      const element = xmlElement({ ns: NS.wsa, local }, { prefix: 'wsa' });
      if (local === 'ReplyTo') {
        element.children.push(
          xmlElement({ ns: NS.wsa, local: 'Address' }, { prefix: 'wsa', children: [xmlText(value)] }),
        );
      } else {
        element.children.push(xmlText(value));
      }
      if (understand) {
        element.attributes.push(
          xmlAttribute(
            { ns: envelopeNamespace(message.version), local: 'mustUnderstand' },
            message.version === '1.1' ? '1' : 'true',
            'soap',
          ),
        );
      }
      message.headers.push(element);
    };
    if (this.side === 'client') {
      header('Action', message.action, true);
      header('MessageID', `urn:uuid:${randomUUID()}`, false);
      if (message.to !== undefined) {
        header('To', message.to, true);
      }
      header('ReplyTo', ANONYMOUS, false);
      return;
    }
    const request = message.request;
    if (request === null || request === undefined) {
      return;
    }
    header('Action', message.action, true);
    if (request.messageId !== null) {
      header('RelatesTo', request.messageId, false);
    }
  }
}
