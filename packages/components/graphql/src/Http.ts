/** GraphQL over HTTP's media type for responses, which a client that follows its draft names in `Accept`. */
export const GRAPHQL_RESPONSE_JSON = 'application/graphql-response+json';

/** JSON's media type, of requests, and of responses to clients that predate GraphQL over HTTP's draft. */
export const APPLICATION_JSON = 'application/json';

/** The media types a response is sent with. */
export type ResponseMediaType = typeof GRAPHQL_RESPONSE_JSON | typeof APPLICATION_JSON;

/** What a client sends as `Accept` that doesn't know which of the two a server sends, as the draft asks. */
export const CLIENT_ACCEPT = `${GRAPHQL_RESPONSE_JSON}, ${APPLICATION_JSON};q=0.9`;

/** Status 294, Partial Success, of a response with errors, with `application/graphql-response+json`. */
export const PARTIAL_SUCCESS = 294;

// A media type, or a range of them, as a header gives it, with its
// parameters by lower-case name.
type MediaRange = {
  readonly type: string;
  readonly parameters: ReadonlyMap<string, string>;
};

function parseMediaRange(text: string): MediaRange {
  const [type = '', ...rest] = text.split(';');
  const parameters = new Map<string, string>();
  for (const parameter of rest) {
    const equals = parameter.indexOf('=');
    if (equals > 0) {
      const value = parameter.slice(equals + 1).trim();
      parameters.set(
        parameter.slice(0, equals).trim().toLowerCase(),
        value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value,
      );
    }
  }
  return { type: type.trim().toLowerCase(), parameters };
}

// Whether a charset is UTF-8's, which GraphQL over HTTP assumes when none is given.
function isUtf8(charset: string | undefined): boolean {
  return charset === undefined || /^utf-?8$/i.test(charset);
}

/**
 * The media type of a request's `Content-Type`, in lower case, without its
 * parameters. Undefined for none.
 */
export function mediaTypeOf(contentType: string | undefined): string | undefined {
  if (contentType === undefined || contentType.trim() === '') {
    return undefined;
  }
  return parseMediaRange(contentType).type;
}

/** Whether a request's body is JSON, as GraphQL over HTTP sends it: `application/json`, in UTF-8. */
export function isJsonRequest(contentType: string | undefined): boolean {
  if (contentType === undefined) {
    return false;
  }
  const range = parseMediaRange(contentType);
  return range.type === APPLICATION_JSON && isUtf8(range.parameters.get('charset'));
}

/**
 * The media type to answer a request with, from its `Accept` header:
 * `application/graphql-response+json` when the header names it, at a quality
 * no lower than that of `application/json`; `application/json` when it takes
 * that, by name or by a range, such as `*\/*`, or when there is no header.
 * Undefined when it takes neither, which is answered 406.
 */
export function chooseMediaType(accept: string | undefined): ResponseMediaType | undefined {
  if (accept === undefined || accept.trim() === '') {
    return APPLICATION_JSON;
  }
  // The quality of each of the two, from the most specific range that
  // matches it, and whether it is named rather than matched by a range.
  const best = new Map<ResponseMediaType, { quality: number; specificity: number }>();
  for (const part of accept.split(',')) {
    const range = parseMediaRange(part);
    if (range.type === '' || !isUtf8(range.parameters.get('charset'))) {
      continue;
    }
    const q = range.parameters.get('q');
    const quality = q === undefined ? 1 : Number(q);
    if (!Number.isFinite(quality)) {
      continue;
    }
    for (const type of [GRAPHQL_RESPONSE_JSON, APPLICATION_JSON] as const) {
      const specificity = range.type === type ? 2 : range.type === 'application/*' ? 1 : range.type === '*/*' ? 0 : -1;
      const known = best.get(type);
      if (specificity >= 0 && (known === undefined || specificity > known.specificity)) {
        best.set(type, { quality, specificity });
      }
    }
  }
  const graphql = best.get(GRAPHQL_RESPONSE_JSON);
  const json = best.get(APPLICATION_JSON);
  if (graphql?.specificity === 2 && graphql.quality > 0 && graphql.quality >= (json?.quality ?? 0)) {
    return GRAPHQL_RESPONSE_JSON;
  }
  if (json !== undefined && json.quality > 0) {
    return APPLICATION_JSON;
  }
  if (graphql !== undefined && graphql.quality > 0) {
    return GRAPHQL_RESPONSE_JSON;
  }
  return undefined;
}

/** The parameters of a GraphQL request, as its body gives them. */
export type GraphqlRequestParams = {
  /** The document. */
  readonly query: string;
  /** The operation to run, for a document of several. Undefined for none. */
  readonly operationName: string | undefined;
  /** The values of the operation's variables, by name. Undefined for none. */
  readonly variables: Readonly<Record<string, unknown>> | undefined;
  /** What the client adds, which the listener reads and ignores. Undefined for none. */
  readonly extensions: Readonly<Record<string, unknown>> | undefined;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the parameters of a request from its body, as JSON parsed it, which
 * must be an object: `query`, a text, `operationName`, a text or `null`, and
 * `variables` and `extensions`, objects or `null`. Others are ignored, as
 * GraphQL over HTTP says.
 *
 * @returns The parameters, or what is wrong with them, for a body that isn't
 *   a GraphQL request, which is answered 422.
 */
export function readRequestParams(body: unknown): GraphqlRequestParams | { readonly problems: readonly string[] } {
  if (!isRecord(body)) {
    return { problems: ["The body must be a JSON object, of the request's query, operationName and variables"] };
  }
  const { query, operationName, variables, extensions } = body;
  const problems: string[] = [];
  if (typeof query !== 'string') {
    problems.push('query must be a text, the GraphQL document');
  }
  if (operationName !== undefined && operationName !== null && typeof operationName !== 'string') {
    problems.push('operationName must be a text, or null');
  }
  for (const [name, value] of [
    ['variables', variables],
    ['extensions', extensions],
  ] as const) {
    if (value !== undefined && value !== null && !isRecord(value)) {
      problems.push(`${name} must be an object, or null`);
    }
  }
  if (problems.length > 0 || typeof query !== 'string') {
    return { problems };
  }
  return {
    query,
    operationName: typeof operationName === 'string' ? operationName : undefined,
    variables: isRecord(variables) ? variables : undefined,
    extensions: isRecord(extensions) ? extensions : undefined,
  };
}

/**
 * The status of an operation's response: 200, or 294 for one with errors
 * with `application/graphql-response+json`, as GraphQL over HTTP's draft
 * says. With `application/json`, a response with errors is 200 too, for the
 * clients that predate the draft, as its notes recommend.
 */
export function responseStatus(errors: number, mediaType: ResponseMediaType): number {
  return errors > 0 && mediaType === GRAPHQL_RESPONSE_JSON ? PARTIAL_SUCCESS : 200;
}

/** A GraphQL response, as a client reads it. */
export type GraphqlResponse = {
  /** `null` for a response without data. */
  readonly data: unknown;
  /** Empty for a response without errors. */
  readonly errors: readonly unknown[];
  /** Empty for a response without extensions. */
  readonly extensions: Readonly<Record<string, unknown>>;
};

/**
 * Reads a response's body, as JSON parsed it, as GraphQL's: an object with
 * `data`, an object or `null`, or `errors`, a list, or both, and
 * `extensions`, an object, if any, sent as JSON, with
 * `application/graphql-response+json` or `application/json`, whatever its
 * status, since many servers answer an error with a status of 400 and such a
 * body.
 *
 * @returns The response, or undefined for one that isn't GraphQL's, such as
 *   a proxy's page.
 */
export function readResponse(contentType: string | undefined, body: unknown): GraphqlResponse | undefined {
  const type = mediaTypeOf(contentType);
  if (type !== GRAPHQL_RESPONSE_JSON && type !== APPLICATION_JSON) {
    return undefined;
  }
  if (!isRecord(body) || (!Object.hasOwn(body, 'data') && !Object.hasOwn(body, 'errors'))) {
    return undefined;
  }
  const { data, errors, extensions } = body;
  if (data !== undefined && data !== null && !isRecord(data)) {
    return undefined;
  }
  if (errors !== undefined && !Array.isArray(errors)) {
    return undefined;
  }
  if (extensions !== undefined && !isRecord(extensions)) {
    return undefined;
  }
  return {
    data: data ?? null,
    errors: (errors as readonly unknown[] | undefined) ?? [],
    extensions: extensions ?? {},
  };
}
