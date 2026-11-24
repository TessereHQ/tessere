import type { ValidateFunction } from 'ajv';
import type {
  CheckError,
  HttpRequest,
  HttpResponse,
  IRouteCheck,
  RequestCheckResult,
  ResponseCheckResult,
  ResponseOrigin,
} from '@tessere/listener-http';
import type { Compiler } from './Compiler';
import { errorsOf } from './Explain';
import type { Place } from './Explain';
import type {
  DocumentedResponse,
  MediaType,
  Operation,
  Parameter,
  ParameterLocation,
  ResponseHeader,
} from './Operations';
import { cookiesOf, decode, rawValueOf } from './Parameters';
import { isRecord } from './Pointer';
import type { Direction } from './Schemas';

/** A request as the handlers of an operation read it, once the listener has checked it (section 4 of the proposal). */
export type OpenApiRequest = Omit<HttpRequest, 'params' | 'query' | 'headers'> & {
  /** The path parameters, by the document's names, of the types the document gives them. */
  params: Record<string, unknown>;
  /** The query parameters: those the document declares of their types, with their defaults. */
  query: Record<string, unknown>;
  /** The headers, by lower-case name: those the document declares of their types, with their defaults. */
  headers: Record<string, unknown>;
  /** The cookies, by name: those the document declares of their types, with their defaults. */
  cookies: Record<string, unknown>;
  /** The operationId of the operation the request is for. */
  operation: string | undefined;
};

// A place of the document, compiled: its schema, as the copy for its
// direction has it, and a validator for it. Both undefined for a place
// without a schema, whose values aren't checked.
type Compiled = { readonly schema?: unknown; readonly validate?: ValidateFunction | undefined };

type CompiledParameter = Compiled & { readonly parameter: Parameter };
type CompiledMedia = Compiled & { readonly type: string };
type CompiledHeader = Compiled & { readonly header: ResponseHeader };
type CompiledResponse = {
  readonly key: string;
  readonly headers: readonly CompiledHeader[];
  readonly content?: readonly CompiledMedia[] | undefined;
};

const ORDER: readonly CheckError['in'][] = ['path', 'query', 'header', 'cookie', 'body'];

/** Whether a media type is one whose body the listener reads as JSON. */
export function isJson(type: string): boolean {
  return type === 'application/json' || /^[^/]+\/[^;]+\+json$/.test(type);
}

/** Whether the listener reads bodies of a media type: JSON, or text. */
export function isReadable(type: string): boolean {
  return isJson(type) || type === 'text/plain';
}

/** A media type's type, without its parameters, in lower case. */
export function mediaKey(type: unknown): string {
  return typeof type === 'string' ? (type.split(';', 1)[0] ?? '').trim().toLowerCase() : '';
}

// The documented media type that a type matches: itself, else a range of
// it, such as application/*, else */*.
function matchOf<T extends { readonly type: string }>(content: readonly T[], type: string): T | undefined {
  const range = `${type.split('/', 1)[0] ?? ''}/*`;
  return (
    content.find((media) => media.type === type) ??
    content.find((media) => media.type === range) ??
    content.find((media) => media.type === '*/*')
  );
}

/** The documented response for a status: its own, its range's, such as 4XX, or the default. */
export function documentedFor<T extends { readonly key: string }>(
  responses: readonly T[],
  status: number,
): T | undefined {
  return (
    responses.find(({ key }) => key === String(status)) ??
    responses.find(({ key }) => key === `${Math.floor(status / 100)}XX`) ??
    responses.find(({ key }) => key === 'DEFAULT')
  );
}

function contentTypeError(types: readonly string[], where: string): CheckError {
  return {
    in: 'header',
    name: 'content-type',
    path: '',
    pointer: '/content-type',
    problems: [
      {
        code: 'contentType',
        message:
          types.length === 0
            ? `${where} has no body in the document`
            : `content-type must be one of ${types.join(', ')}`,
        allowed: types,
      },
    ],
  };
}

function requiredError(place: Place): CheckError {
  return {
    in: place.in,
    ...(place.name === undefined ? {} : { name: place.name }),
    path: '',
    pointer: place.name === undefined ? '' : `/${place.name.replaceAll('~', '~0').replaceAll('/', '~1')}`,
    problems: [{ code: 'required', message: `${place.what} is required` }],
  };
}

function lowerCaseKeys<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
}

/**
 * Compiles the places of an operation that a check reads: its parameters'
 * and its body's schemas, and with `checkResponses`, its responses'.
 *
 * @throws Error if a schema can't be compiled, naming where it is.
 */
export function compileOperation(
  operation: Operation,
  compiler: Compiler,
  checkResponses: boolean,
): {
  parameters: CompiledParameter[];
  body?: { required: boolean; content: CompiledMedia[] } | undefined;
  responses: CompiledResponse[];
} {
  const place = (direction: Direction, pointer: string | undefined): Compiled => {
    if (pointer === undefined) {
      return {};
    }
    try {
      return { schema: compiler.schemaAt(direction, pointer), validate: compiler.compile(direction, pointer) };
    } catch (error) {
      throw new Error(
        `The schema at ${pointer} can't be compiled: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };
  const media = (direction: Direction, content: readonly MediaType[]): CompiledMedia[] =>
    content.map(({ type, schema }) => ({ type, ...place(direction, schema) }));
  return {
    parameters: operation.parameters.map((parameter) => ({ parameter, ...place('request', parameter.schema) })),
    body:
      operation.body === undefined
        ? undefined
        : { required: operation.body.required, content: media('request', operation.body.content) },
    responses: checkResponses
      ? operation.responses.map((response: DocumentedResponse) => ({
          key: response.key,
          headers: response.headers.map((header) => ({ header, ...place('response', header.schema) })),
          content: response.content === undefined ? undefined : media('response', response.content),
        }))
      : [],
  };
}

/**
 * A route's check for an operation (sections 5 and 8 of the proposal): its
 * requests, before its handlers, and with `checkResponses`, the responses its
 * responders give. An operation that no route implements is answered with
 * 501.
 */
export class OperationCheck implements IRouteCheck {
  readonly checkResponse?: (response: HttpResponse, origin: ResponseOrigin) => Promise<ResponseCheckResult>;
  private readonly compiled: ReturnType<typeof compileOperation>;

  /**
   * @param aliases The name the route gives each path parameter whose name
   *   its router can't read, by the document's name.
   * @throws Error if a schema of the operation can't be compiled.
   */
  constructor(
    private readonly operation: Operation,
    private readonly compiler: Compiler,
    private readonly aliases: ReadonlyMap<string, string>,
    private readonly options: { readonly implemented: boolean; readonly checkResponses: boolean },
  ) {
    this.compiled = compileOperation(operation, compiler, options.checkResponses && options.implemented);
    if (options.checkResponses) {
      this.checkResponse = (response, origin) => Promise.resolve(this.response(response, origin));
    }
  }

  checkRequest(request: HttpRequest): Promise<RequestCheckResult> {
    return Promise.resolve(this.request(request));
  }

  private request(request: HttpRequest): RequestCheckResult {
    if (!this.options.implemented) {
      return { kind: 'unimplemented' };
    }
    const { explainer, resolve } = this.compiler;
    const found = new Map<CheckError['in'], CheckError[]>(ORDER.map((where) => [where, []]));
    const add = (...errors: CheckError[]) => {
      errors.forEach((error) => found.get(error.in)?.push(error));
    };
    let statusCode = 400;

    // The body, against the media type it is of.
    const { body } = this.compiled;
    const given = request.body !== null && request.body !== undefined;
    if (body !== undefined && !given && body.required) {
      add(requiredError({ in: 'body', what: 'The body' }));
    } else if (body !== undefined && given) {
      const type = mediaKey(request.headers['content-type']);
      const media = matchOf(body.content, type);
      if (media === undefined || !isReadable(type)) {
        statusCode = 415;
        add(
          contentTypeError(
            body.content.map(({ type: documented }) => documented),
            'The request',
          ),
        );
      } else if (media.validate !== undefined && !media.validate(request.body)) {
        add(...errorsOf(explainer.explain(media.schema, request.body), { in: 'body', what: 'The body' }));
      }
    }

    // The parameters: decoded, converted, defaulted and checked.
    const cookies = cookiesOf(request.headers.cookie);
    const values: Record<ParameterLocation, Record<string, unknown>> = { path: {}, query: {}, header: {}, cookie: {} };
    for (const { parameter, schema, validate } of this.compiled.parameters) {
      const place: Place = { in: parameter.in, name: parameter.name, what: parameter.name };
      const raw = rawValueOf(parameter, schema, resolve, { ...request, cookies }, this.aliases.get(parameter.name));
      if (raw === undefined) {
        const fallback = isRecord(schema) ? defaultOf(schema, resolve) : undefined;
        if (parameter.required) {
          add(requiredError(place));
        } else if (fallback !== undefined) {
          values[parameter.in][parameter.name] = structuredClone(fallback);
        }
        continue;
      }
      const decoded = decode(parameter, raw, schema, resolve);
      if (!decoded.ok) {
        add(...errorsOf([{ keys: [], code: 'type', text: decoded.text }], place));
      } else if (validate !== undefined && !validate(decoded.value)) {
        add(...errorsOf(explainer.explain(schema, decoded.value), place));
      } else {
        values[parameter.in][parameter.name] = decoded.value;
      }
    }

    const errors = ORDER.flatMap((where) => found.get(where) ?? []);
    if (errors.length > 0) {
      return { kind: 'rejected', statusCode, errors };
    }
    const accepted: OpenApiRequest = {
      ...request,
      params: values.path,
      query: { ...request.query, ...values.query },
      headers: { ...request.headers, ...lowerCaseKeys(values.header) },
      cookies: { ...cookies, ...values.cookie },
      operation: this.operation.id,
    };
    return { kind: 'accepted', request: accepted };
  }

  private response(response: HttpResponse, origin: ResponseOrigin): ResponseCheckResult {
    const documented = documentedFor(this.compiled.responses, response.statusCode);
    if (documented === undefined) {
      // A response the listener gives itself, for a status the operation
      // doesn't document, isn't the script's to answer for.
      if (origin === 'replacement') {
        return { kind: 'accepted' };
      }
      const keys = this.compiled.responses.map(({ key }) => key.toLowerCase());
      return {
        kind: 'rejected',
        errors: [
          {
            in: 'status',
            path: '',
            pointer: '',
            problems: [
              {
                code: 'status',
                message: `The status ${response.statusCode} is not in the document. It documents: ${keys.join(', ')}`,
                documented: keys,
              },
            ],
          },
        ],
      };
    }
    const { explainer, resolve } = this.compiler;
    const errors: CheckError[] = [];
    const headers = lowerCaseKeys(response.headers);
    for (const { header, schema, validate } of documented.headers) {
      const place: Place = { in: 'header', name: header.name, what: header.name };
      const text = headers[header.name.toLowerCase()];
      if (text === undefined) {
        if (header.required) {
          errors.push(requiredError(place));
        }
        continue;
      }
      const parameter: Parameter = {
        name: header.name,
        in: 'header',
        required: header.required,
        style: 'simple',
        explode: false,
        mediaType: header.mediaType,
      };
      const decoded = decode(parameter, text, schema, resolve);
      if (!decoded.ok) {
        errors.push(...errorsOf([{ keys: [], code: 'type', text: decoded.text }], place));
      } else if (validate !== undefined && !validate(decoded.value)) {
        errors.push(...errorsOf(explainer.explain(schema, decoded.value), place));
      }
    }
    errors.push(...this.responseBody(response, documented, headers));
    return errors.length === 0 ? { kind: 'accepted' } : { kind: 'rejected', errors };
  }

  // What is wrong with a response's body: one where the document has none,
  // or none where it has one, or one of a media type it doesn't have, or
  // that doesn't match its schema.
  private responseBody(
    response: HttpResponse,
    documented: CompiledResponse,
    headers: Readonly<Record<string, unknown>>,
  ): CheckError[] {
    const given = response.body !== undefined;
    const { content } = documented;
    if (content === undefined) {
      return given ? [contentTypeError([], 'The response')] : [];
    }
    if (!given) {
      return [requiredError({ in: 'body', what: 'The body' })];
    }
    // The media type the response is sent with: the responder's, or else
    // the one the listener gives its body (LHTTP-008).
    const type =
      mediaKey(headers['content-type']) || (typeof response.body === 'string' ? 'text/plain' : 'application/json');
    const media = matchOf(content, type);
    if (media === undefined) {
      return [
        contentTypeError(
          content.map(({ type: documentedType }) => documentedType),
          'The response',
        ),
      ];
    }
    if (media.validate === undefined) {
      return [];
    }
    let value = response.body;
    if (isJson(type) && typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        return errorsOf([{ keys: [], code: 'type', text: 'must be JSON' }], { in: 'body', what: 'The body' });
      }
    }
    if (media.validate(value)) {
      return [];
    }
    return errorsOf(this.compiler.explainer.explain(media.schema, value), { in: 'body', what: 'The body' });
  }
}

// The default of a parameter's schema, through its `$ref`s.
function defaultOf(schema: Record<string, unknown>, resolve: (ref: string) => unknown): unknown {
  let current: unknown = schema;
  for (let hops = 0; hops < 32 && isRecord(current); hops += 1) {
    if (Object.hasOwn(current, 'default')) {
      return current.default;
    }
    if (typeof current.$ref !== 'string') {
      return undefined;
    }
    current = resolve(current.$ref);
  }
  return undefined;
}
