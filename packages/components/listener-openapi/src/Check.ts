import type {
  CheckError,
  HttpRequest,
  HttpResponse,
  IRouteCheck,
  RequestCheckResult,
  ResponseCheckResult,
  ResponseOrigin,
} from '@tessere/listener-http';
import {
  checkBody,
  checkParameter,
  compileOperation,
  contentTypeError,
  cookiesOf,
  decode,
  documentedFor,
  errorsOf,
  isJson,
  matchOf,
  mediaKey,
  rawValueOf,
  requiredError,
} from '@tessere/openapi';
import type {
  CompiledOperation,
  CompiledResponse,
  Compiler,
  Operation,
  Parameter,
  ParameterLocation,
  Place,
} from '@tessere/openapi';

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

// The errors `@tessere/openapi` gives are those a route's check gives. Each
// package declares the form, since the HTTP listener knows nothing of
// OpenAPI, and this module gives the one as the other, so it fails to compile
// if one changes without the other.

const ORDER: readonly CheckError['in'][] = ['path', 'query', 'header', 'cookie', 'body'];

function lowerCaseKeys<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
}

/**
 * A route's check for an operation (sections 5 and 8 of the proposal): its
 * requests, before its handlers, and with `checkResponses`, the responses its
 * responders give. An operation that no route implements is answered with
 * 501.
 */
export class OperationCheck implements IRouteCheck {
  readonly checkResponse?: (response: HttpResponse, origin: ResponseOrigin) => Promise<ResponseCheckResult>;
  private readonly compiled: CompiledOperation;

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
    this.compiled = compileOperation(operation, compiler, {
      responses: options.checkResponses && options.implemented,
    });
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
    const found = new Map<CheckError['in'], CheckError[]>(ORDER.map((where) => [where, []]));
    const add = (errors: readonly CheckError[]) => {
      errors.forEach((error) => found.get(error.in)?.push(error));
    };

    // The body, against the media type it is of.
    const body = checkBody(this.compiled.body, request.body, request.headers['content-type'], this.compiler);
    add(body.errors);

    // The parameters: decoded, converted, defaulted and checked.
    const cookies = cookiesOf(request.headers.cookie);
    const values: Record<ParameterLocation, Record<string, unknown>> = { path: {}, query: {}, header: {}, cookie: {} };
    for (const compiled of this.compiled.parameters) {
      const { parameter, schema } = compiled;
      const raw = rawValueOf(
        parameter,
        schema,
        this.compiler.resolve,
        { ...request, cookies },
        this.aliases.get(parameter.name),
      );
      const checked = checkParameter(compiled, raw, this.compiler);
      add(checked.errors);
      if (checked.given) {
        values[parameter.in][parameter.name] = checked.value;
      }
    }

    const errors = ORDER.flatMap((where) => found.get(where) ?? []);
    if (errors.length > 0) {
      return { kind: 'rejected', statusCode: body.unsupported ? 415 : 400, errors };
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
    // A response that replaces the listener's own is checked only against a
    // response the operation documents for its status or its range, never
    // against `default`, which no document writes for the listener's answers.
    const responses =
      origin === 'replacement'
        ? this.compiled.responses.filter(({ key }) => key !== 'DEFAULT')
        : this.compiled.responses;
    const documented = documentedFor(responses, response.statusCode);
    if (documented === undefined) {
      // A response the listener gives itself, for a status the operation
      // documents only with `default`, or not at all, isn't the script's to
      // answer for.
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
