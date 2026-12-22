import type { ITelemetry } from './Telemetry';
import { CapturedList } from './TelemetryValues';

// What a component captures of a call or a request (OBS-012, OBS-014): the
// headers the operator names, a URL with what holds credentials redacted, a
// body as the component holds it, and the causes of an error. Each gives a
// value that the provider masks for the script's secrets, writes and cuts,
// with `capturedAttributes`, so a component calls them only inside the
// function it gives `capture`, which is called only when the span qualifies.

/**
 * The headers whose values a span never holds, whatever the operator's
 * settings, in lower case (OBS-012): those that hold credentials, and those
 * that hold a client's address. A header is one of them in any case.
 */
export const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'forwarded',
  'x-forwarded-for',
  'x-real-ip',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-goog-api-key',
  'ocp-apim-subscription-key',
]);

/**
 * The query parameters whose values a span records as `REDACTED`, their keys
 * kept, in lower case (OBS-012): those of signatures and credentials. A key
 * is one of them in any case.
 */
export const REDACTED_QUERY_PARAMETERS: ReadonlySet<string> = new Set([
  'awsaccesskeyid',
  'signature',
  'sig',
  'x-goog-signature',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'access_token',
  'id_token',
  'refresh_token',
  'api_key',
  'apikey',
  'key',
  'token',
  'client_secret',
  'code',
  'password',
]);

/** What replaces a value that a span never holds (OBS-012), as OpenTelemetry's conventions write it. */
export const REDACTED = 'REDACTED';

/** Whether a header's value is never captured (OBS-012), whatever its case. */
export function isCredentialHeader(name: string): boolean {
  return CREDENTIAL_HEADERS.has(name.toLowerCase());
}

/** Whether a query parameter's value is never recorded (OBS-012), whatever its case. */
export function isRedactedQueryParameter(name: string): boolean {
  return REDACTED_QUERY_PARAMETERS.has(name.toLowerCase());
}

/**
 * Whether a path that an expression reads, as an expression engine's `check`
 * gives it, such as `request.headers.authorization`, reads the value of a
 * header of OBS-012, in any case, or all of an event's headers, or what holds
 * them, such as `request.headers` or `request`, which hold those too. A path
 * stops at the first part known only at run time, so `request.headers[name]`
 * reads `request.headers`. `tessere validate` refuses a `Telemetry` expression
 * that reads one (DSL-140), and a listener records its value as `REDACTED`.
 *
 * @param headers The paths that hold an event's headers by name, such as
 *   `request.headers`, as a manifest's `x-tessere.headers` names them.
 */
export function readsCredentialHeader(read: string, headers: readonly string[]): boolean {
  return readsNamed(read, headers, isCredentialHeader);
}

/**
 * Whether a path that an expression reads, such as
 * `request.query.access_token`, reads the value of a query parameter of
 * OBS-012, which `REDACTED_QUERY_PARAMETERS` lists, in any case, or all of an
 * event's query, or what holds it, such as `request.query` or `request`,
 * which hold those too. A path stops at the first part known only at run
 * time, so `request.query[name]` reads `request.query`. `tessere validate`
 * refuses a `Telemetry` expression that reads one (DSL-140), and a listener
 * records its value as `REDACTED`.
 *
 * @param query The paths that hold an event's query parameters by name, such
 *   as `request.query`, as a manifest's `x-tessere.query` names them.
 */
export function readsRedactedQueryParameter(read: string, query: readonly string[]): boolean {
  return readsNamed(read, query, isRedactedQueryParameter);
}

/**
 * Whether a path that an expression reads, such as `request.cookies.session`,
 * reads a value at one of `credentials`, paths whose every value holds
 * credentials, such as an OpenAPI request's parsed `request.cookies`, or
 * all of them, or what holds them, such as `request`. A method of such a
 * value, such as `request.cookies.session.trim`, reads it too. `tessere
 * validate` refuses a `Telemetry` expression that reads one (DSL-140), and a
 * listener records its value as `REDACTED`.
 *
 * @param credentials The paths whose every value holds credentials, as a
 *   manifest's `x-tessere.credentials` names them.
 */
export function readsCredentials(read: string, credentials: readonly string[]): boolean {
  return readsNamed(read, credentials, () => true);
}

// Whether a path reads, at one of `paths`, which hold values by name, a
// value whose name `banned` tells, or all of them, or what holds them.
function readsNamed(read: string, paths: readonly string[], banned: (name: string) => boolean): boolean {
  return paths.some((path) => {
    if (read === path || path.startsWith(`${read}.`)) {
      return true;
    }
    if (!read.startsWith(`${path}.`)) {
      return false;
    }
    const [name = ''] = read.slice(path.length + 1).split('.', 1);
    return banned(name);
  });
}

/**
 * The headers of a call or a request, or a message's, as a component holds
 * them: an object of names and values, such as Node's or a Kafka message's,
 * or a list of names and values, such as fetch's `Headers`. A value is a
 * string, bytes, a number, or a list of them.
 */
export type HeaderSource = Readonly<Record<string, unknown>> | Iterable<readonly [string, unknown]>;

/**
 * The names of the headers the operator captures, in lower case, as the
 * handle gives them (`TESSERE_TELEMETRY_CAPTURE_HEADERS`), without those of
 * OBS-012, which are never captured. None for a handle that is off, or whose
 * provider names none.
 */
export function capturedHeaders(telemetry: ITelemetry): readonly string[] {
  if (!telemetry.enabled || telemetry.capturedHeaders === undefined) {
    return [];
  }
  return telemetry
    .capturedHeaders()
    .map((name) => name.toLowerCase())
    .filter((name) => !CREDENTIAL_HEADERS.has(name));
}

const decoder = new TextDecoder();

// A header's value as the strings it holds: bytes as their UTF-8 text, a
// number or a boolean as its text, and a list item by item. Anything else,
// such as null, holds none.
function headerStrings(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return [String(value)];
  }
  if (value instanceof Uint8Array) {
    return [decoder.decode(value)];
  }
  if (Array.isArray(value)) {
    return (value as readonly unknown[]).flatMap(headerStrings);
  }
  return [];
}

function entriesOf(headers: HeaderSource): Iterable<readonly [string, unknown]> {
  return Symbol.iterator in headers ? (headers as Iterable<readonly [string, unknown]>) : Object.entries(headers);
}

/**
 * The captured attributes of the headers the operator names (OBS-014), each
 * as `<prefix><name>`, such as `http.request.header.content-type`, with its
 * name in lower case and its values as a list of strings, as OpenTelemetry's
 * conventions give them, whatever the case of the name in `headers`. Never a
 * header of OBS-012, even when the operator names it. None while the handle
 * names none, and none for `headers` that are undefined. Called inside the
 * function a component gives `capture`.
 *
 * @param prefix The attribute's name before the header's, such as
 *   `http.response.header.`, `rpc.grpc.request.metadata.` or
 *   `tessere.messaging.header.`.
 */
export function headerAttributes(
  telemetry: ITelemetry,
  prefix: string,
  headers: HeaderSource | undefined,
): Record<string, CapturedList> {
  const named = new Set(capturedHeaders(telemetry));
  if (named.size === 0 || headers === undefined) {
    return {};
  }
  const found = new Map<string, string[]>();
  for (const [key, value] of entriesOf(headers)) {
    const name = key.toLowerCase();
    if (named.has(name)) {
      const values = found.get(name) ?? [];
      values.push(...headerStrings(value));
      found.set(name, values);
    }
  }
  const attributes: Record<string, CapturedList> = {};
  for (const [name, values] of found) {
    if (values.length > 0) {
      attributes[`${prefix}${name}`] = new CapturedList(values);
    }
  }
  return attributes;
}

// A query's key as it was meant, `+` as a space and escapes decoded, or as
// it is written, if its escapes aren't valid.
function decodedKey(key: string): string {
  try {
    return decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    return key;
  }
}

/**
 * A URL's query, without its `?`, with the value of each parameter of
 * OBS-012, such as `token` or `X-Amz-Signature`, matched in any case,
 * replaced with `REDACTED`, its key kept, as the conventions give `url.query`.
 * Everything else is kept as it is written.
 */
export function redactedQuery(query: string): string {
  if (query === '') {
    return query;
  }
  return query
    .split('&')
    .map((part) => {
      const equals = part.indexOf('=');
      if (equals < 0) {
        return part;
      }
      const key = part.slice(0, equals);
      return isRedactedQueryParameter(decodedKey(key)) ? `${key}=${REDACTED}` : part;
    })
    .join('&');
}

const ABSOLUTE = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/is;

/**
 * A URL as a span holds it, as the conventions give `url.full`: its user and
 * password, if it has either, as `REDACTED:REDACTED`, and the values of its
 * query's parameters of OBS-012 as `REDACTED`, their keys kept, matched in
 * any case. Everything else is kept as it is written, its fragment too. A
 * relative URL has its query redacted.
 */
export function redactedUrl(url: string | URL): string {
  const text = String(url);
  const match = ABSOLUTE.exec(text);
  const [, scheme = '', written = '', rest = text] = match ?? [];
  const at = written.lastIndexOf('@');
  const authority = at < 0 ? written : `${REDACTED}:${REDACTED}${written.slice(at)}`;
  const hash = rest.indexOf('#');
  const beforeHash = hash < 0 ? rest : rest.slice(0, hash);
  const fragment = hash < 0 ? '' : rest.slice(hash);
  const question = beforeHash.indexOf('?');
  const path = question < 0 ? beforeHash : beforeHash.slice(0, question);
  const query = question < 0 ? undefined : redactedQuery(beforeHash.slice(question + 1));
  return `${scheme}${authority}${path}${query === undefined ? '' : `?${query}`}${fragment}`;
}

// What an error says: its message, or else its code or its name, as an error
// without a message, such as Node's `AggregateError` of a connection, still
// says what it is.
function said(error: object): string | undefined {
  const { message, code, name } = error as { message?: unknown; code?: unknown; name?: unknown };
  for (const text of [message, code, name]) {
    if (typeof text === 'string' && text !== '') {
      return text;
    }
  }
  return undefined;
}

// How deep a chain of causes is followed, so that a cycle ends.
const CAUSE_DEPTH = 8;

/**
 * The causes of an error, as a span captures them, `tessere.error.causes`
 * (OBS-014): what each `cause` in its chain says, outermost first, not the
 * error's own message, which the span's status holds; and, for an
 * `AggregateError`, what each of its errors says, after it. A cause without
 * a message gives its code or its name, and a cause that isn't an error, such
 * as a string, its text. Undefined for an error without a cause. The
 * provider masks the script's secrets in each (OBS-015).
 */
export function errorCauses(error: unknown): CapturedList | undefined {
  const causes: string[] = [];
  const seen = new Set<unknown>([error]);
  const follow = (value: unknown, depth: number): void => {
    if (depth > CAUSE_DEPTH || value === undefined || value === null || seen.has(value)) {
      return;
    }
    seen.add(value);
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
      causes.push(String(value));
      return;
    }
    if (typeof value !== 'object') {
      return;
    }
    const text = said(value);
    if (text !== undefined) {
      causes.push(text);
    }
    if (value instanceof AggregateError) {
      for (const inner of value.errors as unknown[]) {
        follow(inner, depth + 1);
      }
    }
    follow((value as { cause?: unknown }).cause, depth + 1);
  };
  if (typeof error === 'object' && error !== null) {
    if (error instanceof AggregateError) {
      for (const inner of error.errors as unknown[]) {
        follow(inner, 1);
      }
    }
    follow((error as { cause?: unknown }).cause, 1);
  }
  return causes.length === 0 ? undefined : new CapturedList(causes);
}

function isBinary(value: unknown): value is ArrayBufferView | ArrayBuffer | Blob {
  return (
    ArrayBuffer.isView(value) || value instanceof ArrayBuffer || (typeof Blob !== 'undefined' && value instanceof Blob)
  );
}

// Whether a value is a stream, a web one or Node's, which capture never reads.
function isStream(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { getReader, pipe } = value as { getReader?: unknown; pipe?: unknown };
  return typeof getReader === 'function' || typeof pipe === 'function';
}

// A content type without its parameters, such as its charset.
function mediaType(contentType: string | undefined): string | undefined {
  const type = contentType?.split(';', 1)[0]?.trim();
  return type === undefined || type === '' ? undefined : type;
}

/**
 * A body as a span captures it (OBS-014, OBS-016), from the value a component
 * already holds, never by reading or copying a stream: bytes as their type
 * and size, `‹binary application/pdf, 48213 bytes›`, or `‹binary 1 byte›`; a stream as its type
 * only, `‹stream text/event-stream›`, unread; an empty string as nothing;
 * and anything else as it is, which the provider writes as JSON, masks and
 * cuts.
 *
 * @param contentType The body's content type, if the component knows it,
 *   such as its `content-type` header.
 */
export function capturedBody(body: unknown, contentType?: string): unknown {
  if (body === '') {
    return undefined;
  }
  const type = mediaType(contentType);
  if (isBinary(body)) {
    const size = body instanceof Blob ? body.size : body.byteLength;
    const shown = type ?? (body instanceof Blob && body.type !== '' ? body.type : undefined);
    const bytes = size === 1 ? '1 byte' : `${size} bytes`;
    return shown === undefined ? `‹binary ${bytes}›` : `‹binary ${shown}, ${bytes}›`;
  }
  if (isStream(body)) {
    return type === undefined ? '‹stream›' : `‹stream ${type}›`;
  }
  return body;
}
