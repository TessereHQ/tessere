// The client a SOAP connector calls with: it writes a call's envelope,
// posts it over HTTP or HTTPS with an agent of its own, which keeps its
// connections open, and reads the answer, whatever it is (the proposal's
// sections 10 to 12). It knows nothing of steps or workflows.
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { bodyCodecOf, codecOf, faultOf, parseMediaType, readHeaders, writeHeaders } from './Codecs';
import { MessageError, readEnvelope, readFault, writeEnvelope } from './Envelope';
import type { Envelope } from './Envelope';
import { SoapError, XmlError } from './Errors';
import {
  AddressingProcessor,
  receive,
  SecurityHeaderProcessor,
  send,
  soapMessage,
  TimestampProcessor,
  UsernameTokenProcessor,
} from './Processors';
import type { IEnvelopeProcessor, UsernameTokenOptions } from './Processors';
import { Prefixes, XmlType } from './Values';
import type { Contract, Endpoint, Operation } from './Wsdl';
import { readXml, writeXml, writeXmlNodes } from './Xml';

/**
 * An HTTP authentication: the headers of a call's first request, and an
 * answer to a `401`'s challenge, with as many legs as it needs. `BasicAuth`
 * sends its credentials with the first; NTLM's and Kerberos's would answer
 * challenges (#267).
 */
export interface IHttpAuth {
  /** The headers a call's first request carries. */
  headers(): Record<string, string>;
  /** The headers to send the call again with, after a `401`, or undefined to take the `401` as the answer. */
  challenge(response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string | readonly string[]>>;
  }): Record<string, string> | undefined;
}

/** HTTP Basic: the username and password with every request. */
export class BasicAuth implements IHttpAuth {
  constructor(
    private readonly username: string,
    private readonly password: string,
  ) {}

  headers(): Record<string, string> {
    return { authorization: `Basic ${Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64')}` };
  }

  challenge(): undefined {
    return undefined;
  }
}

/** The TLS a client connects with, in PEM. */
export type ClientTlsSettings = {
  /** The authority to trust, in place of Node.js's. */
  readonly tlsCa?: string | undefined;
  /** The client's certificate, for a server that asks for one, with `tlsKey`. */
  readonly tlsCert?: string | undefined;
  readonly tlsKey?: string | undefined;
  /** The name to check the server's certificate against, in place of the address's host. */
  readonly serverName?: string | undefined;
};

/**
 * Checks a client's TLS settings: `tlsCert` and `tlsKey` together, and none
 * of them for an address that isn't `https:`.
 *
 * @throws Error naming what is wrong, prefixed with `what`.
 */
export function checkClientTls(tls: ClientTlsSettings | undefined, secure: boolean, what: string): void {
  const { tlsCa, tlsCert, tlsKey, serverName } = tls ?? {};
  if ((tlsCert === undefined) !== (tlsKey === undefined)) {
    throw new Error(`${what}: tlsCert and tlsKey go together, for a client certificate`);
  }
  if (!secure && (tlsCa !== undefined || tlsCert !== undefined || serverName !== undefined)) {
    throw new Error(`${what}: tlsCa, tlsCert, tlsKey and serverName need an https: address`);
  }
}

/** WS-Security a client adds to every call. */
export type ClientSecurity = {
  readonly usernameToken?: UsernameTokenOptions | undefined;
  /** A timestamp, created now, expiring after `ttl` milliseconds. */
  readonly timestamp?: { readonly ttl: number } | undefined;
};

export type SoapClientOptions = {
  /** Names the client in errors, such as `SoapConnector(crm)`. */
  readonly what: string;
  readonly contract: Contract;
  readonly endpoint: Endpoint;
  /** The URL to call, in place of the endpoint's address. */
  readonly address?: string | undefined;
  readonly tls?: ClientTlsSettings | undefined;
  /** Milliseconds each call may take, 30000 by default. */
  readonly timeout?: number | undefined;
  /** Retries of a call that got no answer, 2 by default, after `retryDelay` milliseconds, 200 by default, doubled for each. */
  readonly retryCount?: number | undefined;
  readonly retryDelay?: number | undefined;
  /** The operations safe to repeat, by name. */
  readonly idempotent?: readonly string[] | undefined;
  /** The largest answer it reads, 16 MiB by default. */
  readonly maxBodySize?: number | undefined;
  /** How deep an answer may nest elements, 64 by default. */
  readonly maxDepth?: number | undefined;
  /** SOAP header blocks for every call, by local name. */
  readonly headers?: Readonly<Record<string, unknown>> | undefined;
  /** HTTP headers for every call, by name. */
  readonly httpHeaders?: Readonly<Record<string, string>> | undefined;
  readonly security?: ClientSecurity | undefined;
  /** Whether each call carries WS-Addressing's headers. */
  readonly addressing?: boolean | undefined;
  readonly auth?: IHttpAuth | undefined;
  /** The processors of a call's header blocks, in order, in place of those the settings give. */
  readonly processors?: (() => IEnvelopeProcessor[]) | undefined;
  /** Told of each retry. */
  readonly onRetry?:
    ((retry: { readonly operation: string; readonly attempt: number; readonly error: SoapError }) => void) | undefined;
  /**
   * Runs each attempt of a call, as a span would enclose it: `run` sends the
   * attempt, with `httpHeaders` added to its own, such as a trace's, and
   * gives its answer, or throws its failure, which `around` throws on.
   */
  readonly around?:
    | ((
        attempt: SoapAttempt,
        run: (httpHeaders?: Record<string, string>) => Promise<SoapResponse>,
      ) => Promise<SoapResponse>)
    | undefined;
  /**
   * Sends each call's bytes in place of HTTP, and gives the answer, for calls
   * that don't go over the network, such as a listener's test sends: no
   * connection is opened, and the timeout doesn't apply.
   */
  readonly transport?: ((request: SoapTransportRequest) => Promise<SoapTransportAnswer>) | undefined;
};

/** A call as `transport` is given it. */
export type SoapTransportRequest = {
  /** The URL it is for. */
  readonly url: string;
  /** Its HTTP headers, by lower-case name. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
};

/** The answer `transport` gives. */
export type SoapTransportAnswer = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | readonly string[]>>;
  readonly body: Uint8Array;
};

/** An attempt of a call, as `around` is told of it. */
export type SoapAttempt = {
  readonly operation: Operation;
  /** From 1. */
  readonly attempt: number;
};

/** A call of an operation. */
export type SoapRequest = {
  readonly operation: string;
  /** The request message, as a value. */
  readonly body?: unknown;
  /** SOAP header blocks, by local name, added to the client's, whose names it replaces. */
  readonly headers?: Readonly<Record<string, unknown>> | undefined;
  /** HTTP headers, by name, added to the client's, whose names it replaces. */
  readonly httpHeaders?: Readonly<Record<string, string>> | undefined;
  /** Milliseconds this call may take, in place of the client's timeout. */
  readonly timeout?: number | undefined;
  readonly signal?: AbortSignal | undefined;
};

/** A fault of an answer, as a step stores it (the proposal's section 11). */
export type FaultValue = {
  readonly name: string | null;
  readonly code: string;
  readonly subcodes: readonly string[];
  readonly reason: string;
  readonly lang: string;
  readonly role: string | null;
  readonly node: string | null;
  readonly detail: unknown;
};

/** The server's answer, whatever it is. */
export type SoapResponse = {
  readonly status: number;
  readonly httpHeaders: Readonly<Record<string, string | readonly string[]>>;
  readonly headers: Readonly<Record<string, unknown>> | null;
  readonly body: unknown;
  readonly fault: FaultValue | null;
  /** How many attempts the call took. */
  readonly attempts: number;
  /** The paths of what the answer held that its schema doesn't declare, which were left out. */
  readonly ignored: readonly string[];
};

export const DEFAULT_CLIENT_MAX_BODY_SIZE = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT = 30_000;
const MAX_AUTH_LEGS = 3;

type RawResponse = {
  readonly status: number;
  readonly headers: Record<string, string | readonly string[]>;
  readonly body: Buffer;
};

// A call that got no answer: whether it surely wasn't sent, which is tried again for any operation.
class NoAnswer extends Error {
  constructor(
    message: string,
    readonly notSent: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** A SOAP client of one endpoint. */
export class SoapClient {
  private readonly url: URL;
  private readonly agent: HttpAgent;
  private readonly closing = new AbortController();

  /**
   * @throws Error if its address isn't an `http:` or `https:` URL, or its TLS settings don't fit.
   */
  constructor(private readonly options: SoapClientOptions) {
    const address = options.address ?? options.endpoint.address;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new Error(`${options.what}: its address, ${address === '' ? 'none' : address}, isn't a URL`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`${options.what}: its address must be http: or https:, not ${url.protocol}`);
    }
    this.url = url;
    checkClientTls(options.tls, this.secure, options.what);
    const tls = options.tls ?? {};
    this.agent = this.secure
      ? new HttpsAgent({
          keepAlive: true,
          ...(tls.tlsCa === undefined ? {} : { ca: tls.tlsCa }),
          ...(tls.tlsCert === undefined ? {} : { cert: tls.tlsCert }),
          ...(tls.tlsKey === undefined ? {} : { key: tls.tlsKey }),
          ...(tls.serverName === undefined ? {} : { servername: tls.serverName }),
        })
      : new HttpAgent({ keepAlive: true });
  }

  /** Whether it connects with TLS. */
  get secure(): boolean {
    return this.url.protocol === 'https:';
  }

  /** The URL it calls. */
  get address(): string {
    return this.url.href;
  }

  private processors(): IEnvelopeProcessor[] {
    if (this.options.processors !== undefined) {
      return this.options.processors();
    }
    const security = this.options.security;
    const processors: IEnvelopeProcessor[] = [
      new SecurityHeaderProcessor({ refuseUnsupported: false }),
      new TimestampProcessor({ ttl: security?.timestamp?.ttl }),
      new UsernameTokenProcessor(security?.usernameToken),
    ];
    if (this.options.addressing === true) {
      processors.push(new AddressingProcessor('client'));
    }
    return processors;
  }

  private operation(name: string): Operation {
    const operation = this.options.endpoint.operations.find((candidate) => candidate.name === name);
    if (operation === undefined) {
      const names = this.options.endpoint.operations.map((candidate) => candidate.name).join(', ');
      throw new SoapError(
        `${this.options.what}: ${this.options.endpoint.name} has no operation ${name}; it has ${names}`,
        'SOAP_INVALID_REQUEST',
      );
    }
    return operation;
  }

  /**
   * Calls an operation, and gives the server's answer, whatever it is: the
   * response, a fault, or an answer of HTTP without an envelope.
   *
   * @throws SoapError `SOAP_INVALID_REQUEST` if the call can't be made;
   *   `SOAP_INVALID_RESPONSE` if the answer can't be read; `SOAP_UNAVAILABLE`
   *   if it got no answer, after any retries; `SOAP_TIMEOUT`;
   *   `SOAP_CANCELLED` if the client closed, or the call's signal aborted.
   */
  async call(request: SoapRequest): Promise<SoapResponse> {
    const operation = this.operation(request.operation);
    const retries = this.options.retryCount ?? 2;
    const idempotent = this.options.idempotent?.includes(operation.name) === true;
    for (let attempt = 1; ; attempt += 1) {
      const message = this.write(operation, request);
      // Whether the attempt got no answer, and whether it surely wasn't sent.
      const outcome: { noAnswer?: NoAnswer } = {};
      const run = async (httpHeaders: Record<string, string> = {}): Promise<SoapResponse> => {
        try {
          const raw = await this.exchange(message.bytes, { ...message.headers, ...lowerCase(httpHeaders) }, request);
          return this.read(operation, raw, attempt);
        } catch (error) {
          if (!(error instanceof NoAnswer)) {
            throw error;
          }
          outcome.noAnswer = error;
          throw new SoapError(`${this.options.what}: ${error.message}`, 'SOAP_UNAVAILABLE', {
            cause: error.cause ?? error,
          });
        }
      };
      try {
        return await (this.options.around === undefined ? run() : this.options.around({ operation, attempt }, run));
      } catch (error) {
        const { noAnswer } = outcome;
        if (noAnswer === undefined || !(error instanceof SoapError) || error.code !== 'SOAP_UNAVAILABLE') {
          throw error;
        }
        if (attempt > retries || !(noAnswer.notSent || idempotent)) {
          throw error;
        }
        this.options.onRetry?.({ operation: operation.name, attempt, error });
        await this.delay((this.options.retryDelay ?? 200) * 2 ** (attempt - 1), request.signal);
      }
    }
  }

  // Writes a call's envelope, with fresh WS-Security and WS-Addressing for each attempt.
  private write(operation: Operation, request: SoapRequest): { bytes: Buffer; headers: Record<string, string> } {
    const { contract, endpoint } = this.options;
    const prefixes = new Prefixes();
    const headers = writeHeaders({ ...this.options.headers, ...request.headers }, operation.input, contract.schemas, {
      prefixes,
    });
    const body = bodyCodecOf(operation, contract.schemas).write(request.body, operation, 'input', { prefixes });
    const problems = [...headers.problems, ...body.problems];
    if (problems.length > 0) {
      throw new SoapError(
        `${this.options.what}: the request for ${operation.name} doesn't fit the operation: ${problems.join('; ')}`,
        'SOAP_INVALID_REQUEST',
        { problems },
      );
    }
    const action =
      operation.soapAction !== '' || this.options.addressing !== true ? operation.soapAction : operation.input.action;
    const message = soapMessage(endpoint.version, [...headers.elements], { action, to: this.url.href });
    send(this.processors(), message);
    const envelope = writeEnvelope(endpoint.version, message.headers, body.elements);
    return {
      bytes: Buffer.from(writeXml(envelope, { declaration: true }), 'utf8'),
      headers: {
        ...lowerCase(this.options.httpHeaders),
        ...lowerCase(request.httpHeaders),
        ...this.options.auth?.headers(),
        ...codecOf(endpoint.version).headersOf(action, true),
      },
    };
  }

  // Posts a call, answering an authentication's challenges, and reads the answer's bytes.
  private async exchange(bytes: Buffer, headers: Record<string, string>, request: SoapRequest): Promise<RawResponse> {
    let sent = headers;
    for (let leg = 1; ; leg += 1) {
      const raw = await (this.options.transport === undefined
        ? this.post(bytes, sent, request)
        : this.transported(this.options.transport, bytes, sent));
      if (raw.status !== 401 || this.options.auth === undefined || leg >= MAX_AUTH_LEGS) {
        return raw;
      }
      const next = this.options.auth.challenge({ status: raw.status, headers: raw.headers });
      if (next === undefined) {
        return raw;
      }
      sent = { ...headers, ...next };
    }
  }

  private async transported(
    transport: (request: SoapTransportRequest) => Promise<SoapTransportAnswer>,
    bytes: Buffer,
    headers: Record<string, string>,
  ): Promise<RawResponse> {
    const answer = await transport({ url: this.url.href, headers, body: bytes });
    return { status: answer.status, headers: { ...answer.headers }, body: Buffer.from(answer.body) };
  }

  private post(bytes: Buffer, headers: Record<string, string>, request: SoapRequest): Promise<RawResponse> {
    const timeout = request.timeout ?? this.options.timeout ?? DEFAULT_TIMEOUT;
    const maxBodySize = this.options.maxBodySize ?? DEFAULT_CLIENT_MAX_BODY_SIZE;
    return new Promise<RawResponse>((resolve, reject) => {
      if (this.closing.signal.aborted || request.signal?.aborted === true) {
        reject(new SoapError(`${this.options.what}: the call was cancelled`, 'SOAP_CANCELLED'));
        return;
      }
      let connected = false;
      let settled = false;
      const settle = (error: Error | undefined, response?: RawResponse): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.closing.signal.removeEventListener('abort', onAbort);
        request.signal?.removeEventListener('abort', onAbort);
        if (error !== undefined) {
          reject(error);
        } else if (response !== undefined) {
          resolve(response);
        }
      };
      const make = this.secure ? httpsRequest : httpRequest;
      const outgoing = make(this.url, {
        method: 'POST',
        agent: this.agent,
        headers: { ...headers, 'content-length': String(bytes.byteLength) },
      });
      const timer = setTimeout(() => {
        settle(new SoapError(`${this.options.what}: the call took longer than ${String(timeout)} ms`, 'SOAP_TIMEOUT'));
        outgoing.destroy();
      }, timeout);
      const onAbort = (): void => {
        settle(new SoapError(`${this.options.what}: the call was cancelled`, 'SOAP_CANCELLED'));
        outgoing.destroy();
      };
      this.closing.signal.addEventListener('abort', onAbort);
      request.signal?.addEventListener('abort', onAbort);
      outgoing.on('socket', (socket) => {
        if (outgoing.reusedSocket) {
          connected = true;
          return;
        }
        socket.once(this.secure ? 'secureConnect' : 'connect', () => {
          connected = true;
        });
      });
      outgoing.on('error', (error) => {
        settle(
          new NoAnswer(
            connected
              ? `the connection to ${this.url.host} failed during the call: ${error.message}`
              : `${this.url.host} can't be reached: ${error.message}`,
            !connected,
            { cause: error },
          ),
        );
      });
      outgoing.on('response', (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > maxBodySize) {
            settle(
              new SoapError(
                `${this.options.what}: the response is larger than ${String(maxBodySize)} bytes`,
                'SOAP_INVALID_RESPONSE',
              ),
            );
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          settle(undefined, {
            status: response.statusCode ?? 0,
            headers: responseHeaders(response),
            body: Buffer.concat(chunks),
          });
        });
        response.on('error', (error) => {
          settle(
            new NoAnswer(`the connection to ${this.url.host} failed during the response: ${error.message}`, false, {
              cause: error,
            }),
          );
        });
      });
      outgoing.end(bytes);
    });
  }

  private delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const cancelled = (): void => {
        clearTimeout(timer);
        reject(new SoapError(`${this.options.what}: the call was cancelled`, 'SOAP_CANCELLED'));
      };
      const timer = setTimeout(() => {
        this.closing.signal.removeEventListener('abort', cancelled);
        signal?.removeEventListener('abort', cancelled);
        resolve();
      }, ms);
      if (this.closing.signal.aborted || signal?.aborted === true) {
        cancelled();
        return;
      }
      this.closing.signal.addEventListener('abort', cancelled, { once: true });
      signal?.addEventListener('abort', cancelled, { once: true });
    });
  }

  // Reads an answer: its envelope, with the response or a fault, or an answer of HTTP without one.
  private read(operation: Operation, raw: RawResponse, attempts: number): SoapResponse {
    const what = this.options.what;
    const httpOnly = (): SoapResponse => ({
      status: raw.status,
      httpHeaders: raw.headers,
      headers: null,
      body: null,
      fault: null,
      attempts,
      ignored: [],
    });
    const success = raw.status >= 200 && raw.status < 300;
    const unavailable = raw.status === 502 || raw.status === 503 || raw.status === 504;
    const contentType = headerOf(raw.headers, 'content-type');
    const mediaType = parseMediaType(contentType);
    if (mediaType?.type === 'multipart/related') {
      throw new SoapError(
        `${what}: the response is MTOM or SOAP with Attachments, which isn't supported yet`,
        'SOAP_INVALID_RESPONSE',
      );
    }
    let envelope: Envelope | undefined;
    let unreadable: string | undefined;
    const xml = mediaType === undefined || /[/+]xml$/.test(mediaType.type);
    if (raw.body.byteLength === 0) {
      unreadable = 'it has no envelope';
    } else if (!xml) {
      unreadable = `it is ${mediaType.type}, not an envelope`;
    } else {
      try {
        envelope = readEnvelope(readXml(raw.body, { contentType, maxDepth: this.options.maxDepth }));
      } catch (error) {
        if (!(error instanceof XmlError) && !(error instanceof MessageError)) {
          throw error;
        }
        unreadable = error.message;
      }
    }
    if (envelope === undefined) {
      if (unavailable) {
        throw new NoAnswer(`the server answered ${String(raw.status)} without an envelope`, false);
      }
      if (success && !(operation.oneWay && raw.body.byteLength === 0)) {
        throw new SoapError(
          `${what}: the response of ${operation.name} can't be read: ${unreadable ?? ''}`,
          'SOAP_INVALID_RESPONSE',
        );
      }
      return httpOnly();
    }
    const { contract, endpoint } = this.options;
    if (envelope.fault === undefined && envelope.version !== endpoint.version) {
      throw new SoapError(
        `${what}: the response is a SOAP ${envelope.version} envelope, where ${endpoint.name} is SOAP ${endpoint.version}`,
        'SOAP_INVALID_RESPONSE',
      );
    }
    const message = soapMessage(envelope.version, [...envelope.headers]);
    try {
      receive(this.processors(), message);
    } catch (error) {
      if (error instanceof MessageError) {
        throw new SoapError(
          `${what}: the response's headers can't be read: ${error.message}`,
          'SOAP_INVALID_RESPONSE',
          {
            problems: error.problems,
          },
        );
      }
      throw error;
    }
    const headers = readHeaders(envelope.headers, operation.output, contract.schemas, { strict: false });
    const problems = [...headers.problems];
    const ignored = [...headers.ignored];
    let body: unknown = null;
    let fault: FaultValue | null = null;
    if (envelope.fault !== undefined) {
      const read = readFault(envelope.fault, envelope.version);
      const declared = faultOf(operation, read.detail);
      let detail: unknown = null;
      const [entry] = read.detail ?? [];
      if (declared?.element !== undefined && entry !== undefined) {
        const typed = new XmlType(contract.schemas, declared.element).read(entry, {
          strict: false,
          path: `detail/${entry.local}`,
        });
        problems.push(...typed.problems);
        ignored.push(...typed.ignored);
        detail = typed.value;
      } else if (read.detail !== undefined && read.detail.length > 0) {
        detail = writeXmlNodes(read.detail);
      }
      fault = {
        name: declared?.name ?? null,
        code: read.code,
        subcodes: read.subcodes,
        reason: read.reason,
        lang: read.lang,
        role: read.role ?? null,
        node: read.node ?? null,
        detail,
      };
    } else if (!(operation.oneWay && envelope.body.length === 0)) {
      if (operation.oneWay) {
        throw new SoapError(
          `${what}: the response of the one-way operation ${operation.name} holds a message`,
          'SOAP_INVALID_RESPONSE',
        );
      }
      const read = bodyCodecOf(operation, contract.schemas).read(envelope.body, operation, 'output', { strict: false });
      problems.push(...read.problems);
      ignored.push(...read.ignored);
      body = read.value;
    }
    if (problems.length > 0) {
      throw new SoapError(
        `${what}: the response of ${operation.name} doesn't fit the operation: ${problems.join('; ')}`,
        'SOAP_INVALID_RESPONSE',
        { problems },
      );
    }
    return {
      status: raw.status,
      httpHeaders: raw.headers,
      headers: headers.value as Record<string, unknown>,
      body,
      fault,
      attempts,
      ignored,
    };
  }

  /** Closes its connections, and ends the calls still going with `SOAP_CANCELLED`. */
  close(): void {
    this.closing.abort();
    this.agent.destroy();
  }
}

function lowerCase(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const lowered: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    lowered[name.toLowerCase()] = value;
  }
  return lowered;
}

function responseHeaders(response: IncomingMessage): Record<string, string | readonly string[]> {
  const headers: Record<string, string | readonly string[]> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  return headers;
}

function headerOf(headers: Readonly<Record<string, string | readonly string[]>>, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : value?.[0];
}
