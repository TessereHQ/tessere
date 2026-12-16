import { HttpConnectorMethod } from '@tessere/connector-http';
import type { HttpCallOptions, HttpConnectorHeaders, HttpConnectorRequest } from '@tessere/connector-http';
import {
  checkBody,
  checkParameter,
  compileOperation,
  Compiler,
  cookieHeader,
  encode,
  encodeForm,
  errorsOf,
  expandPath,
  isJson,
  isReadable,
  isRecord,
  matchOf,
  mediaKey,
  nameOf,
  operationsOf,
  pathNames,
  queryPairs,
  valueAt,
} from '@tessere/openapi';
import type {
  CheckError,
  CompiledBody,
  CompiledOperation,
  CompiledParameter,
  OpenApiDocument,
  Operation,
  ParameterLocation,
  Place,
} from '@tessere/openapi';
import { Problem } from './Errors';

/**
 * The request of a call: what a `ConnectorStep` gives in its `options`. It
 * names its operation by `operationId`, or else by `method` and `path`.
 */
export type OpenApiConnectorRequest = {
  /** The operationId of the operation, as the document gives it. */
  operationId?: string | undefined;
  /** The method of an operation that is named by its path. */
  method?: string | undefined;
  /** The path of the operation as the document writes it, such as `/stock/{item}`. */
  path?: string | undefined;
  /** The path parameters, by name. */
  params?: Readonly<Record<string, unknown>> | undefined;
  /** The query parameters, by name. A list or an object is written as the document says. */
  query?: Readonly<Record<string, unknown>> | undefined;
  /** Header names and values, which replace the connector's of the same name. */
  headers?: Readonly<Record<string, unknown>> | undefined;
  /** The cookie parameters, by name. */
  cookies?: Readonly<Record<string, unknown>> | undefined;
  /** Sent as the media type the operation documents. */
  body?: unknown;
};

/** A request that matches the document, as the HTTP connector sends it. */
export type PreparedCall = {
  readonly request: HttpConnectorRequest;
  readonly options: HttpCallOptions;
};

/** A request that doesn't match the document, with what is wrong with each value. */
export type RefusedCall = { readonly errors: readonly CheckError[] };

const ORDER: readonly CheckError['in'][] = ['path', 'query', 'header', 'cookie', 'body'];

const FORM = 'application/x-www-form-urlencoded';

const NAMING = 'A request names its operation with operationId, or else with method and path';

// How many names a message lists before it says how many more there are.
const LISTED = 20;

// Whether the HTTP connector can send a body of a media type: JSON, text, or
// a form.
function isSendable(type: string): boolean {
  return isReadable(type) || type === FORM;
}

function listed(names: readonly string[]): string {
  if (names.length === 0) {
    return 'none';
  }
  const more = names.length - LISTED;
  return more > 0 ? `${names.slice(0, LISTED).join(', ')} and ${more} more` : names.join(', ');
}

// A value as the JSON it is sent as, so that what is checked is what is
// sent: a date is its text, and a property that is undefined isn't there.
// Not ok for a value JSON can't hold, such as one that refers to itself.
function jsonOf(value: unknown): { ok: true; value: unknown } | { ok: false } {
  try {
    const text = JSON.stringify(value) as string | undefined;
    return { ok: true, value: text === undefined ? undefined : (JSON.parse(text) as unknown) };
  } catch {
    return { ok: false };
  }
}

// An error of a whole place of a request, such as its `query`.
function placeError(where: CheckError['in'], code: string, message: string): CheckError {
  return { in: where, path: '', pointer: '', problems: [{ code, message }] };
}

function lowerCaseKeys<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
}

// A path as a pattern that matches the paths a request to it has, for the
// hint to a path written with its values.
function patternOf(template: string): RegExp {
  const escaped = template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^{}]*\}/g, '[^/]+');
  return new RegExp(`^${escaped}$`);
}

// The names of the document's API keys that a request gives in its query or
// its cookies. The connector doesn't apply the document's `security`, so a
// script gives a key itself, where the operation declares no such parameter.
function apiKeysOf(data: Readonly<Record<string, unknown>>): Record<'query' | 'cookie', Set<string>> {
  const keys = { query: new Set<string>(), cookie: new Set<string>() };
  const schemes = valueAt(data, '/components/securitySchemes');
  for (const entry of isRecord(schemes) ? Object.values(schemes) : []) {
    const scheme =
      isRecord(entry) && typeof entry.$ref === 'string' && entry.$ref.startsWith('#')
        ? valueAt(data, entry.$ref.slice(1))
        : entry;
    if (
      isRecord(scheme) &&
      scheme.type === 'apiKey' &&
      typeof scheme.name === 'string' &&
      (scheme.in === 'query' || scheme.in === 'cookie')
    ) {
      keys[scheme.in].add(scheme.name);
    }
  }
  return keys;
}

// The media type a body is sent as when the request names none: the
// operation's first JSON one, else JSON where a range of it is documented,
// else the first that can be sent.
function mediaTypeFor(operation: Operation, body: CompiledBody): string {
  const types = body.content.map(({ type }) => type).filter((type) => !type.includes('*'));
  const chosen =
    types.find(isJson) ??
    (matchOf(body.content, 'application/json') === undefined ? undefined : 'application/json') ??
    types.find(isSendable);
  if (chosen === undefined) {
    throw new Problem(
      'OPENAPI_UNSUPPORTED_OPERATION',
      `The operation ${nameOf(operation)} takes a body of ${listed(body.content.map(({ type }) => type))}, which the connector can't send: it sends JSON, text and form bodies`,
    );
  }
  return chosen;
}

/**
 * The operations of a document, as a call finds them, and what turns a
 * request into a call: each parameter written as its style says, and the
 * request checked against the document as a server that follows it would
 * read it. What an operation needs for that is compiled on its first call.
 */
export class Operations {
  /** How many operations the document has. */
  readonly count: number;
  private readonly byId = new Map<string, Operation>();
  private readonly byRoute = new Map<string, Operation>();
  private readonly all: readonly Operation[];
  private readonly compiled = new Map<Operation, CompiledOperation>();
  private readonly compiler: Compiler;
  private readonly apiKeys: Record<'query' | 'cookie', Set<string>>;

  /** @param document A document that `readDocument` checked. */
  constructor(document: OpenApiDocument) {
    this.all = operationsOf(document.data);
    this.count = this.all.length;
    for (const operation of this.all) {
      if (operation.id !== undefined) {
        this.byId.set(operation.id, operation);
      }
      this.byRoute.set(`${operation.method} ${operation.path}`, operation);
    }
    this.compiler = new Compiler(document);
    this.apiKeys = apiKeysOf(document.data);
  }

  /**
   * The operation a request names.
   *
   * @throws Problem if it names none, or one the document doesn't have.
   */
  find(request: OpenApiConnectorRequest): Operation {
    const { operationId, method, path } = request;
    if (operationId !== undefined) {
      if (typeof operationId !== 'string' || method !== undefined || path !== undefined) {
        throw new Problem('OPENAPI_INVALID_REQUEST', NAMING);
      }
      const found = this.byId.get(operationId);
      if (found === undefined) {
        throw new Problem(
          'OPENAPI_UNKNOWN_OPERATION',
          `The document has no operation '${operationId}'. Available: ${listed([...this.byId.keys()])}`,
        );
      }
      return found;
    }
    if (typeof method !== 'string' || typeof path !== 'string') {
      throw new Problem('OPENAPI_INVALID_REQUEST', NAMING);
    }
    const upper = method.toUpperCase();
    const found = this.byRoute.get(`${upper} ${path}`);
    if (found === undefined) {
      throw new Problem(
        'OPENAPI_UNKNOWN_OPERATION',
        `The document has no operation ${upper} ${path}${this.hint(upper, path)}`,
      );
    }
    return found;
  }

  /**
   * A request as the HTTP connector sends it, or what is wrong with it.
   *
   * @param defaults The headers the connector sends with every call, which
   *   count for the header parameters the operation declares.
   * @throws Problem if the connector can't call the operation at all.
   */
  prepare(
    operation: Operation,
    request: OpenApiConnectorRequest,
    defaults: HttpConnectorHeaders = {},
  ): PreparedCall | RefusedCall {
    const compiled = this.compiledFor(operation);
    const found = new Map<CheckError['in'], CheckError[]>(ORDER.map((where) => [where, []]));
    const add = (errors: readonly CheckError[]) => {
      errors.forEach((error) => found.get(error.in)?.push(error));
    };
    // Each place of the request, as JSON data, by the names of what it holds.
    const read = (value: unknown, where: ParameterLocation, name: string): Record<string, unknown> => {
      if (value === undefined || value === null) {
        return {};
      }
      const json = isRecord(value) ? jsonOf(value) : { ok: false as const };
      if (!json.ok || !isRecord(json.value)) {
        add([placeError(where, 'type', `${name} must be an object of values that JSON can hold`)]);
        return {};
      }
      return json.value;
    };
    const given: Record<ParameterLocation, Record<string, unknown>> = {
      path: read(request.params, 'path', 'params'),
      query: read(request.query, 'query', 'query'),
      header: lowerCaseKeys(read(request.headers, 'header', 'headers')),
      cookie: read(request.cookies, 'cookie', 'cookies'),
    };
    const headers: Record<string, unknown> = { ...lowerCaseKeys(defaults), ...given.header };

    // What is sent: the texts of the path's parameters, the query's keys and
    // values, the headers, and the cookies.
    const texts: Record<string, string> = {};
    const pairs: [string, string][] = [];
    const sent: HttpConnectorHeaders = {};
    const cookies: [string, string][] = [];

    // The parameters the operation declares, and those its path names
    // without declaring them, which are texts: each written as its style
    // says, and checked as a server reads it back.
    const names = new Set(
      compiled.parameters.filter(({ parameter }) => parameter.in === 'path').map(({ parameter }) => parameter.name),
    );
    const parameters: CompiledParameter[] = [
      ...compiled.parameters,
      ...pathNames(operation.path)
        .filter((name) => !names.has(name))
        .map((name) => ({ parameter: { name, in: 'path' as const, required: true, style: 'simple', explode: false } })),
    ];
    const declared: Record<ParameterLocation, Set<string>> = {
      path: new Set(),
      query: new Set(),
      header: new Set(),
      cookie: new Set(),
    };
    for (const entry of parameters) {
      const { parameter } = entry;
      const key = parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name;
      declared[parameter.in].add(key);
      const source = parameter.in === 'header' ? headers : given[parameter.in];
      const place: Place = { in: parameter.in, name: parameter.name, what: parameter.name };
      const encoded = encode(
        parameter,
        Object.hasOwn(source, key) ? source[key] : undefined,
        entry.schema,
        this.compiler.resolve,
      );
      if (!encoded.ok) {
        add(errorsOf([{ keys: [], code: encoded.code, text: encoded.text }], place));
        continue;
      }
      const checked = checkParameter(entry, encoded.raw, this.compiler);
      add(checked.errors);
      const { raw } = encoded;
      if (checked.errors.length > 0 || raw === undefined) {
        continue;
      }
      if (parameter.in === 'query') {
        pairs.push(...queryPairs(parameter, raw));
      } else if (typeof raw === 'string') {
        if (parameter.in === 'path') {
          texts[parameter.name] = raw;
        } else if (parameter.in === 'header') {
          sent[key] = raw;
        } else {
          cookies.push([parameter.name, raw]);
        }
      }
    }

    // What the request gives beside them. A name the operation doesn't
    // declare is most often a mistake, so it is refused, except a header,
    // which a request may always add, and an API key of the document.
    for (const where of ['path', 'query', 'cookie'] as const) {
      for (const [name, value] of Object.entries(given[where])) {
        if (declared[where].has(name)) {
          continue;
        }
        const place: Place = { in: where, name, what: name };
        const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined;
        if (where === 'path' || !this.apiKeys[where].has(name)) {
          const available = listed([...declared[where]]);
          add(
            errorsOf(
              [
                {
                  keys: [],
                  code: 'unknown',
                  text: `is not a ${where} parameter of the operation. Available: ${available}`,
                },
              ],
              place,
            ),
          );
        } else if (text === undefined) {
          add(errorsOf([{ keys: [], code: 'type', text: 'must be a string' }], place));
        } else if (where === 'query') {
          pairs.push([name, text]);
        } else {
          cookies.push([name, text]);
        }
      }
    }
    for (const [name, value] of Object.entries(given.header)) {
      if (declared.header.has(name) || value === null) {
        continue;
      }
      if (typeof value === 'string') {
        sent[name] = value;
      } else if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string')) {
        sent[name] = value;
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        sent[name] = String(value);
      } else {
        add(errorsOf([{ keys: [], code: 'type', text: 'must be a string' }], { in: 'header', name, what: name }));
      }
    }

    const body = this.body(operation, compiled, request.body, headers['content-type'], add);

    const errors = ORDER.flatMap((where) => found.get(where) ?? []);
    if (errors.length > 0) {
      return { errors };
    }
    if (cookies.length > 0) {
      const before = sent.cookie;
      const own = cookieHeader(cookies);
      sent.cookie = typeof before === 'string' && before !== '' ? `${before}; ${own}` : own;
    }
    if (body !== undefined && mediaKey(headers['content-type']) === '') {
      sent['content-type'] = body.type;
    }
    return {
      request: {
        method: HttpConnectorMethod[operation.method as keyof typeof HttpConnectorMethod],
        path: expandPath(operation.path, texts),
        headers: sent,
        ...(body === undefined ? {} : { body: body.value }),
      },
      options: {
        query: pairs,
        eventPath: operation.path,
        eventFields: operation.id === undefined ? {} : { operationId: operation.id },
        ...(operation.id === undefined ? {} : { spanAttributes: { 'tessere.operation.id': operation.id } }),
      },
    };
  }

  // The body a request sends, and its media type, once it is checked:
  // undefined for a request without one, and for one with a problem, which
  // `add` is given.
  private body(
    operation: Operation,
    compiled: CompiledOperation,
    value: unknown,
    contentType: unknown,
    add: (errors: readonly CheckError[]) => void,
  ): { type: string; value: unknown } | undefined {
    const given = value !== undefined && value !== null;
    const documented = compiled.body;
    if (documented === undefined) {
      if (given) {
        add([placeError('body', 'unknown', 'The body is not allowed: the operation has none in the document')]);
      }
      return undefined;
    }
    const written = mediaKey(contentType);
    const type = written !== '' || !given ? written : mediaTypeFor(operation, documented);
    let body = value;
    if (given && type === 'text/plain') {
      if (typeof value !== 'string') {
        add([placeError('body', 'type', 'The body must be a string, for the media type text/plain')]);
        return undefined;
      }
    } else if (given) {
      const json = jsonOf(value);
      if (!json.ok || json.value === undefined) {
        add([placeError('body', 'type', 'The body must be a value that JSON can hold')]);
        return undefined;
      }
      body = json.value;
    }
    const checked = checkBody(documented, body, type, this.compiler, isSendable);
    add(checked.errors);
    if (!given || checked.errors.length > 0) {
      return undefined;
    }
    if (type === FORM) {
      // Written here as its media type's encoding says, and sent as text.
      const media = matchOf(documented.content, type);
      const form = encodeForm(body, media?.schema, media?.encoding, this.compiler.resolve);
      if (!form.ok) {
        add(errorsOf(form.found, { in: 'body', what: 'The body' }));
        return undefined;
      }
      return { type, value: form.text };
    }
    return { type, value: body };
  }

  private compiledFor(operation: Operation): CompiledOperation {
    let compiled = this.compiled.get(operation);
    if (compiled === undefined) {
      try {
        // Without defaults: a request is sent as the script wrote it.
        compiled = compileOperation(operation, this.compiler, { defaults: false });
      } catch (error) {
        throw new Problem(
          'OPENAPI_UNSUPPORTED_OPERATION',
          `The operation ${nameOf(operation)} can't be called: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      this.compiled.set(operation, compiled);
    }
    return compiled;
  }

  // What may be meant by a method and path the document doesn't have: the
  // path it writes for a path given with its values, or the methods it has
  // for the path.
  private hint(method: string, path: string): string {
    const meant = this.all.find((operation) => operation.method === method && patternOf(operation.path).test(path));
    if (meant !== undefined) {
      return `. Write the path as the document does, ${meant.path}, with its parameters in params`;
    }
    const methods = this.all.filter((operation) => operation.path === path).map((operation) => operation.method);
    return methods.length === 0 ? '' : `. It has ${listed(methods)} for that path`;
  }
}
