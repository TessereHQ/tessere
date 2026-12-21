// The server a SOAP listener runs on: it reads a call over HTTP, checks
// its envelope, headers and message, dispatches it to its operation, hands
// it to a handler, and writes its answer or fault (the proposal's sections
// 5 to 9). It knows nothing of routes or workflows.
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { bodyCodecOf, codecFor, parseMediaType, readHeaders, writeHeaders } from './Codecs';
import type { IMessageCodec } from './Codecs';
import {
  checkMustUnderstand,
  faultStatus,
  isStandardCode,
  MessageError,
  normalizeCode,
  notUnderstoodHeaders,
  readEnvelope,
  upgradeHeader,
  writeEnvelope,
  writeFault,
} from './Envelope';
import type { RejectReason, SoapFault } from './Envelope';
import { XmlError } from './Errors';
import { clark, NS } from './Names';
import {
  AddressingProcessor,
  receive,
  SecurityHeaderProcessor,
  send,
  soapMessage,
  TimestampProcessor,
  understood,
  UsernameTokenProcessor,
} from './Processors';
import type { AddressingInfo, IEnvelopeProcessor, SecurityInfo } from './Processors';
import { Prefixes, XmlType } from './Values';
import { dispatch } from './Wsdl';
import type { Contract, ContractDocument, Endpoint, Operation, SoapVersion } from './Wsdl';
import { attributeOf, readXml, readXmlFragment, writeXml } from './Xml';
import type { XmlElement, XmlNode } from './Xml';

/** The certificate a client showed over TLS. */
export type ClientCertificate = {
  readonly subject: Readonly<Record<string, string | readonly string[]>>;
  readonly issuer: Readonly<Record<string, string | readonly string[]>>;
  readonly serialNumber: string;
  readonly fingerprint256: string;
  readonly validFrom: string;
  readonly validTo: string;
};

/** An HTTP request, as the server reads one, or as a test describes one. */
export type HttpRequest = {
  readonly method: string;
  /** Its path and query, such as `/orders?wsdl`. */
  readonly url: string;
  /** Its headers, by lower-case name. */
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly body: Uint8Array;
  /** Whether it came over TLS, and the client's certificate, if it showed one. */
  readonly tls: { readonly certificate: ClientCertificate | null } | null;
  /** Aborted when the client goes away before it is answered. */
  readonly signal?: AbortSignal | undefined;
  /**
   * When it arrived, in milliseconds since the epoch on the performance
   * clock, `performance.timeOrigin + performance.now()`, as a span's start
   * is: now if not given.
   */
  readonly arrivedAt?: number | undefined;
};

/** An HTTP answer. */
export type HttpAnswer = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
};

/** A call, its message read, for the handler of its operation. */
export type SoapCall = {
  readonly endpoint: Endpoint;
  readonly operation: Operation;
  readonly version: SoapVersion;
  readonly action: string;
  /** The request message, as a value. */
  readonly request: unknown;
  /** Its SOAP header blocks, by local name, but WS-Security's and WS-Addressing's. */
  readonly headers: Readonly<Record<string, unknown>>;
  /** Its HTTP headers, by lower-case name: a text, or a list for one given more than once. */
  readonly httpHeaders: Readonly<Record<string, string | readonly string[]>>;
  readonly security: SecurityInfo;
  readonly addressing: AddressingInfo | null;
  readonly client: { readonly certificate: ClientCertificate | null } | null;
  /** Aborted when the client goes away before it is answered. */
  readonly signal: AbortSignal;
  /** When it arrived, on the performance clock, as the request says. */
  readonly arrivedAt: number;
};

/** A fault of an answer, as a script gives one (the proposal's section 6). */
export type FaultReply = {
  /** One of the operation's faults, whose `detail` is a value of its element. */
  readonly name?: string | undefined;
  /** `Sender`, `Receiver`, the default, SOAP 1.1's `Client` and `Server`, or `{namespace}local`. */
  readonly code?: string | undefined;
  /** Each `{namespace}local`, or a local name in the service's namespace. */
  readonly subcodes?: readonly string[] | undefined;
  /** The reason; required without `name`, whose name it is by default. */
  readonly reason?: string | undefined;
  readonly lang?: string | undefined;
  readonly role?: string | undefined;
  readonly node?: string | undefined;
  /** With `name`, a value of its element; else XML, a text. */
  readonly detail?: unknown;
};

/** An answer, as a handler gives one: a message, or a fault. */
export type SoapReply = {
  readonly status?: number | undefined;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, unknown>> | undefined;
  readonly httpHeaders?: Readonly<Record<string, string>> | undefined;
  readonly fault?: FaultReply | undefined;
  /** Whatever the handler keeps with the answer, given back with its outcome. */
  readonly meta?: unknown;
};

/** A call refused before its operation answers it, which a handler may answer with a fault of its own. */
export type SoapRejection = {
  readonly reason: RejectReason;
  readonly code: 'Sender' | 'VersionMismatch' | 'MustUnderstand';
  readonly subcodes: readonly string[];
  /** The reason of the server's own fault, which names only what went wrong. */
  readonly message: string;
  /** What was wrong, each naming where, never a value. */
  readonly problems: readonly string[];
  readonly version: SoapVersion;
  /** The endpoint and the operation, once they are known. */
  readonly endpoint: Endpoint | undefined;
  readonly operation: Operation | undefined;
  /** Its action, as far as it was read: `''` without one. */
  readonly action: string;
  readonly httpHeaders: Readonly<Record<string, string | readonly string[]>>;
  readonly client: { readonly certificate: ClientCertificate | null } | null;
  /** When it arrived, on the performance clock, as the request says. */
  readonly arrivedAt: number;
};

/**
 * A reply as the server writes it: its HTTP status, its fault's code, and
 * what of it doesn't fit, for which the plain `Receiver` fault is answered.
 */
export type WrittenReply = {
  readonly status: number;
  /** The fault's code, by SOAP 1.2's names, or `{namespace}local`, for a fault. */
  readonly fault: string | undefined;
  /** What doesn't fit, each with its path; none for a reply that is answered as it is. */
  readonly problems: readonly string[];
};

/** How each request ended, for the listener's events. */
export type ServerOutcome =
  | {
      readonly kind: 'completed';
      readonly call: SoapCall;
      readonly reply: SoapReply;
      readonly status: number;
      readonly fault: string | undefined;
      readonly duration: number;
    }
  | {
      readonly kind: 'rejected';
      readonly reason: RejectReason;
      readonly problems: readonly string[];
      readonly operation: string | undefined;
      readonly status: number;
      readonly replaced: SoapReply | undefined;
      /** What its handler was given, for a call refused once it is read as a SOAP request. */
      readonly rejection: SoapRejection | undefined;
      readonly duration: number;
    }
  | { readonly kind: 'unmatched'; readonly path: string; readonly status: number; readonly duration: number }
  | {
      readonly kind: 'failed';
      readonly call: SoapCall | undefined;
      /** For a refused call whose handler's fault failed, or doesn't fit. */
      readonly rejection: SoapRejection | undefined;
      readonly reply: SoapReply | undefined;
      readonly reason: 'response' | 'internal';
      readonly problems: readonly string[];
      readonly error: unknown;
      readonly status: number;
      readonly duration: number;
    }
  | { readonly kind: 'cancelled'; readonly call: SoapCall; readonly duration: number }
  | { readonly kind: 'wsdl'; readonly document: string; readonly status: number; readonly duration: number };

/**
 * What answers the calls of a server. It may check its answer with the
 * server's `write`, which the server then sends as written.
 */
export interface ISoapHandler {
  /** Answers a call, its message read and checked. */
  call(call: SoapCall): Promise<SoapReply>;
  /**
   * Gives a fault in place of the server's own for a call it refuses once it
   * is read as a SOAP request, or undefined to keep the server's.
   */
  replace?(rejection: SoapRejection): Promise<SoapReply | undefined>;
}

/** The TLS a server serves with, in PEM. */
export type ServerTlsSettings = {
  readonly tlsCert?: string | undefined;
  readonly tlsKey?: string | undefined;
  readonly tlsCa?: string | undefined;
  readonly requireClientCert?: boolean | undefined;
};

export type SoapServerOptions = {
  /** Names the server in errors, such as `SoapListener(orders)`. */
  readonly what: string;
  readonly contract: Contract;
  /** The endpoints it serves, by default the service's every one. */
  readonly endpoints?: readonly Endpoint[] | undefined;
  /** The path to serve every endpoint at, in place of the paths of their addresses. */
  readonly path?: string | undefined;
  readonly host?: string | undefined;
  readonly port: number;
  readonly tls?: ServerTlsSettings | undefined;
  /** The largest body it reads, 4 MiB by default. */
  readonly maxBodySize?: number | undefined;
  /** How deep a message may nest elements, 64 by default. */
  readonly maxDepth?: number | undefined;
  readonly publishWsdl?: boolean | undefined;
  readonly publicUrl?: string | undefined;
  /** Milliseconds calls in progress get to finish when it stops, 10000 by default. */
  readonly drainTimeout?: number | undefined;
  /** Milliseconds a WS-Security timestamp may be off from the clock, 300000 by default. */
  readonly clockSkew?: number | undefined;
  /** The processors of a call's header blocks, in order, by default WS-Security's and WS-Addressing's. */
  readonly processors?: (() => IEnvelopeProcessor[]) | undefined;
  readonly now?: (() => number) | undefined;
  readonly handler: ISoapHandler;
  readonly observer?: ((outcome: ServerOutcome) => void) | undefined;
  /** Told how many connections it cut off when calls outlast the drain timeout. */
  readonly onCutOff?: ((connections: number) => void) | undefined;
};

export const DEFAULT_SERVER_MAX_BODY_SIZE = 4 * 1024 * 1024;
const DEFAULT_DRAIN_TIMEOUT = 10_000;

/**
 * Checks a server's TLS settings: `tlsCert` and `tlsKey` together;
 * `tlsCa` and `requireClientCert` with them; `requireClientCert` with `tlsCa`.
 *
 * @throws Error naming what is wrong, prefixed with `what`.
 */
export function checkServerTls(tls: ServerTlsSettings | undefined, what: string): void {
  const { tlsCert, tlsKey, tlsCa, requireClientCert } = tls ?? {};
  if ((tlsCert === undefined) !== (tlsKey === undefined)) {
    throw new Error(`${what}: tlsCert and tlsKey go together, to serve TLS`);
  }
  if (tlsCert === undefined && (tlsCa !== undefined || requireClientCert === true)) {
    throw new Error(`${what}: tlsCa and requireClientCert need tlsCert and tlsKey, since client certificates need TLS`);
  }
  if (requireClientCert === true && tlsCa === undefined) {
    throw new Error(`${what}: requireClientCert needs tlsCa, the authority whose client certificates it takes`);
  }
}

const TEXT_TYPE = 'text/plain; charset=utf-8';

// What a reply is written for: a call, with its codec and its processors, or
// a rejection, with its codec and the header blocks its fault carries.
type Target =
  | { readonly kind: 'call'; readonly codec: IMessageCodec; readonly processors: IEnvelopeProcessor[] }
  | { readonly kind: 'rejection'; readonly codec: IMessageCodec; readonly extra: readonly XmlElement[] };

type Written = {
  readonly answer: HttpAnswer;
  readonly problems: readonly string[];
  readonly fault: string | undefined;
};
const RECEIVER_REASON = 'The request could not be answered';

/**
 * A SOAP server of a contract's endpoints. `handle` answers one request,
 * without listening, as a test or an injected event does; `start` listens on
 * HTTP or HTTPS, and `stop` drains.
 */
export class SoapServer {
  private readonly endpoints: readonly Endpoint[];
  private readonly maxBodySize: number;
  private server: HttpServer | undefined;
  private readonly sockets = new Set<Socket>();
  // How many calls each connection has in progress, by the socket HTTP reads
  // them from: over HTTPS, the TLS socket, once its handshake is done.
  private readonly connections = new Map<Socket, number>();
  // The calls in progress over HTTP, aborted when their connections are cut off.
  private readonly calls = new Set<AbortController>();
  private stopping = false;
  private boundPort: number | undefined;
  // The calls and rejections it has given a handler, and the replies written for them.
  private readonly targets = new WeakMap<SoapCall | SoapRejection, Target>();
  private readonly writes = new WeakMap<SoapReply, { target: SoapCall | SoapRejection; written: Written }>();

  /**
   * @throws Error if its TLS settings, or its endpoints' paths, don't fit.
   */
  constructor(private readonly options: SoapServerOptions) {
    checkServerTls(options.tls, options.what);
    this.endpoints = options.endpoints ?? options.contract.service.endpoints;
    this.maxBodySize = options.maxBodySize ?? DEFAULT_SERVER_MAX_BODY_SIZE;
    const byPath = new Map<string, Endpoint>();
    for (const endpoint of this.endpoints) {
      const key = `${this.pathOf(endpoint)} ${endpoint.version}`;
      const other = byPath.get(key);
      if (other !== undefined && clark(other.portType) !== clark(endpoint.portType)) {
        throw new Error(
          `${options.what}: the endpoints ${other.name} and ${endpoint.name} are both of SOAP ${endpoint.version} at ${this.pathOf(endpoint)}, with different port types`,
        );
      }
      if (other === undefined) {
        byPath.set(key, endpoint);
      }
    }
  }

  /** The port it listens on, once started. */
  get port(): number | undefined {
    return this.boundPort;
  }

  private pathOf(endpoint: Endpoint): string {
    return this.options.path ?? endpoint.path;
  }

  private processors(): IEnvelopeProcessor[] {
    return (
      this.options.processors?.() ?? [
        new SecurityHeaderProcessor({ refuseUnsupported: true }),
        new TimestampProcessor({ clockSkew: this.options.clockSkew, now: this.options.now }),
        new UsernameTokenProcessor(),
        new AddressingProcessor('server'),
      ]
    );
  }

  private observe(outcome: ServerOutcome): void {
    this.options.observer?.(outcome);
  }

  /**
   * Writes a handler's reply to a call or a rejection it was given, as it
   * will be answered, and says how: so that a handler checks its reply
   * before it gives it. The server answers with what it wrote.
   *
   * @throws Error if the call or the rejection isn't one the server gave.
   */
  write(reply: SoapReply, target: SoapCall | SoapRejection): WrittenReply {
    const { answer, fault, problems } = this.written(reply, target);
    return { status: answer.status, fault, problems };
  }

  private written(reply: SoapReply, target: SoapCall | SoapRejection): Written {
    const cached = this.writes.get(reply);
    if (cached?.target === target) {
      return cached.written;
    }
    const known = this.targets.get(target);
    if (known === undefined) {
      throw new Error(`${this.options.what}: the call isn't one it gave a handler`);
    }
    const written =
      known.kind === 'call'
        ? this.writeReply(reply, target as SoapCall, known.codec, known.processors)
        : this.writeRejection(reply, target as SoapRejection, known.codec, known.extra);
    this.writes.set(reply, { target, written });
    return written;
  }

  /** Answers one request, as though it came over HTTP. */
  async handle(request: HttpRequest): Promise<HttpAnswer> {
    const started = performance.now();
    const arrivedAt = request.arrivedAt ?? performance.timeOrigin + performance.now();
    const duration = (): number => Math.round(performance.now() - started);
    const [rawPath = '/', query = ''] = request.url.split('?', 2);
    const path = decodePath(rawPath);
    const served = this.endpoints.filter((endpoint) => this.pathOf(endpoint) === path);
    if (served.length === 0) {
      this.observe({ kind: 'unmatched', path, status: 404, duration: duration() });
      return textAnswer(404, 'Not Found');
    }
    const method = request.method.toUpperCase();
    if (method === 'GET' && this.options.publishWsdl === true) {
      return this.publish(request, path, query, served, duration);
    }
    if (method !== 'POST') {
      const allow = this.options.publishWsdl === true ? 'GET, POST' : 'POST';
      this.observe(rejectedOutcome('method', [`${method} isn't a method it takes`], 405, duration()));
      return textAnswer(405, 'Method Not Allowed', { allow });
    }
    if (request.body.byteLength > this.maxBodySize) {
      this.observe(
        rejectedOutcome('size', [`the body is larger than ${String(this.maxBodySize)} bytes`], 413, duration()),
      );
      return textAnswer(413, 'Payload Too Large');
    }
    const contentType = header(request.headers, 'content-type');
    const mediaType = parseMediaType(contentType);
    const codec = codecFor(mediaType);
    if (codec === 'mtom' || codec === 'unknown' || !served.some((endpoint) => endpoint.version === codec.version)) {
      const problem =
        codec === 'mtom'
          ? "multipart/related, of MTOM or SOAP with Attachments, isn't supported yet"
          : `${mediaType?.type ?? 'no media type'} isn't that of a version served at ${path}`;
      this.observe(rejectedOutcome('media-type', [problem], 415, duration()));
      return textAnswer(415, 'Unsupported Media Type');
    }
    const httpHeaders = readHttpHeaders(request.headers);
    const httpAction = codec.actionOf(mediaType ?? { type: '', parameters: {} }, header(request.headers, 'soapaction'));
    let action = httpAction;
    let endpoint: Endpoint | undefined;
    let operation: Operation | undefined;
    try {
      let document;
      try {
        document = readXml(request.body, { maxDepth: this.options.maxDepth, contentType });
      } catch (error) {
        if (error instanceof XmlError) {
          throw new MessageError(`The request isn't XML that is taken`, 'xml', { problems: [error.message] });
        }
        throw error;
      }
      const envelope = readEnvelope(document);
      endpoint = served.find((candidate) => candidate.version === envelope.version);
      if (envelope.version !== codec.version || endpoint === undefined) {
        throw new MessageError(`The envelope's version isn't that of its media type`, 'version', {
          code: 'VersionMismatch',
          problems: [`the envelope is SOAP ${envelope.version}, and its media type SOAP ${codec.version}'s`],
        });
      }
      const target = endpoint;
      const processors = this.processors();
      checkMustUnderstand(
        envelope,
        (block) =>
          understood(processors, block) ||
          target.operations.some((candidate) =>
            candidate.input.headers.some(
              (part) => part.element.name.ns === block.ns && part.element.name.local === block.local,
            ),
          ),
      );
      const message = soapMessage(envelope.version, [...envelope.headers]);
      receive(processors, message);
      const addressed = message.addressing?.action ?? null;
      action = addressed ?? httpAction;
      if (addressed !== null && httpAction !== '' && httpAction !== addressed) {
        throw new MessageError(`The request's actions differ`, 'action', {
          subcodes: [clark({ ns: NS.wsa, local: 'ActionMismatch' })],
          problems: [`its wsa:Action isn't the action of its HTTP request`],
        });
      }
      const [first] = envelope.body;
      const found = dispatch(target, first === undefined ? undefined : { ns: first.ns, local: first.local }, action);
      if ('problem' in found) {
        throw new MessageError(
          found.problem === 'operation'
            ? `The request names no operation of the endpoint`
            : `The request's action names another operation`,
          found.problem,
          {
            problems: [
              found.problem === 'operation'
                ? `Body/${first?.local ?? ''}: isn't the element of an operation of ${target.name}`
                : `the action "${action}" isn't that of the operation of Body/${first?.local ?? ''}`,
            ],
          },
        );
      }
      operation = found.operation;
      const schemas = this.options.contract.schemas;
      const headers = readHeaders(envelope.headers, operation.input, schemas, { strict: true });
      if (headers.problems.length > 0) {
        throw new MessageError(`A request header doesn't fit the operation`, 'header', { problems: headers.problems });
      }
      const body = bodyCodecOf(operation, schemas).read(envelope.body, operation, 'input', { strict: true });
      if (body.problems.length > 0) {
        throw new MessageError(`The request message doesn't fit the operation`, 'message', { problems: body.problems });
      }
      const call: SoapCall = {
        endpoint: target,
        operation,
        version: envelope.version,
        action,
        request: body.value,
        headers: headers.value as Record<string, unknown>,
        httpHeaders,
        security: message.security,
        addressing: message.addressing,
        client: request.tls,
        signal: request.signal ?? new AbortController().signal,
        arrivedAt,
      };
      this.targets.set(call, { kind: 'call', codec, processors });
      return await this.answer(call, codec, processors, duration);
    } catch (error) {
      if (!(error instanceof MessageError)) {
        this.observe({
          kind: 'failed',
          call: undefined,
          rejection: undefined,
          reply: undefined,
          reason: 'internal',
          problems: [],
          error,
          status: faultStatus(codec.version, 'Receiver'),
          duration: duration(),
        });
        return this.faultAnswer(codec, receiverFault(), [], undefined);
      }
      return this.reject(error, codec, {
        endpoint,
        operation,
        action,
        httpHeaders,
        client: request.tls,
        arrivedAt,
        duration,
      });
    }
  }

  // Answers a call with what its handler gives.
  private async answer(
    call: SoapCall,
    codec: IMessageCodec,
    processors: IEnvelopeProcessor[],
    duration: () => number,
  ): Promise<HttpAnswer> {
    let reply: SoapReply;
    try {
      reply = await this.options.handler.call(call);
    } catch (error) {
      const status = faultStatus(call.version, 'Receiver');
      if (call.signal.aborted) {
        this.observe({ kind: 'cancelled', call, duration: duration() });
      } else {
        this.observe({
          kind: 'failed',
          call,
          rejection: undefined,
          reply: undefined,
          reason: 'internal',
          problems: [],
          error,
          status,
          duration: duration(),
        });
      }
      return this.faultAnswer(codec, receiverFault(), processors, call);
    }
    const written = this.written(reply, call);
    if (call.signal.aborted) {
      this.observe({ kind: 'cancelled', call, duration: duration() });
      return written.answer;
    }
    if (written.problems.length > 0) {
      this.observe({
        kind: 'failed',
        call,
        rejection: undefined,
        reply,
        reason: 'response',
        problems: written.problems,
        error: undefined,
        status: written.answer.status,
        duration: duration(),
      });
    } else {
      this.observe({
        kind: 'completed',
        call,
        reply,
        status: written.answer.status,
        fault: written.fault,
        duration: duration(),
      });
    }
    return written.answer;
  }

  // Writes a handler's answer, or, when it doesn't fit, the plain Receiver fault, with what didn't.
  private writeReply(
    reply: SoapReply,
    call: SoapCall,
    codec: IMessageCodec,
    processors: IEnvelopeProcessor[],
  ): { answer: HttpAnswer; problems: readonly string[]; fault: string | undefined } {
    const schemas = this.options.contract.schemas;
    const operation = call.operation;
    const prefixes = new Prefixes();
    const problems: string[] = httpHeaderProblems(reply.httpHeaders);
    const headers = writeHeaders(reply.headers, operation.output, schemas, { prefixes, path: 'headers' });
    problems.push(...headers.problems);
    if (reply.fault !== undefined) {
      if (reply.body !== undefined) {
        problems.push(`a fault can't be given with a body`);
      }
      const fault = this.faultOf(reply.fault, operation, prefixes, problems);
      if (problems.length > 0 || fault === undefined) {
        return { answer: this.faultAnswer(codec, receiverFault(), processors, call), problems, fault: undefined };
      }
      const action = operation.faults.find((known) => known.name === reply.fault?.name)?.action ?? `${NS.wsa}/fault`;
      return {
        answer: this.faultAnswer(codec, fault, processors, call, headers.elements, action, reply),
        problems,
        fault: normalizeCode(fault.code),
      };
    }
    if (operation.oneWay) {
      if (reply.body !== undefined) {
        problems.push(`a one-way operation's answer has no body`);
        return { answer: this.faultAnswer(codec, receiverFault(), processors, call), problems, fault: undefined };
      }
      return {
        answer: { status: reply.status ?? 202, headers: scriptHeaders(reply.httpHeaders), body: new Uint8Array() },
        problems,
        fault: undefined,
      };
    }
    const body = bodyCodecOf(operation, schemas).write(reply.body, operation, 'output', { prefixes });
    problems.push(...body.problems);
    if (problems.length > 0) {
      return { answer: this.faultAnswer(codec, receiverFault(), processors, call), problems, fault: undefined };
    }
    const message = soapMessage(call.version, [...headers.elements], {
      action: operation.output?.action ?? '',
      request: call.addressing,
    });
    send(processors, message);
    const bytes = encode(writeEnvelope(call.version, message.headers, body.elements));
    return {
      answer: {
        status: reply.status ?? 200,
        headers: { ...scriptHeaders(reply.httpHeaders), ...codec.headersOf('', false) },
        body: bytes,
      },
      problems,
      fault: undefined,
    };
  }

  // A script's fault as SOAP's, or undefined, with what doesn't fit among the problems.
  private faultOf(
    reply: FaultReply,
    operation: Operation | undefined,
    prefixes: Prefixes,
    problems: string[],
  ): SoapFault | undefined {
    const tns = this.options.contract.service.name.ns;
    const code = normalizeCode(reply.code ?? 'Receiver');
    if (!isStandardCode(code) && !code.startsWith('{')) {
      problems.push(`fault.code must be Sender, Receiver, Client, Server, or {namespace}local, not "${code}"`);
    }
    let detail: XmlElement[] | undefined;
    if (reply.name !== undefined) {
      const declared = operation?.faults.find((fault) => fault.name === reply.name);
      if (declared === undefined) {
        const faults = operation?.faults.map((fault) => fault.name) ?? [];
        problems.push(
          operation === undefined
            ? `fault.name can't be given for a call refused before its operation is known`
            : `fault.name must name a fault of ${operation.name}${faults.length === 0 ? ', which has none' : `: ${faults.join(', ')}`}`,
        );
        return undefined;
      }
      if (declared.element !== undefined) {
        const written = new XmlType(this.options.contract.schemas, declared.element).write(reply.detail, {
          path: 'fault.detail',
          prefixes,
        });
        problems.push(...written.problems);
        detail = written.element === undefined ? undefined : [written.element];
      }
    } else {
      if (reply.reason === undefined) {
        problems.push(`fault.reason is required without fault.name`);
      }
      if (reply.detail !== undefined && reply.detail !== null) {
        if (typeof reply.detail !== 'string') {
          problems.push(`fault.detail must be XML, a text, without fault.name`);
        } else {
          try {
            detail = readXmlFragment(reply.detail).filter(
              (node: XmlNode): node is XmlElement => node.type === 'element',
            );
          } catch (error) {
            problems.push(
              `fault.detail must be well-formed XML: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }
    return {
      code,
      subcodes: (reply.subcodes ?? []).map((subcode) =>
        subcode.startsWith('{') ? subcode : clark({ ns: tns, local: subcode }),
      ),
      reason: reply.reason ?? reply.name ?? '',
      lang: reply.lang ?? 'en',
      role: reply.role,
      node: reply.node,
      detail,
    };
  }

  private faultAnswer(
    codec: IMessageCodec,
    fault: SoapFault,
    processors: readonly IEnvelopeProcessor[],
    call: SoapCall | undefined,
    headers: readonly XmlElement[] = [],
    action = `${NS.wsa}/fault`,
    reply?: SoapReply,
    extra: readonly XmlElement[] = [],
  ): HttpAnswer {
    const prefixes = new Prefixes();
    const message = soapMessage(codec.version, [...extra, ...headers], { action, request: call?.addressing });
    send(processors, message);
    const bytes = encode(writeEnvelope(codec.version, message.headers, [writeFault(fault, codec.version, prefixes)]));
    return {
      status: reply?.status ?? faultStatus(codec.version, fault.code),
      headers: { ...scriptHeaders(reply?.httpHeaders), ...codec.headersOf('', false) },
      body: bytes,
    };
  }

  // Refuses a call with the server's own fault, or the handler's in its place.
  private async reject(
    error: MessageError,
    codec: IMessageCodec,
    read: {
      readonly endpoint: Endpoint | undefined;
      readonly operation: Operation | undefined;
      readonly action: string;
      readonly httpHeaders: Readonly<Record<string, string | readonly string[]>>;
      readonly client: { readonly certificate: ClientCertificate | null } | null;
      readonly arrivedAt: number;
      readonly duration: () => number;
    },
  ): Promise<HttpAnswer> {
    const { operation, duration } = read;
    const extra: XmlElement[] = [];
    if (error.code === 'VersionMismatch') {
      extra.push(upgradeHeader([...new Set(this.endpoints.map((known) => known.version))]));
    }
    if (error.code === 'MustUnderstand' && codec.version === '1.2') {
      extra.push(...notUnderstoodHeaders(error.notUnderstood));
    }
    const rejection: SoapRejection = {
      reason: error.reason,
      code: error.code,
      subcodes: error.subcodes,
      message: error.message,
      problems: error.problems,
      version: codec.version,
      endpoint: read.endpoint,
      operation,
      action: read.action,
      httpHeaders: read.httpHeaders,
      client: read.client,
      arrivedAt: read.arrivedAt,
    };
    this.targets.set(rejection, { kind: 'rejection', codec, extra });
    let replaced: SoapReply | undefined;
    try {
      replaced = await this.options.handler.replace?.(rejection);
    } catch (failure) {
      this.observe({
        kind: 'failed',
        call: undefined,
        rejection,
        reply: undefined,
        reason: 'internal',
        problems: error.problems,
        error: failure,
        status: faultStatus(codec.version, 'Receiver'),
        duration: duration(),
      });
      return this.faultAnswer(codec, receiverFault(), [], undefined);
    }
    if (replaced !== undefined) {
      const written = this.written(replaced, rejection);
      if (written.problems.length > 0) {
        this.observe({
          kind: 'failed',
          call: undefined,
          rejection,
          reply: replaced,
          reason: 'response',
          problems: written.problems,
          error: undefined,
          status: written.answer.status,
          duration: duration(),
        });
      } else {
        this.observe({
          ...rejectedOutcome(error.reason, error.problems, written.answer.status, duration(), operation?.name),
          replaced,
          rejection,
        });
      }
      return written.answer;
    }
    const own: SoapFault = {
      code: error.code,
      subcodes: error.subcodes,
      reason: error.message,
      lang: 'en',
      role: undefined,
      node: undefined,
      detail: undefined,
    };
    const answer = this.faultAnswer(codec, own, [], undefined, [], `${NS.wsa}/fault`, undefined, extra);
    this.observe({
      ...rejectedOutcome(error.reason, error.problems, answer.status, duration(), operation?.name),
      rejection,
    });
    return answer;
  }

  // Writes a handler's fault for a refused call, with the header blocks the
  // server's own would carry, or, when it doesn't fit, the plain Receiver
  // fault, with what didn't. A refused call is answered with a fault: one
  // that its operation doesn't declare, until its operation is known.
  private writeRejection(
    reply: SoapReply,
    rejection: SoapRejection,
    codec: IMessageCodec,
    extra: readonly XmlElement[],
  ): Written {
    const problems: string[] = httpHeaderProblems(reply.httpHeaders);
    if (reply.fault === undefined) {
      problems.push(`a refused call is answered with a fault`);
    }
    if (reply.body !== undefined) {
      problems.push(`a fault can't be given with a body`);
    }
    if (reply.headers !== undefined && Object.keys(reply.headers).length > 0) {
      problems.push(`a refused call's fault carries no headers`);
    }
    const fault =
      reply.fault === undefined ? undefined : this.faultOf(reply.fault, rejection.operation, new Prefixes(), problems);
    if (fault === undefined || problems.length > 0) {
      return { answer: this.faultAnswer(codec, receiverFault(), [], undefined), problems, fault: undefined };
    }
    return {
      answer: this.faultAnswer(codec, fault, [], undefined, [], `${NS.wsa}/fault`, reply, extra),
      problems,
      fault: normalizeCode(fault.code),
    };
  }

  // Serves the WSDL and its files, with the addresses of the endpoints served and of the files.
  private publish(
    request: HttpRequest,
    path: string,
    query: string,
    served: readonly Endpoint[],
    duration: () => number,
  ): HttpAnswer {
    const match = /^(wsdl|xsd)(?:=(\d+))?$/i.exec(query);
    if (match === null) {
      this.observe(rejectedOutcome('method', [`GET serves only ?wsdl`], 405, duration()));
      return textAnswer(405, 'Method Not Allowed', { allow: 'GET, POST' });
    }
    const kind = (match[1] ?? '').toLowerCase() === 'xsd' ? 'schema' : 'wsdl';
    const index = match[2] === undefined ? (kind === 'wsdl' ? 0 : -1) : Number(match[2]);
    const document = this.options.contract.documents[index];
    if (document?.kind !== kind) {
      this.observe({ kind: 'wsdl', document: query, status: 404, duration: duration() });
      return textAnswer(404, 'Not Found');
    }
    const host = header(request.headers, 'host') ?? 'localhost';
    const base = withoutTrailing(this.options.publicUrl ?? `${request.tls === null ? 'http' : 'https'}://${host}`, '/');
    const rewritten = rewriteDocument(
      document,
      this.options.contract,
      served,
      (endpoint) => `${base}${this.pathOf(endpoint)}`,
      `${base}${path}`,
    );
    this.observe({ kind: 'wsdl', document: query, status: 200, duration: duration() });
    return { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' }, body: encode(rewritten) };
  }

  /**
   * Listens on its port, over HTTPS with its TLS settings, else HTTP.
   *
   * @throws Error if it is already started, or can't listen, naming the address.
   */
  async start(): Promise<void> {
    if (this.server !== undefined) {
      throw new Error(`${this.options.what} is already started`);
    }
    const host = this.options.host ?? '0.0.0.0';
    const tls = this.options.tls;
    const listener = (request: IncomingMessage, response: ServerResponse): void => {
      this.count(request.socket, 1);
      response.on('close', () => {
        this.count(request.socket, -1);
      });
      this.serveHttp(request, response).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500, { 'content-type': TEXT_TYPE });
        }
        response.end();
      });
    };
    const secure = tls?.tlsCert !== undefined && tls.tlsKey !== undefined;
    const server = secure
      ? createHttpsServer(
          {
            cert: tls.tlsCert,
            key: tls.tlsKey,
            ...(tls.tlsCa === undefined ? {} : { ca: tls.tlsCa }),
            requestCert: tls.tlsCa !== undefined,
            rejectUnauthorized: tls.requireClientCert === true,
          },
          listener,
        )
      : createHttpServer(listener);
    server.on('connection', (socket: Socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    server.on(secure ? 'secureConnection' : 'connection', (socket: Socket) => {
      // A handshake that ends once it is stopping brings no more calls.
      if (this.stopping) {
        socket.destroy();
        return;
      }
      this.connections.set(socket, 0);
      socket.on('close', () => this.connections.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error) => {
        reject(
          new Error(`${this.options.what} can't listen on ${host}:${String(this.options.port)}: ${error.message}`),
        );
      });
      server.listen(this.options.port, host, () => {
        resolve();
      });
    });
    this.server = server;
    this.stopping = false;
    this.boundPort = (server.address() as AddressInfo).port;
  }

  /**
   * Takes no more calls, closes the connections without one in progress,
   * answers those that arrive meanwhile on the others with
   * `Connection: close`, and lets those in progress finish, for up to the
   * drain timeout, after which it closes their connections.
   */
  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    this.boundPort = undefined;
    this.stopping = true;
    const closed = new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    // Node.js counts a connection idle only once it has carried a call, so it
    // would wait the drain timeout for one that never has, such as the spare
    // connection a browser opens.
    for (const [socket, calls] of this.connections) {
      if (calls === 0) {
        socket.destroy();
      }
    }
    const drainTimeout = this.options.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    let timer: NodeJS.Timeout | undefined;
    const drained = await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, drainTimeout);
      }),
    ]);
    clearTimeout(timer);
    if (!drained) {
      this.options.onCutOff?.(this.sockets.size);
      // Node.js tells a response its connection closed only later, so the
      // calls learn it here, before they can answer.
      for (const call of this.calls) {
        call.abort();
      }
      for (const socket of this.sockets) {
        socket.destroy();
      }
      await closed;
    }
  }

  private count(socket: Socket, change: 1 | -1): void {
    const calls = this.connections.get(socket);
    if (calls !== undefined) {
      this.connections.set(socket, calls + change);
    }
  }

  private async serveHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const abort = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) {
        abort.abort();
      }
    });
    this.calls.add(abort);
    try {
      await this.serveCall(request, response, abort.signal);
    } finally {
      this.calls.delete(abort);
    }
  }

  private async serveCall(request: IncomingMessage, response: ServerResponse, signal: AbortSignal): Promise<void> {
    const declared = Number(request.headers['content-length'] ?? '0');
    const body =
      declared > this.maxBodySize ? new Uint8Array(this.maxBodySize + 1) : await readBody(request, this.maxBodySize);
    const socket = request.socket as Partial<TLSSocket>;
    const tls = socket.encrypted === true ? { certificate: certificateOf(socket as TLSSocket) } : null;
    const answer = await this.handle({
      method: request.method ?? 'GET',
      url: request.url ?? '/',
      headers: request.headers,
      body,
      tls,
      signal,
    });
    if (signal.aborted) {
      return;
    }
    const tooLarge = answer.status === 413;
    response.writeHead(answer.status, {
      ...answer.headers,
      'content-length': String(answer.body.byteLength),
      ...(this.stopping || tooLarge ? { connection: 'close' } : {}),
    });
    response.end(answer.body);
  }
}

// A text without the characters it ends with that are `character`. Trimmed
// with a loop, since a regular expression such as /\/+$/ takes time
// quadratic in a run of them that isn't at the end, which a request's Host
// header can hold.
function withoutTrailing(text: string, character: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === character) {
    end -= 1;
  }
  return text.slice(0, end);
}

// A script's HTTP headers, by lower-case name, without Content-Type and Content-Length, which are the server's.
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// What of a reply's HTTP headers can't be sent: a name that isn't a token, or
// a value that isn't a text on one line.
function httpHeaderProblems(headers: unknown): string[] {
  if (headers === undefined) {
    return [];
  }
  if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) {
    return ['httpHeaders: must be an object, of texts by name'];
  }
  return Object.entries(headers).flatMap(([name, value]) => {
    if (!TOKEN.test(name)) {
      return [`httpHeaders: "${name}" isn't the name of an HTTP header`];
    }
    return typeof value === 'string' && !/[\r\n\0]/.test(value)
      ? []
      : [`httpHeaders.${name}: must be a text on one line`];
  });
}

function scriptHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const own: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (lower !== 'content-type' && lower !== 'content-length') {
      own[lower] = value;
    }
  }
  return own;
}

function receiverFault(): SoapFault {
  return {
    code: 'Receiver',
    subcodes: [],
    reason: RECEIVER_REASON,
    lang: 'en',
    role: undefined,
    node: undefined,
    detail: undefined,
  };
}

function rejectedOutcome(
  reason: RejectReason,
  problems: readonly string[],
  status: number,
  duration: number,
  operation?: string,
): ServerOutcome & { kind: 'rejected' } {
  return { kind: 'rejected', reason, problems, operation, status, replaced: undefined, rejection: undefined, duration };
}

function textAnswer(status: number, text: string, headers: Record<string, string> = {}): HttpAnswer {
  return { status, headers: { 'content-type': TEXT_TYPE, ...headers }, body: encode(text) };
}

function encode(content: XmlElement | string): Uint8Array {
  return Buffer.from(typeof content === 'string' ? content : writeXml(content, { declaration: true }), 'utf8');
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function header(headers: HttpRequest['headers'], name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : value?.[0];
}

function readHttpHeaders(headers: HttpRequest['headers']): Record<string, string | readonly string[]> {
  const read: Record<string, string | readonly string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) {
      read[name.toLowerCase()] = value;
    }
  }
  return read;
}

// The body of a request, or, past the limit, a body one byte larger, which
// is answered 413 without reading the rest.
function readBody(request: IncomingMessage, limit: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (body: Uint8Array): void => {
      done = true;
      resolve(body);
    };
    request.on('data', (chunk: Buffer) => {
      if (done) {
        return;
      }
      size += chunk.byteLength;
      if (size > limit) {
        chunks.length = 0;
        finish(new Uint8Array(limit + 1));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!done) {
        finish(Buffer.concat(chunks));
      }
    });
    request.on('close', () => {
      if (!done) {
        done = true;
        reject(new Error('The client went away before its request was read'));
      }
    });
  });
}

function certificateOf(socket: TLSSocket): ClientCertificate | null {
  const certificate = socket.getPeerCertificate();
  if (Object.keys(certificate).length === 0) {
    return null;
  }
  const names = (value: unknown): Record<string, string | readonly string[]> => {
    const read: Record<string, string | readonly string[]> = {};
    for (const [key, entry] of Object.entries((value ?? {}) as Record<string, unknown>)) {
      if (typeof entry === 'string' || Array.isArray(entry)) {
        read[key] = entry as string | string[];
      }
    }
    return read;
  };
  return {
    subject: names(certificate.subject),
    issuer: names(certificate.issuer),
    serialNumber: certificate.serialNumber,
    fingerprint256: certificate.fingerprint256,
    validFrom: certificate.valid_from,
    validTo: certificate.valid_to,
  };
}

/**
 * A file of the contract as the server publishes it: only the service it
 * serves, with only its endpoints served, at their addresses; and every
 * import and include at the server, by its place in the list.
 */
export function rewriteDocument(
  document: ContractDocument,
  contract: Contract,
  served: readonly Endpoint[],
  addressOf: (endpoint: Endpoint) => string,
  base: string,
): XmlElement {
  const documents = contract.documents;
  const inline = new Set<string>();
  for (const known of documents) {
    if (known.kind === 'wsdl') {
      for (const types of known.root.children) {
        if (types.type === 'element' && types.ns === NS.wsdl && types.local === 'types') {
          for (const schema of types.children) {
            if (schema.type === 'element' && schema.ns === NS.xsd && schema.local === 'schema') {
              inline.add(attributeOf(schema, 'targetNamespace') ?? '');
            }
          }
        }
      }
    }
  }
  const schemaOf = (ns: string): ContractDocument | undefined =>
    documents.find((known) => known.kind === 'schema' && known.targetNamespace === ns);
  const transform = (element: XmlElement): XmlElement | undefined => {
    if (element.ns === NS.wsdl && element.local === 'service') {
      const name = attributeOf(element, 'name');
      if (name !== contract.service.name.local || document.targetNamespace !== contract.service.name.ns) {
        return undefined;
      }
    }
    if (element.ns === NS.wsdl && element.local === 'port') {
      const endpoint = served.find((known) => known.name === attributeOf(element, 'name'));
      if (endpoint === undefined) {
        return undefined;
      }
      return {
        ...element,
        children: element.children.map((child) =>
          child.type === 'element' &&
          child.local === 'address' &&
          (child.ns === NS.wsdlSoap11 || child.ns === NS.wsdlSoap12)
            ? withAttribute(child, 'location', addressOf(endpoint))
            : child,
        ),
      };
    }
    if (element.ns === NS.wsdl && element.local === 'import') {
      const ns = attributeOf(element, 'namespace') ?? '';
      const target = documents.find((known) => known.kind === 'wsdl' && known.targetNamespace === ns);
      return target === undefined
        ? element
        : withAttribute(element, 'location', `${base}?wsdl=${String(target.index)}`);
    }
    if (element.ns === NS.xsd && (element.local === 'import' || element.local === 'include')) {
      const ns = element.local === 'import' ? (attributeOf(element, 'namespace') ?? '') : '';
      const target =
        element.local === 'include'
          ? documents.find(
              (known) => known.kind === 'schema' && attributeOf(known.root, 'targetNamespace') === undefined,
            )
          : schemaOf(ns);
      if (target !== undefined) {
        return withAttribute(element, 'schemaLocation', `${base}?xsd=${String(target.index)}`);
      }
      if (element.local === 'import' && inline.has(ns)) {
        return {
          ...element,
          attributes: element.attributes.filter((attribute) => attribute.local !== 'schemaLocation'),
        };
      }
      return element;
    }
    const children: XmlNode[] = [];
    for (const child of element.children) {
      if (child.type !== 'element') {
        children.push(child);
        continue;
      }
      const kept = transform(child);
      if (kept !== undefined) {
        children.push(kept);
      }
    }
    return { ...element, children };
  };
  return transform(document.root) ?? document.root;
}

function withAttribute(element: XmlElement, local: string, value: string): XmlElement {
  const attributes = element.attributes.filter((attribute) => !(attribute.ns === '' && attribute.local === local));
  attributes.push({ ns: '', local, prefix: '', value });
  return { ...element, attributes };
}
