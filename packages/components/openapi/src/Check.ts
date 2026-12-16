import type { Compiler, CompileOptions, Validate } from './Compiler';
import type { CheckError } from './Errors';
import { errorsOf } from './Explain';
import type { Place } from './Explain';
import type { DocumentedResponse, MediaType, Operation, Parameter, ResponseHeader } from './Operations';
import { decode } from './Parameters';
import type { RawValue } from './Parameters';
import { isRecord } from './Pointer';
import type { Direction } from './Schemas';

/**
 * A place of the document, compiled: its schema, as the copy for its
 * direction has it, and a validator for it. Both undefined for a place
 * without a schema, whose values aren't checked.
 */
export type Compiled = { readonly schema?: unknown; readonly validate?: Validate | undefined };

/** A parameter of an operation, with its schema compiled. */
export type CompiledParameter = Compiled & { readonly parameter: Parameter };

/** A media type of a body, with its schema compiled. */
export type CompiledMedia = Compiled & { readonly type: string; readonly encoding?: MediaType['encoding'] };

/** A header of a documented response, with its schema compiled. */
export type CompiledHeader = Compiled & { readonly header: ResponseHeader };

/** A request's body as an operation documents it, with the schema of each media type compiled. */
export type CompiledBody = { readonly required: boolean; readonly content: readonly CompiledMedia[] };

/** A documented response, with the schemas of its headers and its content compiled. */
export type CompiledResponse = {
  readonly key: string;
  readonly headers: readonly CompiledHeader[];
  readonly content?: readonly CompiledMedia[] | undefined;
};

/** The places of an operation that a check reads, compiled. */
export type CompiledOperation = {
  readonly parameters: readonly CompiledParameter[];
  readonly body?: CompiledBody | undefined;
  /** Empty unless the responses were asked for. */
  readonly responses: readonly CompiledResponse[];
};

/** What is compiled of an operation, and how. */
export type CompileOperationOptions = {
  /** Whether the schemas of the documented responses are compiled too. Undefined for false. */
  readonly responses?: boolean | undefined;
  /** Whether a request's validators apply its schemas' defaults (`CompileOptions`). */
  readonly defaults?: CompileOptions['defaults'];
};

/** What a check found of one parameter of a request. */
export type CheckedParameter = {
  /** What is wrong with it. Empty for one that is right, and for one that is left out and isn't required. */
  readonly errors: readonly CheckError[];
  /** Whether there is a value for it: the request's own, or else the default of its schema. */
  readonly given: boolean;
  /** The value, decoded and converted to the types of its schema. Undefined unless `given`. */
  readonly value?: unknown;
};

/** What a check found of a request's body. */
export type CheckedBody = {
  readonly errors: readonly CheckError[];
  /** Whether what is wrong is the body's media type, which a server answers with 415. */
  readonly unsupported: boolean;
};

/** Whether a media type is one whose body is JSON. */
export function isJson(type: string): boolean {
  return type === 'application/json' || /^[^/]+\/[^;]+\+json$/.test(type);
}

/** Whether a media type is one whose body is read as a value: JSON, or text. */
export function isReadable(type: string): boolean {
  return isJson(type) || type === 'text/plain';
}

/** A media type's type, without its parameters, in lower case. */
export function mediaKey(type: unknown): string {
  return typeof type === 'string' ? (type.split(';', 1)[0] ?? '').trim().toLowerCase() : '';
}

/** The documented media type that a type matches: itself, else a range of it, such as `application/*`, else any type. */
export function matchOf<T extends { readonly type: string }>(content: readonly T[], type: string): T | undefined {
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

/**
 * The error of a body whose media type the document doesn't have.
 *
 * @param types The media types it has. Empty for a place without a body.
 * @param where How a message names what has the body, such as `The request`.
 */
export function contentTypeError(types: readonly string[], where: string): CheckError {
  return contentTypeProblem(
    types.length === 0 ? `${where} has no body in the document` : `content-type must be one of ${types.join(', ')}`,
    types,
  );
}

function contentTypeProblem(message: string, allowed: readonly string[]): CheckError {
  return {
    in: 'header',
    name: 'content-type',
    path: '',
    pointer: '/content-type',
    problems: [{ code: 'contentType', message, allowed }],
  };
}

// The error of a request's body whose media type the operation doesn't
// document, or documents but `readable` refuses. Both offer only what
// `readable` accepts of the documented media types (`offered`).
function requestTypeError(
  type: string,
  documented: boolean,
  content: readonly { readonly type: string }[],
  readable: (type: string) => boolean,
): CheckError {
  const allowed = offered(type, content, readable);
  if (allowed.length > 0) {
    const must = `content-type must be one of ${allowed.join(', ')}`;
    return contentTypeProblem(documented ? `content-type ${type} isn't supported: ${must}` : must, allowed);
  }
  return contentTypeProblem(
    documented
      ? `content-type ${type} isn't supported, nor is any other media type the document has for the request`
      : 'content-type must be a media type the document has for the request, and none of them is supported',
    allowed,
  );
}

// The media types to offer a request whose media type is refused: the
// documented ones that `readable` accepts, and each range that covers JSON
// or text, such as `application/*`. A range that covers the refused type too
// would offer it again, so it gives the JSON or text it covers instead.
function offered(
  refused: string,
  content: readonly { readonly type: string }[],
  readable: (type: string) => boolean,
): string[] {
  const types = content.flatMap(({ type }) => {
    if (readable(type)) {
      return [type];
    }
    if (!type.includes('*')) {
      return [];
    }
    const range = [{ type }];
    const covered = ['application/json', 'text/plain'].filter(
      (candidate) => matchOf(range, candidate) !== undefined && readable(candidate),
    );
    if (covered.length === 0) {
      return [];
    }
    return matchOf(range, refused) === undefined ? [type] : covered;
  });
  return [...new Set(types)];
}

/** The error of a value that is required and missing. */
export function requiredError(place: Place): CheckError {
  return {
    in: place.in,
    ...(place.name === undefined ? {} : { name: place.name }),
    path: '',
    pointer: place.name === undefined ? '' : `/${place.name.replaceAll('~', '~0').replaceAll('/', '~1')}`,
    problems: [{ code: 'required', message: `${place.what} is required` }],
  };
}

/** The default of a parameter's schema, through its `$ref`s. Undefined for a schema without one. */
export function defaultOf(schema: Record<string, unknown>, resolve: (ref: string) => unknown): unknown {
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

/**
 * Compiles the places of an operation that a check reads: its parameters'
 * and its body's schemas, and its responses', if they are asked for.
 *
 * @throws Error if a schema can't be compiled, naming where it is.
 */
export function compileOperation(
  operation: Operation,
  compiler: Compiler,
  options: CompileOperationOptions = {},
): CompiledOperation {
  const place = (direction: Direction, pointer: string | undefined): Compiled => {
    if (pointer === undefined) {
      return {};
    }
    try {
      return {
        schema: compiler.schemaAt(direction, pointer),
        validate: compiler.compile(direction, pointer, direction === 'request' ? { defaults: options.defaults } : {}),
      };
    } catch (error) {
      throw new Error(
        `The schema at ${pointer} can't be compiled: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };
  const media = (direction: Direction, content: readonly MediaType[]): CompiledMedia[] =>
    content.map(({ type, schema, encoding }) => ({
      type,
      ...place(direction, schema),
      ...(encoding === undefined ? {} : { encoding }),
    }));
  return {
    parameters: operation.parameters.map((parameter) => ({ parameter, ...place('request', parameter.schema) })),
    body:
      operation.body === undefined
        ? undefined
        : { required: operation.body.required, content: media('request', operation.body.content) },
    responses:
      options.responses === true
        ? operation.responses.map((response: DocumentedResponse) => ({
            key: response.key,
            headers: response.headers.map((header) => ({ header, ...place('response', header.schema) })),
            content: response.content === undefined ? undefined : media('response', response.content),
          }))
        : [],
  };
}

/**
 * Checks one parameter of a request against the document: decoded as its
 * style says, converted to the types of its schema, and checked against it.
 *
 * @param raw The value as the request gives it. Undefined for a parameter
 *   it doesn't give, which is a problem if it is required, and else gets
 *   the default of its schema, if it has one.
 */
export function checkParameter(
  compiled: CompiledParameter,
  raw: RawValue | undefined,
  compiler: Compiler,
): CheckedParameter {
  const { parameter, schema, validate } = compiled;
  const place: Place = { in: parameter.in, name: parameter.name, what: parameter.name };
  if (raw === undefined) {
    if (parameter.required) {
      return { errors: [requiredError(place)], given: false };
    }
    const fallback = isRecord(schema) ? defaultOf(schema, compiler.resolve) : undefined;
    return fallback === undefined
      ? { errors: [], given: false }
      : { errors: [], given: true, value: structuredClone(fallback) };
  }
  const decoded = decode(parameter, raw, schema, compiler.resolve);
  if (!decoded.ok) {
    return { errors: errorsOf([{ keys: [], code: 'type', text: decoded.text }], place), given: false };
  }
  if (validate !== undefined && !validate(decoded.value)) {
    return { errors: errorsOf(compiler.explainer.explain(schema, decoded.value), place), given: false };
  }
  return { errors: [], given: true, value: decoded.value };
}

/**
 * Checks a request's body against the document: that one the operation
 * requires is there, that its media type is one the operation documents and
 * `readable` accepts, and that it matches that media type's schema. A body
 * of an operation that documents none isn't checked.
 *
 * @param value The body, read as its media type says. Null and undefined
 *   are no body.
 * @param contentType The request's `Content-Type`.
 * @param readable Whether a body of a media type can be checked. Undefined
 *   for JSON and text.
 */
export function checkBody(
  body: CompiledBody | undefined,
  value: unknown,
  contentType: unknown,
  compiler: Compiler,
  readable: (type: string) => boolean = isReadable,
): CheckedBody {
  const given = value !== null && value !== undefined;
  if (body === undefined || (!given && !body.required)) {
    return { errors: [], unsupported: false };
  }
  if (!given) {
    return { errors: [requiredError({ in: 'body', what: 'The body' })], unsupported: false };
  }
  const type = mediaKey(contentType);
  const media = matchOf(body.content, type);
  if (media === undefined || !readable(type)) {
    return {
      errors: [requestTypeError(type, media !== undefined && type !== '', body.content, readable)],
      unsupported: true,
    };
  }
  if (media.validate !== undefined && !media.validate(value)) {
    return {
      errors: errorsOf(compiler.explainer.explain(media.schema, value), { in: 'body', what: 'The body' }),
      unsupported: false,
    };
  }
  return { errors: [], unsupported: false };
}
