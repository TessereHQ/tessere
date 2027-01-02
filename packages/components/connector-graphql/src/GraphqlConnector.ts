import type { BlockSpan, Config, IConnector, IEventEmitter, ITelemetry, SourceLocation } from '@tessere/core';
import { blockSpan } from '@tessere/core';
import { HttpConnector, HttpConnectorMethod, HttpConnectorRequestError } from '@tessere/connector-http';
import type { HttpConnectorEvent, HttpConnectorHeaders, HttpConnectorResponse } from '@tessere/connector-http';
import type { DocumentNode, GraphQLSchema, OperationDefinitionNode, OperationType } from '@tessere/graphql';
import {
  CLIENT_ACCEPT,
  GraphQLError,
  GraphqlError,
  checkVariables,
  loadSchema,
  mediaTypeOf,
  operationTypeOf,
  parseDocument,
  readResponse,
  selectOperation,
  validateDocument,
} from '@tessere/graphql';
import { GraphqlQuery } from './GraphqlQuery';

/** A `GraphqlConnector`'s `Config`. */
export type GraphqlConnectorConfig = Config & {
  /** The URL of the API, such as `https://api.example.com/graphql`. */
  endpoint: string;
  /**
   * The API's schema, the text of its SDL, or a list of texts, to check
   * documents and variables against before anything is sent. Undefined to
   * send them unchecked.
   */
  schema?: string | readonly string[] | undefined;
  /** Headers sent with every call, such as `authorization`. */
  headers?: HttpConnectorHeaders;
  /** Milliseconds each attempt may take. 30000 if not given. */
  timeout?: number;
  /**
   * How many times a query that got no response, or one that says it is JSON but can't be parsed, is tried again.
   * 0 if not given; a mutation never is.
   */
  retryCount?: number;
  /** Milliseconds to wait before each retry. 0 if not given. */
  retryDelay?: number;
};

/** What a `GraphqlConnector` may be made without. */
export type GraphqlConnectorOptions = {
  readonly description?: string | undefined;
  /** The documents steps send by id. Undefined for none. */
  readonly queries?: readonly GraphqlQuery[] | undefined;
  /**
   * A client span for each attempt of a call, the HTTP connector's, and, for
   * a call of one of its queries, a span of the call, which holds them.
   * Undefined to record nothing.
   */
  readonly telemetry?: ITelemetry | undefined;
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/** What a step gives the connector, in its `options` (CONN-008). */
export type GraphqlConnectorRequest = {
  /** One of the connector's queries. A request gives `query` or `document`. */
  readonly query?: GraphqlQuery | undefined;
  /** A document of the step's own. */
  readonly document?: string | undefined;
  /** The operation to send, for a document of several. */
  readonly operationName?: string | undefined;
  /** The values of the operation's variables, by name. */
  readonly variables?: Readonly<Record<string, unknown>> | undefined;
  /** Headers for this call, which replace the connector's of the same name. */
  readonly headers?: HttpConnectorHeaders | undefined;
};

/** What the connector gives the step: the response, whatever it holds (CONN-009). */
export type GraphqlConnectorResponse = {
  /** The HTTP status, such as 200, 294 or 422. */
  readonly status: number;
  /** The response's headers, by lower-case name. */
  readonly headers: HttpConnectorHeaders;
  /** The response's data. `null` when it has none. */
  readonly data: unknown;
  /** The response's errors. Empty when it has none. */
  readonly errors: readonly unknown[];
  /** The response's extensions. Empty when it has none. */
  readonly extensions: Readonly<Record<string, unknown>>;
};

/**
 * The events a GraphQL connector emits: the HTTP connector's, for each call
 * it sends, and a request it didn't send.
 */
export type GraphqlConnectorEvent = HttpConnectorEvent | 'call.rejected';

const TYPE = 'GraphqlConnector';
// The type of a connector's query, as the script writes it inside its connector.
const QUERY_TYPE = 'Query';
const REQUEST_KEYS = new Set(['query', 'document', 'operationName', 'variables', 'headers']);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A document's error, with its line, for a message.
function describe(error: GraphQLError): string {
  const location = error.locations?.[0];
  return location === undefined ? error.message : `line ${String(location.line)}: ${error.message}`;
}

// Whether an error is JSON's, for a body it can't parse, by its name too,
// since it can come from another realm.
function isSyntaxError(error: unknown): boolean {
  return error instanceof SyntaxError || (error instanceof Error && error.name === 'SyntaxError');
}

// The first value of a header, as the HTTP connector gives headers.
function headerOf(headers: HttpConnectorHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

// A request that can't be sent, before the connector names itself: what is
// wrong, as the end of a sentence, and each problem, if there are several.
class Refusal extends Error {
  constructor(
    message: string,
    readonly problems: readonly string[] = [message],
  ) {
    super(message);
  }
}

// What a call sends, once its request is checked.
type Prepared = {
  readonly text: string;
  readonly type: OperationType;
  readonly operationName: string | undefined;
  readonly queryId: string | undefined;
};

/**
 * Calls a GraphQL API: the script type `GraphqlConnector`. A step sends a
 * query or a mutation, one of the connector's queries or a document of its
 * own, with its variables, and gets the response, whatever it holds. The
 * documents are checked before they are sent: parsed, and validated against
 * the schema, if the connector has one, which its variables are checked
 * against too. Everything else is an HTTP connector's, which it calls
 * through: the timeout, the retries, which only queries get, the events of
 * a call and its span.
 */
export class GraphqlConnector implements IConnector<GraphqlConnectorRequest, GraphqlConnectorResponse> {
  private readonly what: string;
  private readonly http: HttpConnector;
  // The endpoint's path, with its query string, which every call is sent
  // to, and without, which the events report.
  private readonly path: string;
  private readonly pathname: string;
  private readonly schema: GraphQLSchema | undefined;
  private readonly queries: readonly GraphqlQuery[];
  // Each document checked, by its text: those of the queries, and those of
  // steps once they are first sent.
  private readonly documents = new Map<string, DocumentNode>();
  // The name and attributes of the span of a call of a query, and of each
  // query's, built the first time telemetry is on, and kept, since they are
  // the same for every call.
  private named: BlockSpan | undefined;
  private readonly queryNames = new Map<GraphqlQuery, BlockSpan>();

  /**
   * @throws Error if the endpoint isn't an HTTP URL, or a setting of the
   *   HTTP connector's isn't valid; GraphqlError `GRAPHQL_INVALID_SCHEMA` if
   *   the schema can't be read, or `GRAPHQL_INVALID_QUERY` if a query can't
   *   be parsed or doesn't match the schema.
   */
  constructor(
    private readonly id: string,
    private readonly config: GraphqlConnectorConfig,
    private readonly events: IEventEmitter<GraphqlConnectorEvent>,
    private readonly options: GraphqlConnectorOptions = {},
  ) {
    this.what = `GraphqlConnector '${id}'`;
    let url: URL | undefined;
    try {
      url = new URL(config.endpoint);
    } catch {
      url = undefined;
    }
    if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      throw new Error(`${this.what}: endpoint must be an HTTP URL, such as https://api.example.com/graphql`);
    }
    this.schema = config.schema === undefined ? undefined : loadSchema(config.schema, this.what);
    const { endpoint: _endpoint, schema: _schema, ...http } = config;
    this.http = new HttpConnector(
      id,
      options.description,
      { ...http, baseUrl: url.origin },
      events,
      options.telemetry,
      {
        source: options.source,
        spanType: TYPE,
      },
    );
    this.path = `${url.pathname}${url.search}`;
    this.pathname = url.pathname;
    this.queries = options.queries ?? [];
    const ids = new Set<string>();
    for (const query of this.queries) {
      if (ids.has(query.getId())) {
        throw new Error(`${this.what} has two queries with the id '${query.getId()}'`);
      }
      ids.add(query.getId());
      try {
        this.check(query.document);
      } catch (error) {
        if (error instanceof Refusal) {
          throw new GraphqlError(
            `${this.what}: the query '${query.getId()}' ${error.message}`,
            'GRAPHQL_INVALID_QUERY',
            {
              problems: error.problems,
            },
          );
        }
        throw error;
      }
    }
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  getType(): string {
    return TYPE;
  }

  getConfig(): GraphqlConnectorConfig {
    return this.config;
  }

  getQueries(): readonly GraphqlQuery[] {
    return this.queries;
  }

  /**
   * Sends one query or mutation, and gives its response, whatever it holds.
   *
   * @throws GraphqlError `GRAPHQL_INVALID_REQUEST` if the request can't be
   *   sent, and nothing was; `GRAPHQL_CALL_FAILED` if it got no response,
   *   after any retries; `GRAPHQL_INVALID_RESPONSE` if the response isn't
   *   GraphQL's.
   */
  async do(request: GraphqlConnectorRequest): Promise<GraphqlConnectorResponse> {
    // While telemetry is off, nothing is built for it (OBS-006).
    const telemetry = this.options.telemetry;
    const query = telemetry?.enabled === true ? this.declared(request) : undefined;
    if (telemetry === undefined || query === undefined) {
      return this.send(request, undefined);
    }
    // A call of one of its queries has a span of its own, which covers its
    // retries and holds the query's span for each attempt (OBS-011).
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.options.source });
    const { name, attributes } = this.named;
    return telemetry.span(name, { attributes }, () => this.send(request, this.querySpan(query)));
  }

  // Sends a request, with the span of each attempt named for the query it
  // sends, if given, and else for the connector.
  private async send(request: GraphqlConnectorRequest, span: BlockSpan | undefined): Promise<GraphqlConnectorResponse> {
    let prepared: Prepared;
    try {
      prepared = this.prepare(request);
    } catch (error) {
      if (error instanceof Refusal) {
        this.events.emit('call.rejected', { ...this.labelOf(request), problems: error.problems });
        throw new GraphqlError(
          `${this.what}: the request ${error.message}, and wasn't sent`,
          'GRAPHQL_INVALID_REQUEST',
          {
            problems: error.problems,
          },
        );
      }
      throw error;
    }
    const { text, type, operationName, queryId } = prepared;
    const fields = {
      ...(queryId === undefined ? {} : { query: queryId }),
      operation: type,
      ...(operationName === undefined ? {} : { operationName }),
    };
    let response: HttpConnectorResponse;
    try {
      response = await this.http.do(
        {
          method: HttpConnectorMethod.POST,
          path: this.path,
          headers: { ...request.headers, accept: CLIENT_ACCEPT, 'content-type': 'application/json' },
          body: {
            query: text,
            ...(request.operationName === undefined ? {} : { operationName: request.operationName }),
            ...(request.variables === undefined ? {} : { variables: request.variables }),
          },
        },
        {
          // A query reads, so it is safe to repeat; a mutation may have run.
          idempotent: type === 'query',
          eventPath: this.pathname,
          eventFields: fields,
          // Built only while telemetry is on (OBS-006).
          ...(this.options.telemetry?.enabled === true
            ? { spanAttributes: { 'graphql.operation.type': type, 'graphql.operation.name': operationName } }
            : {}),
          span,
        },
      );
    } catch (error) {
      // A body that says it is JSON, but isn't, is a response that can't be
      // read, which the HTTP connector takes as an attempt that failed.
      if (error instanceof HttpConnectorRequestError && isSyntaxError(error.reason)) {
        throw new GraphqlError(
          `${this.what}: the response to ${this.nameOf(prepared)} says it is JSON, but isn't`,
          'GRAPHQL_INVALID_RESPONSE',
          { cause: error },
        );
      }
      // A body that can't be written, such as variables that hold a cycle,
      // which the HTTP connector didn't send.
      if (error instanceof HttpConnectorRequestError && error.attempts === 0) {
        throw new GraphqlError(
          `${this.what}: the variables of ${this.nameOf(prepared)} can't be written as JSON, and weren't sent`,
          'GRAPHQL_INVALID_REQUEST',
          { cause: error },
        );
      }
      if (error instanceof HttpConnectorRequestError) {
        throw new GraphqlError(
          `${this.what}: the call of ${this.nameOf(prepared)} got no response, after ${String(error.attempts)} attempt${error.attempts === 1 ? '' : 's'}`,
          'GRAPHQL_CALL_FAILED',
          { cause: error },
        );
      }
      throw error;
    }
    const contentType = headerOf(response.headers, 'content-type');
    const read = readResponse(contentType, response.data);
    if (read === undefined) {
      throw new GraphqlError(
        `${this.what}: the response to ${this.nameOf(prepared)}, with the status ${String(response.status)} and ${contentType === undefined ? 'no media type' : `the media type ${mediaTypeOf(contentType) ?? contentType}`}, isn't GraphQL's`,
        'GRAPHQL_INVALID_RESPONSE',
      );
    }
    return { status: response.status, headers: response.headers, ...read };
  }

  // The query of the connector's that a request sends, if it sends one.
  private declared(request: GraphqlConnectorRequest): GraphqlQuery | undefined {
    const query: unknown = isRecord(request) ? request.query : undefined;
    return query instanceof GraphqlQuery && this.queries.includes(query) ? query : undefined;
  }

  // The name and attributes of a query's span, as the script reaches it,
  // `Query(@orders)`, built once for each query.
  private querySpan(query: GraphqlQuery): BlockSpan {
    let named = this.queryNames.get(query);
    if (named === undefined) {
      named = blockSpan(QUERY_TYPE, query.getId(), { reference: true, source: query.getSource() });
      this.queryNames.set(query, named);
    }
    return named;
  }

  // What a call sends: its document, checked, the operation that runs and
  // its kind, and its variables checked against the schema, if there is one.
  private prepare(request: GraphqlConnectorRequest): Prepared {
    if (!isRecord(request)) {
      throw new Refusal('must be an object, of a query or a document, and variables');
    }
    const unknown = Object.keys(request).filter((key) => !REQUEST_KEYS.has(key));
    if (unknown.length > 0) {
      throw new Refusal(
        `takes no ${unknown.map((key) => `'${key}'`).join(', ')}; it takes query, document, operationName, variables and headers`,
      );
    }
    const { query, document: own, operationName, variables, headers } = request;
    if ((query === undefined) === (own === undefined)) {
      throw new Refusal('must give a query or a document, and only one of them');
    }
    let text: string;
    if (query !== undefined) {
      if (!(query instanceof GraphqlQuery) || !this.queries.includes(query)) {
        throw new Refusal(`gives a query that isn't one of the queries of '${this.id}'`);
      }
      text = query.document;
    } else {
      if (typeof own !== 'string' || own.trim() === '') {
        throw new Refusal('gives a document that is no text');
      }
      text = own;
    }
    if (operationName !== undefined && typeof operationName !== 'string') {
      throw new Refusal('gives an operationName that is no text');
    }
    if (variables !== undefined && !isRecord(variables)) {
      throw new Refusal('gives variables that are not an object of values by name');
    }
    if (headers !== undefined && !isRecord(headers)) {
      throw new Refusal('gives headers that are not an object of values by name');
    }
    const document = this.check(text);
    const operation: OperationDefinitionNode | GraphQLError = selectOperation(document, operationName);
    if (operation instanceof GraphQLError) {
      throw new Refusal(`names no operation of its document: ${operation.message}`);
    }
    const type = operationTypeOf(operation);
    if (type === 'subscription') {
      throw new Refusal("sends a subscription, which the connector can't send");
    }
    if (this.schema !== undefined) {
      const problems = checkVariables(this.schema, operation, variables).map((error) => error.message);
      if (problems.length > 0) {
        throw new Refusal(`gives variables that don't fit its operation's: ${problems.join('; ')}`, problems);
      }
    }
    return { text, type, operationName: operation.name?.value, queryId: query?.getId() };
  }

  // A document, parsed, and validated against the schema, if there is one,
  // once for each text.
  private check(text: string): DocumentNode {
    const known = this.documents.get(text);
    if (known !== undefined) {
      return known;
    }
    let document: DocumentNode;
    try {
      document = parseDocument(text);
    } catch (error) {
      if (error instanceof GraphQLError) {
        throw new Refusal(`can't be parsed: ${describe(error)}`);
      }
      throw error;
    }
    if (this.schema !== undefined) {
      const errors = validateDocument(this.schema, document);
      if (errors.length > 0) {
        const problems = errors.map(describe);
        throw new Refusal(`doesn't match the schema: ${problems.join('; ')}`, problems);
      }
    }
    this.documents.set(text, document);
    return document;
  }

  // What the events of a request that wasn't sent name.
  private labelOf(request: GraphqlConnectorRequest): Record<string, unknown> {
    const query = isRecord(request) ? request.query : undefined;
    const operationName = isRecord(request) ? request.operationName : undefined;
    return {
      ...(query instanceof GraphqlQuery ? { query: query.getId() } : {}),
      ...(typeof operationName === 'string' ? { operationName } : {}),
    };
  }

  // What a message calls a call: its query, or its operation.
  private nameOf(prepared: Prepared): string {
    if (prepared.queryId !== undefined) {
      return `the query '${prepared.queryId}'`;
    }
    return prepared.operationName === undefined
      ? `the ${prepared.type}`
      : `the ${prepared.type} ${prepared.operationName}`;
  }
}
