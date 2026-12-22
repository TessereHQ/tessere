import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type {
  BlockSpan,
  Config,
  Execution,
  IDebugger,
  IEventEmitter,
  IHistogram,
  IInjectable,
  IListener,
  ILogger,
  IResolver,
  ISpan,
  ITelemetry,
  ListenerContext,
  Schema,
  SourceLocation,
  TracedBlock,
  WorkflowRequest,
  WorkflowResult,
  WorkflowSignature,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  capturedBody,
  captureConditionReads,
  captures,
  debugName,
  headerAttributes,
  headerMask,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  redactedQuery,
  refuse,
  sessionAttributes,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { calledMask, callees, holdsSensitive } from '@tessere/schema';
import type { Callees } from '@tessere/schema';
import type {
  DocumentNode,
  ExecutionResult,
  GraphqlRequestParams,
  GraphQLFormattedError,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLResolveInfo,
  GraphQLSchema,
  ResponseMediaType,
  ValueProblem,
} from '@tessere/graphql';
import {
  CLIENT_ACCEPT,
  GraphQLError,
  checkOutput,
  checkVariables,
  chooseMediaType,
  execute,
  findField,
  findObjectType,
  formatPath,
  getNamedType,
  getNullableType,
  isAbstractType,
  isJsonRequest,
  isListType,
  isObjectType,
  loadSchema,
  operationTypeOf,
  parseDocument,
  readRequestParams,
  responsePathAsArray,
  responseStatus,
  selectOperation,
  validateDocument,
} from '@tessere/graphql';
import type { Fault, SharedSpan } from './FieldSpans';
import { RequestSpans } from './FieldSpans';
import type { GraphqlErrorForm, GraphqlFieldAnswer } from './GraphqlErrorForm';
import { BUILT_IN_ERRORS } from './GraphqlErrorForm';
import type { GraphqlHandler } from './GraphqlHandler';
import type { GraphqlResolver } from './GraphqlResolver';
import type { GraphqlType } from './GraphqlType';
import { GRAPHIQL_HEADERS, acceptsHtml, graphiqlPage } from './Graphiql';
import type { WorkflowCall } from './WorkflowCall';

/** A `GraphqlListener`'s `Config`. */
export type GraphqlListenerConfig = Config & {
  /** The port to listen on; 0 for one the system chooses. */
  port: number;
  /** The address to listen on: `0.0.0.0` if not given. */
  host?: string;
  /** The path it serves GraphQL on: `/graphql` if not given. */
  path?: string;
  /** The schema's text, in SDL, one or a list, as `%file(...)%` reads them. */
  schema: string | readonly string[];
  /** Milliseconds the requests in progress get to finish when it stops: 10000 if not given. */
  drainTimeout?: number;
  /** The largest body it reads, in bytes: 1 MiB if not given. */
  maxBodySize?: number;
  /** How deep a document may nest fields: 10 if not given. */
  maxDepth?: number;
  /** Whether it answers introspection: false if not given, unless graphiql is on. */
  introspection?: boolean;
  /** Whether it serves GraphiQL to a browser that opens its path: false if not given. */
  graphiql?: boolean;
};

/** What a `GraphqlListener` may be made without. */
export type GraphqlListenerOptions = {
  readonly description?: string | undefined;
  /** The session mapping (EXC-004), from `request`. Undefined for none. */
  readonly session?: IResolver | undefined;
  /**
   * What also goes on the span of each request (LSN-011, OBS-013): a list of
   * the names of the session's values, each as `tessere.session.<name>`,
   * beside its id; or a map of values, by name, each as
   * `tessere.traced.<name>`, resolved once the request is answered, from the
   * request as it came in, `request`, and `session`. Undefined for none.
   */
  readonly traced?: readonly string[] | Readonly<Record<string, IResolver>> | undefined;
  /**
   * A server span for each request, with the spans of the fields its
   * resolvers resolve, and of the blocks they try, inside it, and the
   * duration of requests (OBS-003, OBS-004, OBS-011). Undefined to record
   * nothing.
   */
  readonly telemetry?: ITelemetry | undefined;
  /**
   * Its debugger handle, `$debug`: in debug mode, each field a resolver
   * resolves is a frame, at the resolver, with a point at the field, at each
   * call, at its value or the error that answers it, and at a failure of the
   * script (DBG-011). Undefined to report nothing.
   */
  readonly debug?: IDebugger | undefined;
  /**
   * Where the listener is written (`$source`), which the span of each request
   * gives as `code.file.path` and `code.line.number` (OBS-011). Undefined for
   * one written in code.
   */
  readonly source?: SourceLocation | undefined;
};

/** The events a GraphQL listener emits. */
export type GraphqlListenerEvent =
  | 'session.unmapped'
  | 'request.received'
  | 'request.completed'
  | 'request.unmatched'
  | 'request.rejected'
  | 'request.failed'
  | 'request.cancelled'
  | 'field.failed'
  | 'field.unimplemented'
  | 'traced.failed'
  | 'graphiql.served';

/** What `inject` gives: the answer the request got. */
export type GraphqlReply = {
  /** The HTTP status, such as 200, 294 or 422. */
  readonly status: number;
  /** The response's data, for a request whose operation ran. */
  readonly data?: unknown;
  /** The response's errors, if it has any. */
  readonly errors?: readonly GraphQLFormattedError[];
};

type Headers = Readonly<Record<string, string | readonly string[] | undefined>>;

// A request, as the listener reads it, from a socket or from a test.
type Incoming = {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  // The body, or undefined for one larger than maxBodySize.
  readonly body: () => Promise<Buffer | undefined>;
  // Aborted when the client goes away.
  readonly signal: AbortSignal;
  // In milliseconds since the epoch, on the performance clock.
  readonly arrivedAt: number;
  readonly port: number | undefined;
  // The query string of its target, without its `?`; undefined for none.
  readonly query?: string | undefined;
};

type Answer = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  // JSON, or the text of GraphiQL's page.
  readonly body: Readonly<Record<string, unknown>> | string;
};

type Outcome = {
  readonly event: 'request.completed' | 'request.unmatched' | 'request.rejected' | 'request.failed' | 'graphiql.served';
  // Its data, but for its duration.
  readonly data: Readonly<Record<string, unknown>>;
  readonly answer: Answer;
};

// What a request's span captures of `requests`, when it ends, if it
// qualifies (OBS-014): the body, as it was read, with the GraphQL request it
// holds, once it is read as one, and the answer, once it is sent. Kept only
// while the span captures `requests`.
type Exchange = {
  read?: { readonly body: unknown; readonly params?: GraphqlRequestParams | undefined } | undefined;
  sent?: Answer | undefined;
};

// What the fields of a request share: its execution, its operation, once it
// is known, how many of its fields failed, whether GraphQL refused it, the
// client's fault (OBS-014), its span, the listener's, in which the listener
// emits its own events, the spans of its fields, which are undefined while
// telemetry is off (OBS-011), and what its span captures, if it does.
type RequestState = {
  readonly context: ListenerContext;
  readonly execution: Execution;
  readonly request: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
  readonly span: ISpan;
  readonly spans: RequestSpans | undefined;
  readonly exchange: Exchange | undefined;
  operation: { readonly operation?: string; readonly operationName?: string };
  failures: number;
  refused: boolean;
};

// The values of one field, which the fields resolved beside it never see:
// its arguments, the object it is a field of, what its handlers keep, and
// what its resolver calls.
type FieldValues = {
  readonly args: Readonly<Record<string, unknown>>;
  readonly parent: unknown;
  vars: Readonly<Record<string, unknown>>;
  workflow: unknown;
  agent: unknown;
  /** Whether the field runs in a debug frame of its own, as one that a resolver resolves does. */
  readonly framed: boolean;
};

/**
 * The error a field is answered with: one of the script's, or one the
 * listener gives itself. The response shows it as it is; any other error a
 * field ends with is shown as `Internal error`.
 */
class FieldAnswer extends Error {
  /**
   * @param source The error of the script's that gives it, at which the reply's debug point is. Undefined for the listener's own.
   * @param fault What failed the field, which it answers for the listener,
   *   and which fails the spans it passes through (OBS-011). Undefined for an
   *   error of the script's that answers the field as the script says.
   * @param refusal Whether it is one of the script's `Error` blocks of a
   *   resolver or a handler, which answers the field as the script says: a
   *   refusal, the client's fault (OBS-014).
   */
  constructor(
    message: string,
    readonly extensions: Readonly<Record<string, unknown>>,
    readonly source?: SourceLocation,
    readonly fault?: Fault,
    readonly refusal = false,
  ) {
    super(message);
  }
}

const TYPE = 'GraphqlListener';
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_PATH = '/graphql';
const DEFAULT_DRAIN_TIMEOUT = 10_000;
const DEFAULT_MAX_BODY_SIZE = 1_048_576;
const DEFAULT_MAX_DEPTH = 10;
const JSON_TYPE = 'application/json; charset=utf-8';
const INTERNAL = BUILT_IN_ERRORS.internal ?? { message: 'Internal error', code: 'INTERNAL_SERVER_ERROR' };
// A field's name, which a resolver's id gives.
const NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;
// Where a request's headers are, for its expressions, whose headers of
// OBS-012 no traced value records.
const HEADERS = ['request.headers'];
const headerMasked = headerMask(HEADERS);

// An error's message, also of one from another realm, such as Node.js's own.
function messageOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Milliseconds since `start`, a time on the performance clock, to a tenth.
function since(start: number): number {
  return Math.round((performance.timeOrigin + performance.now() - start) * 10) / 10;
}

// The first value of a header.
function headerOf(headers: Headers, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : value?.[0];
}

// The path of a request's target, without its query string.
function pathOf(target: string | undefined): string {
  const raw = target ?? '/';
  const end = raw.search(/[?#]/);
  return end === -1 ? raw : raw.slice(0, end);
}

// The query string of a request's target, without its `?`, undefined for none.
function queryOf(target: string | undefined): string | undefined {
  const raw = (target ?? '').split('#', 1)[0] ?? '';
  const question = raw.indexOf('?');
  const query = question < 0 ? '' : raw.slice(question + 1);
  return query === '' ? undefined : query;
}

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: GraphqlListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

// A request's body, or undefined for one larger than `limit` bytes, which
// isn't read further.
function readBody(request: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limit) {
        request.off('data', onData);
        request.pause();
        resolve(undefined);
        return;
      }
      chunks.push(chunk);
    };
    request.on('data', onData);
    request.once('end', () => {
      resolve(Buffer.concat(chunks));
    });
    request.once('error', reject);
    // Once the body has ended, this changes nothing.
    request.once('close', () => {
      reject(new Error('The client went away'));
    });
  });
}

// An answer of HTTP, written as GraphQL's errors, so that a client reads it
// as it reads the others.
function httpError(status: number, message: string, headers: Readonly<Record<string, string>> = {}): Answer {
  return { status, headers: { 'content-type': JSON_TYPE, ...headers }, body: { errors: [{ message }] } };
}

// An error of HTTP, before the request's document is read.
function rejected(
  status: number,
  reason: string,
  message: string,
  headers?: Readonly<Record<string, string>>,
): Outcome {
  return {
    event: 'request.rejected',
    data: { reason, problems: [message], status },
    answer: httpError(status, message, headers),
  };
}

// An error of the request, as GraphQL's errors, without data.
function refused(
  status: number,
  reason: string,
  mediaType: ResponseMediaType,
  errors: readonly GraphQLError[],
  operation: RequestState['operation'] = {},
): Outcome {
  return {
    event: 'request.rejected',
    data: { reason, problems: errors.map((error) => error.message), ...operation, status },
    answer: {
      status,
      headers: { 'content-type': `${mediaType}; charset=utf-8` },
      body: { errors: errors.map((error) => error.toJSON()) },
    },
  };
}

// A problem of a field's value, where it is in the response.
function describe(path: readonly (string | number)[], problem: ValueProblem): string {
  return `${formatPath([...path, ...problem.path])}: ${problem.message}`;
}

// The object type of a value of an interface or a union, which its
// __typename names, as checkOutput checked where the value was given.
function typeOf(value: unknown): string | undefined {
  return isRecord(value) && typeof value.__typename === 'string' ? value.__typename : undefined;
}

// Whether a field's item ended with an error of the script's, one of its
// resolver's or handlers' `Error` blocks, which answers the field as the
// script says, a refusal, the client's fault, such as an order that isn't
// there (OBS-014): not one that replaces the listener's own error for a
// failure, nor one for a client that went away.
function isRefusal(error: unknown, state: RequestState): boolean {
  return error instanceof FieldAnswer && error.refusal && !state.signal.aborted;
}

/**
 * Serves a GraphQL schema over HTTP, and resolves its fields with workflows
 * and agents: the script type `GraphqlListener`. Its resolvers are attached
 * to the schema's fields by type, as a GraphQL server's are: its queries to
 * the query type's, its mutations to the mutation type's, and its types'
 * fields to those of other object types. Each request is handled in an
 * execution of its own (LSN-007), with `request` as its value: it is read
 * and checked as GraphQL over HTTP says, then its operation is run by
 * graphql-js, which asks for each field the request reads. A field with a
 * resolver runs its handlers, then its call, its errors and its value; any
 * other field reads the property of its name of the object it is a field
 * of. With `graphiql`, a browser that opens its path gets GraphiQL.
 */
export class GraphqlListener implements IListener, IInjectable {
  private readonly what: string;
  private readonly schema: GraphQLSchema;
  private readonly path: string;
  private readonly maxBodySize: number;
  private readonly maxDepth: number;
  private readonly introspection: boolean;
  private readonly graphiql: string | undefined;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly durations: IHistogram;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly traced: readonly string[];
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its resolvers (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;
  // The spans of fields whose traced map a request has recorded: once, for
  // its first value, since its values share the span.
  private readonly tracedFields = new WeakSet<SharedSpan>();
  // The spans of errors that the items of a field share, whose condition's
  // reads one item has given to capture already (OBS-014).
  private readonly conditionsCaptured = new WeakSet<SharedSpan>();
  private queries: readonly GraphqlResolver[] = [];
  private mutations: readonly GraphqlResolver[] = [];
  private types: readonly GraphqlType[] = [];
  // The resolver of each field it resolves, by the field's coordinate.
  private byField = new Map<string, GraphqlResolver>();
  // What a value of each object type, a field's `parent`, may hold of what
  // the resolvers' calls gave back, by the type's name, once it is asked
  // for: see `parentsOf`.
  private parents: ReadonlyMap<string, readonly WorkflowSignature[]> | undefined;
  // The errors that replace those the listener gives itself, by id.
  private overrides = new Map<string, GraphqlErrorForm>();
  // The listener's handlers and errors: a block of a resolver or a handler
  // that is one of them is reached through an alias, such as
  // `Handler(@check-token)`, which its span is named for (OBS-011).
  private handlers: ReadonlySet<GraphqlHandler> = new Set();
  private errors: ReadonlySet<GraphqlErrorForm> = new Set();
  // The names and attributes of the spans of the listener, of the fields it
  // resolves, by coordinate, and of the blocks they try, those reached
  // through an alias apart, built the first time telemetry records one, and
  // kept: they are the same for every request (OBS-011).
  private named: BlockSpan | undefined;
  private readonly fieldNames = new Map<string, BlockSpan>();
  private readonly blocks = new WeakMap<object, BlockSpan>();
  private readonly aliases = new WeakMap<object, BlockSpan>();
  private server: Server | undefined;
  private port: number | undefined;
  private stopping = false;
  // The open connections, with how many requests each has in progress.
  private readonly connections = new Map<Socket, number>();

  /**
   * @param logger The system log, for starting and stopping, and faults the script did not cause.
   * @throws Error if a setting is missing or holds what it can't; GraphqlError
   *   `GRAPHQL_INVALID_SCHEMA` if the schema can't be read.
   */
  constructor(
    private readonly id: string,
    private readonly config: GraphqlListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<GraphqlListenerEvent>,
    private readonly options: GraphqlListenerOptions = {},
  ) {
    this.what = `GraphqlListener '${id}'`;
    if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
      throw new Error(`${this.what}: port must be a whole number from 1 to 65535, or 0 for any free port`);
    }
    for (const [name, value, least] of [
      ['drainTimeout', config.drainTimeout, 0],
      ['maxBodySize', config.maxBodySize, 1],
      ['maxDepth', config.maxDepth, 1],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < least)) {
        throw new Error(`${this.what}: ${name} must be a whole number, ${String(least)} or more`);
      }
    }
    if (config.path !== undefined && (typeof config.path !== 'string' || !/^\/[^?#\s]*$/.test(config.path))) {
      throw new Error(`${this.what}: path must be a path, such as /graphql`);
    }
    for (const [name, value] of [
      ['introspection', config.introspection],
      ['graphiql', config.graphiql],
    ] as const) {
      if (value !== undefined && typeof value !== 'boolean') {
        throw new Error(`${this.what}: ${name} must be true or false`);
      }
    }
    if (config.graphiql === true && config.introspection === false) {
      throw new Error(
        `${this.what}: GraphiQL reads the schema by introspection, so introspection can't be false while graphiql is true`,
      );
    }
    this.schema = loadSchema(config.schema, this.what);
    this.path = config.path ?? DEFAULT_PATH;
    this.maxBodySize = config.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;
    this.maxDepth = config.maxDepth ?? DEFAULT_MAX_DEPTH;
    // GraphiQL needs introspection, which it turns on.
    this.introspection = config.introspection ?? config.graphiql ?? false;
    this.graphiql = config.graphiql === true ? graphiqlPage(id) : undefined;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.durations = this.telemetry.histogram('http.server.request.duration', {
      description: 'Duration of HTTP server requests',
      duration: true,
    });
    this.traced = isList(options.traced) ? options.traced : [];
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.tracedMaps = new TracedMaps(this.telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      // What reads a header of OBS-012, and, in a map that reads what a
      // call gave back, what the Result of its workflow or agent marks
      // sensitive.
      mask: (resolver, block) =>
        headerMasked(resolver) ?? (block.called === undefined ? undefined : calledMask(resolver, block.called)),
    });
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

  getConfig(): GraphqlListenerConfig {
    return this.config;
  }

  getQueries(): readonly GraphqlResolver[] {
    return this.queries;
  }

  getMutations(): readonly GraphqlResolver[] {
    return this.mutations;
  }

  getResolvers(): readonly GraphqlType[] {
    return this.types;
  }

  /** The port it listens on, once it is started: the one the system chose, for port 0. */
  getPort(): number | undefined {
    return this.port;
  }

  /**
   * Sets the listener's handlers, which run only where a resolver refers to
   * one, as `Handler(@check-token)`, which the runtime gives it as the same
   * handler, so that the listener can tell the alias, which names its span
   * (OBS-011).
   */
  setHandlers(handlers: readonly GraphqlHandler[] | undefined): void {
    this.handlers = new Set(handlers);
  }

  /**
   * Sets the listener's errors. One whose id names an error the listener
   * gives a field itself, one of `BUILT_IN_ERRORS`, replaces it; resolvers
   * and handlers reuse the others, where the script writes `Error(@id)`,
   * which the runtime gives them as the same error, as one that replaces an
   * error can be reused too.
   *
   * @throws Error for an error without an id, or two with the same id.
   */
  setErrors(errors: readonly GraphqlErrorForm[] | undefined): void {
    const overrides = new Map<string, GraphqlErrorForm>();
    const ids = new Set<string>();
    for (const form of errors ?? []) {
      const id = form.getId();
      if (id === undefined) {
        throw new Error(
          `${this.what}: an error of the listener needs an id, which names the error it replaces, or by which resolvers and handlers reuse it`,
        );
      }
      if (ids.has(id)) {
        throw new Error(`${this.what} has two errors with the id '${id}'`);
      }
      ids.add(id);
      if (Object.hasOwn(BUILT_IN_ERRORS, id)) {
        overrides.set(id, form);
      }
    }
    this.overrides = overrides;
    this.errors = new Set(errors);
  }

  /**
   * Sets the resolvers of fields of the query type, each named by its field
   * (LSN-003).
   *
   * @throws Error if the query type has no field that one names, or two
   *   resolve the same field.
   */
  setQueries(resolvers: readonly GraphqlResolver[] | undefined): void {
    const given = resolvers ?? [];
    this.checkFields(this.schema.getQueryType(), given, `${this.what}, Query`);
    this.queries = [...given];
    this.index();
  }

  /**
   * Sets the resolvers of fields of the mutation type, each named by its
   * field (LSN-003).
   *
   * @throws Error if the schema has no mutation type, or it has no field
   *   that one names, or two resolve the same field.
   */
  setMutations(resolvers: readonly GraphqlResolver[] | undefined): void {
    const given = resolvers ?? [];
    const type = this.schema.getMutationType();
    if (given.length > 0 && (type === null || type === undefined)) {
      throw new Error(`${this.what}: the schema has no mutation type, so it has no mutations to resolve`);
    }
    this.checkFields(type, given, `${this.what}, Mutation`);
    this.mutations = [...given];
    this.index();
  }

  /**
   * Sets the resolvers of the fields of the schema's other object types, by
   * type (LSN-003).
   *
   * @throws Error if a type isn't an object type of the schema, or is its
   *   query, mutation or subscription type; if two name the same type; or if
   *   a type has no field that one of its resolvers names, or two resolve
   *   the same field.
   */
  setResolvers(types: readonly GraphqlType[] | undefined): void {
    const names = new Set<string>();
    for (const type of types ?? []) {
      const name = type.getId();
      const what = `${this.what}, Type(${name})`;
      if (names.has(name)) {
        throw new Error(`${this.what} has two Type(${name}): one holds the resolvers of all of the type's fields`);
      }
      names.add(name);
      const found = findObjectType(this.schema, name);
      if (typeof found === 'string') {
        throw new Error(`${what}: ${found}`);
      }
      const root = this.rootOf(found);
      if (root !== undefined) {
        throw new Error(`${what}: ${root}`);
      }
      this.checkFields(found, type.getFields(), `${what}, Field`);
    }
    this.types = [...(types ?? [])];
    this.index();
  }

  // What is wrong with a type of the operations' own, as the end of a
  // sentence, or undefined for another.
  private rootOf(type: GraphQLObjectType): string | undefined {
    if (type === this.schema.getQueryType()) {
      return `${type.name} is the query type, whose fields Queries resolve`;
    }
    if (type === this.schema.getMutationType()) {
      return `${type.name} is the mutation type, whose fields Mutations resolve`;
    }
    if (type === this.schema.getSubscriptionType()) {
      return `${type.name} is the subscription type, which the listener can't serve yet`;
    }
    return undefined;
  }

  // Checks that a type has each field its resolvers name, and that no two
  // resolve the same one.
  private checkFields(
    type: GraphQLObjectType | null | undefined,
    resolvers: readonly GraphqlResolver[],
    what: string,
  ): void {
    const ids = new Set<string>();
    for (const resolver of resolvers) {
      const id = resolver.getId();
      const where = `${what}(${id})`;
      if (!NAME.test(id)) {
        throw new Error(
          `${where}: a resolver's id is the name of its field, as the schema writes it, of letters, digits and _, such as inStock`,
        );
      }
      const found =
        type === null || type === undefined ? 'there is no such type' : findField(this.schema, `${type.name}.${id}`);
      if (typeof found === 'string') {
        throw new Error(`${where}: ${found}`);
      }
      if (ids.has(id)) {
        throw new Error(`${where}: ${found.type.name}.${id} has two resolvers`);
      }
      ids.add(id);
    }
  }

  // The resolver of each field, by its coordinate.
  private index(): void {
    const byField = new Map<string, GraphqlResolver>();
    const add = (typeName: string | undefined, resolvers: readonly GraphqlResolver[]): void => {
      for (const resolver of resolvers) {
        byField.set(`${typeName ?? ''}.${resolver.getId()}`, resolver);
      }
    };
    add(this.schema.getQueryType()?.name, this.queries);
    add(this.schema.getMutationType()?.name, this.mutations);
    for (const type of this.types) {
      add(type.getId(), type.getFields());
    }
    this.byField = byField;
    this.parents = undefined;
  }

  // What a value of an object type, which a field's traced map reads as
  // `parent`, may hold of what the resolvers' calls gave back (OBS-013), as
  // the signatures that `calledMask` masks `parent` by: the call of each
  // resolver whose value is its call's result, by its Result, or that of
  // an item of it, for a list; and, where a value may hold a copy of what a
  // call gave back that isn't its Result as it is, through a resolver's
  // `value` or as a part of the value of a field above it, at any depth,
  // one without a Result, which counts as sensitive, whole, while what was
  // called holds anything sensitive.
  private parentsOf(type: string): readonly WorkflowSignature[] {
    this.parents ??= this.parentSignatures();
    return this.parents.get(type) ?? [];
  }

  private parentSignatures(): ReadonlyMap<string, readonly WorkflowSignature[]> {
    // The signatures by which a value of each type is its call's result.
    const results = new Map<string, WorkflowSignature[]>();
    // The types whose values may hold a copy of anything sensitive.
    const copies = new Set<string>();
    // The types whose values a value of each type may be a part of, or a
    // copy of, through a field that no resolver resolves, or a `value`.
    const holders = new Map<string, Set<string>>();
    for (const holder of Object.values(this.schema.getTypeMap())) {
      if (!isObjectType(holder) || holder.name.startsWith('__')) {
        continue;
      }
      for (const field of Object.values(holder.getFields())) {
        const named = getNamedType(field.type);
        const types = isObjectType(named) ? [named] : isAbstractType(named) ? this.schema.getPossibleTypes(named) : [];
        const resolver = this.byField.get(`${holder.name}.${field.name}`);
        const copied =
          resolver?.hasValue() === true &&
          Object.values(callees([resolver.getCall(), ...resolver.getHandlers().map((handler) => handler.getCall())]))
            .flat()
            .some(holdsSensitive);
        const called =
          resolver === undefined || resolver.hasValue()
            ? []
            : (callees([resolver.getCall()])[resolver.getCall()?.kind ?? ''] ?? []);
        for (const { name } of types) {
          if (resolver === undefined || resolver.hasValue()) {
            holders.set(name, (holders.get(name) ?? new Set()).add(holder.name));
          }
          if (copied) {
            copies.add(name);
          }
          for (const signature of called) {
            const result = itemsOf(signature.result, listDepth(field.type));
            const list = results.get(name) ?? [];
            list.push(
              result === null
                ? { id: signature.id, holdsSensitive: holdsSensitive(signature) }
                : { ...signature, result },
            );
            results.set(name, list);
          }
        }
      }
    }
    // A value that is a part or a copy of one that may hold anything
    // sensitive may hold it too.
    const holds = (name: string): boolean => copies.has(name) || (results.get(name) ?? []).some(holdsSensitive);
    for (let changed = true; changed;) {
      changed = false;
      for (const [name, around] of holders) {
        if (!copies.has(name) && [...around].some(holds)) {
          copies.add(name);
          changed = true;
        }
      }
    }
    const parents = new Map<string, readonly WorkflowSignature[]>();
    for (const name of new Set([...results.keys(), ...copies])) {
      parents.set(name, [
        ...(results.get(name) ?? []),
        ...(copies.has(name) ? [{ id: name, holdsSensitive: true }] : []),
      ]);
    }
    return parents;
  }

  /**
   * Listens, and resolves once it accepts requests (LSN-001). It warns of
   * each field of the query and mutation types without a resolver.
   *
   * @throws Error if it is already started, or can't listen, naming the address.
   */
  async start(context: ListenerContext): Promise<void> {
    if (this.server !== undefined) {
      throw new Error(`${this.what} is already started`);
    }
    const host = this.config.host ?? DEFAULT_HOST;
    const server = createServer((request, response) => {
      this.count(request.socket, 1);
      response.on('close', () => {
        this.count(request.socket, -1);
      });
      this.serveHttp(context, request, response).catch((error: unknown) => {
        this.failedUnexpectedly({ method: request.method, path: pathOf(request.url) }, error);
        if (!response.headersSent) {
          response.writeHead(500, { 'content-type': JSON_TYPE, ...(this.stopping ? { connection: 'close' } : {}) });
        }
        response.end(JSON.stringify({ errors: [{ message: INTERNAL.message }] }));
      });
    });
    server.on('connection', (socket: Socket) => {
      this.connections.set(socket, 0);
      socket.on('close', () => this.connections.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error) => {
        reject(new Error(`${this.what} can't listen on ${host}:${String(this.config.port)}: ${messageOf(error)}`));
      });
      server.listen(this.config.port, host, () => {
        resolve();
      });
    });
    this.server = server;
    this.stopping = false;
    this.port = (server.address() as AddressInfo).port;
    for (const field of this.unimplemented()) {
      this.events.emit('field.unimplemented', { field });
    }
    this.logger.info('The GraphQL listener started', { listener: this.id, host, port: this.port, path: this.path });
  }

  // Counts a request that starts, or ends, on its connection.
  private count(socket: Socket, change: 1 | -1): void {
    const requests = this.connections.get(socket);
    if (requests !== undefined) {
      this.connections.set(socket, requests + change);
    }
  }

  /**
   * Takes no more requests, closes the connections without one in progress,
   * and lets those in progress finish, for up to the drain timeout (LSN-002),
   * after which it closes their connections.
   */
  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    this.port = undefined;
    // The requests in progress are answered with Connection: close, so that
    // their connections end with them.
    this.stopping = true;
    const closed = new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    // Node.js closes a kept-alive connection once it is idle, but not one that
    // hasn't carried a request yet, such as the spare connection a browser
    // opens, which would hold the stop until the drain timeout.
    for (const [socket, requests] of this.connections) {
      if (requests === 0) {
        socket.destroy();
      }
    }
    const drainTimeout = this.config.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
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
      this.logger.warn('Requests still in progress were cut off after the drain timeout', {
        listener: this.id,
        drainTimeout,
        connections: this.connections.size,
      });
      for (const socket of this.connections.keys()) {
        socket.destroy();
      }
      await closed;
    }
    this.logger.info('The GraphQL listener stopped', { listener: this.id });
  }

  /**
   * Handles one request without listening (`IInjectable`), such as one a
   * test describes, as one it receives: a `POST` of JSON to its path, which
   * goes through the same checks and resolvers.
   *
   * @param event The request: its `query`, the document, `operationName`,
   *   `variables`, and `headers`, which may give another `Accept` than a
   *   client's, `application/graphql-response+json, application/json;q=0.9`.
   * @throws Error if the event isn't an object with a query, or its headers
   *   aren't an object of texts.
   */
  async inject(context: ListenerContext, event: unknown): Promise<GraphqlReply> {
    if (!isRecord(event) || typeof event.query !== 'string') {
      throw new Error(`${this.what} takes a request with its query, such as { query: "{ order(id: 1) { status } }" }`);
    }
    const { query, operationName, variables, headers = {} } = event;
    if (!isRecord(headers) || Object.values(headers).some((value) => typeof value !== 'string')) {
      throw new Error(`${this.what}: the request's headers must be an object of texts, by name`);
    }
    const bytes = Buffer.from(
      JSON.stringify({
        query,
        ...(operationName === undefined ? {} : { operationName }),
        ...(variables === undefined ? {} : { variables }),
      }),
      'utf8',
    );
    const given = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    const answer = await this.handle(context, {
      method: 'POST',
      path: this.path,
      headers: { accept: CLIENT_ACCEPT, 'content-type': 'application/json', ...given },
      body: () => Promise.resolve(bytes.length > this.maxBodySize ? undefined : bytes),
      signal: new AbortController().signal,
      arrivedAt: performance.timeOrigin + performance.now(),
      port: undefined,
    });
    return { status: answer.status, ...(typeof answer.body === 'string' ? {} : answer.body) };
  }

  // The fields of the query and mutation types without a resolver.
  private unimplemented(): string[] {
    const types = [this.schema.getQueryType(), this.schema.getMutationType()];
    return types.flatMap((type) =>
      type === null || type === undefined
        ? []
        : Object.keys(type.getFields())
            .map((name) => `${type.name}.${name}`)
            .filter((field) => !this.byField.has(field)),
    );
  }

  // Answers a request of the server, unless its client goes away first.
  private async serveHttp(context: ListenerContext, request: IncomingMessage, response: ServerResponse): Promise<void> {
    // On the performance clock, as the telemetry times the spans under it.
    const arrivedAt = performance.timeOrigin + performance.now();
    const controller = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) {
        controller.abort();
      }
    });
    const answer = await this.handle(context, {
      method: request.method ?? 'GET',
      path: pathOf(request.url),
      headers: request.headers,
      body: () => readBody(request, this.maxBodySize),
      signal: controller.signal,
      arrivedAt,
      port: request.socket.localPort,
      query: queryOf(request.url),
    });
    if (controller.signal.aborted) {
      return;
    }
    const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
    response.writeHead(answer.status, {
      ...answer.headers,
      'content-length': String(Buffer.byteLength(text)),
      ...(this.stopping ? { connection: 'close' } : {}),
    });
    response.end(text);
  }

  // Handles one request in an execution of its own (LSN-007), with
  // `request` as its value, and the session the runtime gives from the
  // session mapping (EXC-004). The request has a server span (OBS-003),
  // from when it arrived until it is answered, which continues the trace
  // its client sent, if any. It is named for the listener, as the script
  // writes it, `GraphqlListener(api)` (OBS-011), whatever operation the
  // client chose, which its attributes give. Everything the execution does
  // runs in it, the spans of its fields among them, and the listener emits
  // its own events in it.
  private handle(context: ListenerContext, incoming: Incoming): Promise<Answer> {
    const { method, path, headers, signal, arrivedAt } = incoming;
    const served = path === this.path;
    const request = { method, path, headers };
    return context.execute({ values: { request }, session: this.options.session }, (execution) => {
      // While telemetry is off, nothing is built for it (OBS-006).
      const on = this.telemetry.enabled;
      let span: ISpan = NOOP_SPAN;
      if (on) {
        const named = (this.named ??= blockSpan(TYPE, this.id, { source: this.options.source }));
        span = this.telemetry.startSpan(named.name, {
          kind: 'server',
          parent: this.telemetry.extract(headers),
          startTime: arrivedAt,
          attributes: {
            ...named.attributes,
            'http.request.method': method,
            'http.route': served ? this.path : undefined,
            'url.path': path,
            'url.scheme': 'http',
            'server.port': incoming.port,
            ...sessionAttributes(execution.session, this.traced),
          },
        });
      }
      const exchange = on ? this.capturing(span, incoming) : undefined;
      return span.run(async () => {
        try {
          if (execution.sessionError !== undefined) {
            this.events.emit('session.unmapped', { error: execution.sessionError });
          }
          const state: RequestState = {
            context,
            execution,
            request,
            signal,
            span,
            spans: on ? new RequestSpans(this.telemetry, span) : undefined,
            exchange,
            operation: {},
            failures: 0,
            refused: false,
          };
          let outcome: Outcome;
          try {
            outcome = served
              ? await this.serve(state, incoming)
              : {
                  event: 'request.unmatched',
                  data: { method, path, status: 404 },
                  answer: httpError(404, 'Not found'),
                };
          } catch (error) {
            if (!signal.aborted) {
              this.failedUnexpectedly({ method, path, ...state.operation }, error);
            }
            outcome = {
              event: 'request.failed',
              data: { ...state.operation, status: 500 },
              answer: httpError(500, INTERNAL.message),
            };
          }
          if (on) {
            this.answered(span, outcome, state, method, served, arrivedAt);
            if (state.refused) {
              refuse(span);
            }
          }
          // What is sent, for what the span captures: nothing, for a client
          // that went away.
          if (exchange !== undefined && !signal.aborted) {
            exchange.sent = outcome.answer;
          }
          if (signal.aborted) {
            // The client went away: nothing is sent.
            this.events.emit('request.cancelled', { ...state.operation, duration: since(arrivedAt) });
          } else {
            this.events.emit(outcome.event, { ...outcome.data, duration: since(arrivedAt) });
          }
          return outcome.answer;
        } finally {
          // The listener's map reads the request as it came in, as its
          // Session does, whatever its operation.
          if (this.tracedMap !== undefined && span.isRecording()) {
            const named = this.named ?? blockSpan(TYPE, this.id);
            await this.tracedMaps.record(
              span,
              { key: this, type: TYPE, id: this.id, name: named.name, traced: this.tracedMap },
              { config: execution.values().config, session: execution.values().session, request },
            );
          }
          span.end();
        }
      });
    });
  }

  // Keeps what the request's span captures of `requests` (OBS-014), which it
  // builds when it ends, if it qualifies: the query string, with what holds
  // credentials redacted, the headers the operator names, never those of
  // OBS-012, and the body, as the listener read it: its document, as
  // `graphql.document`, and its variables, once it is read as a GraphQL
  // request, or else the body itself, JSON as its value, and bytes that
  // aren't JSON by their type and size; and, once it is answered, the
  // answer's headers and body, as they were sent. Nothing is kept, nor any
  // closure made, unless the span captures `requests`.
  private capturing(span: ISpan, incoming: Incoming): Exchange | undefined {
    if (!captures(this.telemetry, 'requests') || !span.isRecording()) {
      return undefined;
    }
    const exchange: Exchange = {};
    capture(span, 'requests', () => {
      const { read, sent } = exchange;
      const { query, headers } = incoming;
      return {
        'url.query': query === undefined ? undefined : redactedQuery(query),
        ...headerAttributes(this.telemetry, 'http.request.header.', headers),
        'graphql.document': read?.params?.query,
        'tessere.graphql.variables': read?.params?.variables,
        'http.request.body.content':
          read === undefined || read.params !== undefined
            ? undefined
            : capturedBody(read.body, headerOf(headers, 'content-type')),
        ...headerAttributes(this.telemetry, 'http.response.header.', sent?.headers),
        'http.response.body.content':
          sent === undefined ? undefined : capturedBody(sent.body, sent.headers['content-type']),
      };
    });
    return exchange;
  }

  // How a request to the listener's path ends: read and checked as GraphQL
  // over HTTP says, then its operation run. With GraphiQL, a browser that
  // opens the path gets its page.
  private async serve(state: RequestState, incoming: Incoming): Promise<Outcome> {
    if (incoming.method === 'GET' && this.graphiql !== undefined && acceptsHtml(headerOf(incoming.headers, 'accept'))) {
      return {
        event: 'graphiql.served',
        data: { status: 200 },
        answer: { status: 200, headers: GRAPHIQL_HEADERS, body: this.graphiql },
      };
    }
    if (incoming.method !== 'POST') {
      return rejected(405, 'method', 'Only POST is served', {
        allow: this.graphiql === undefined ? 'POST' : 'GET, POST',
      });
    }
    const mediaType = chooseMediaType(headerOf(incoming.headers, 'accept'));
    if (mediaType === undefined) {
      return rejected(406, 'accept', 'Accept must take application/graphql-response+json or application/json');
    }
    if (!isJsonRequest(headerOf(incoming.headers, 'content-type'))) {
      return rejected(415, 'media-type', 'The body must be application/json');
    }
    const bytes = await incoming.body();
    if (bytes === undefined) {
      return rejected(413, 'size', 'The body is too large', { connection: 'close' });
    }
    let body: unknown;
    try {
      body = JSON.parse(bytes.toString('utf8'));
    } catch {
      if (state.exchange !== undefined) {
        state.exchange.read = { body: bytes };
      }
      return rejected(400, 'body', 'The body must be JSON');
    }
    const params = readRequestParams(body);
    if (state.exchange !== undefined) {
      state.exchange.read = { body, params: 'problems' in params ? undefined : params };
    }
    if ('problems' in params) {
      return refused(
        422,
        'parameters',
        mediaType,
        params.problems.map((problem) => new GraphQLError(problem)),
      );
    }
    let document: DocumentNode;
    try {
      document = parseDocument(params.query);
    } catch (error) {
      if (error instanceof GraphQLError) {
        return refused(400, 'syntax', mediaType, [error]);
      }
      throw error;
    }
    const invalid = validateDocument(this.schema, document, {
      introspection: this.introspection,
      maxDepth: this.maxDepth,
    });
    if (invalid.length > 0) {
      return refused(422, 'validation', mediaType, invalid);
    }
    const operation = selectOperation(document, params.operationName);
    if (operation instanceof GraphQLError) {
      return refused(422, 'operation', mediaType, [operation]);
    }
    const type = operationTypeOf(operation);
    const name = operation.name?.value;
    state.operation = { operation: type, ...(name === undefined ? {} : { operationName: name }) };
    // The resolvers read the operation, and the request's span gives it. The
    // span keeps its name, the listener's: the client chooses the operation.
    state.execution.set('request', { ...state.request, operation: type, operationName: name });
    state.span.setAttributes({ 'graphql.operation.type': type, 'graphql.operation.name': name });
    this.events.emit('request.received', state.operation);
    if (type === 'subscription') {
      return refused(
        422,
        'operation',
        mediaType,
        [new GraphQLError('Subscriptions are not served', { nodes: operation })],
        state.operation,
      );
    }
    const variables = checkVariables(this.schema, operation, params.variables, { hideNames: !this.introspection });
    if (variables.length > 0) {
      // Variables that don't fit an operation it serves are the client's
      // fault (OBS-014).
      state.refused = true;
      return refused(422, 'variables', mediaType, variables, state.operation);
    }
    let result: ExecutionResult;
    try {
      result = await execute({
        schema: this.schema,
        document,
        operationName: params.operationName,
        variableValues: params.variables ?? {},
        contextValue: state,
        fieldResolver: this.resolveField,
        typeResolver: typeOf,
        hideSuggestions: !this.introspection,
        abortSignal: state.signal,
      });
    } catch (error) {
      if (state.signal.aborted) {
        // The client went away: the request ends cancelled, and nothing is sent.
        return { event: 'request.failed', data: state.operation, answer: httpError(500, INTERNAL.message) };
      }
      throw error;
    } finally {
      // No field is resolved after the operation has run: the spans of its
      // fields end, each at the time its last item ended.
      state.spans?.close();
    }
    if (result.data === undefined) {
      // An error of the request that graphql-js found, which the checks
      // above didn't: its messages can show a variable's value, which the
      // event doesn't.
      state.refused = true;
      return {
        event: 'request.rejected',
        data: { reason: 'variables', problems: ["A variable doesn't fit its type"], ...state.operation, status: 422 },
        answer: {
          status: 422,
          headers: { 'content-type': `${mediaType}; charset=utf-8` },
          body: { errors: (result.errors ?? []).map((error) => error.toJSON()) },
        },
      };
    }
    const errors = (result.errors ?? []).map((error) => this.shown(error, state));
    const status = responseStatus(errors.length, mediaType);
    return {
      event: 'request.completed',
      data: { ...state.operation, status, errors: errors.length },
      answer: {
        status,
        headers: { 'content-type': `${mediaType}; charset=utf-8` },
        body: errors.length > 0 ? { errors, data: result.data } : { data: result.data },
      },
    };
  }

  // An error of a field, as the response shows it: one of the script's, or
  // one the listener gives itself, as it is, and any other, graphql-js's
  // own, such as for null in a field that can't be null, which the checks
  // of each value should have found, as `Internal error`.
  private shown(error: GraphQLError, state: RequestState): GraphQLFormattedError {
    if (error.cause instanceof FieldAnswer) {
      return error.toJSON();
    }
    const path = formatPath(error.path ?? []);
    state.failures += 1;
    this.failedUnexpectedly({ ...state.operation, path }, error);
    this.events.emit('field.failed', { path, reason: 'internal' });
    const { locations, path: at } = error.toJSON();
    return {
      message: INTERNAL.message,
      ...(locations === undefined ? {} : { locations }),
      ...(at === undefined ? {} : { path: at }),
      extensions: { code: INTERNAL.code },
    };
  }

  // What graphql-js calls for each field of each value the request reads. A
  // field with a resolver runs it; a field of the query or the mutation
  // type without one is not implemented; any other reads the property of
  // its name of the object it is a field of, as GraphQL's default resolver
  // does, which is checked against the field's type. A field without a
  // resolver is no block of the script, and has no span: an error of the
  // listener's that replaces the error it is answered with acts in the
  // request's span (OBS-011).
  private readonly resolveField = (
    source: unknown,
    args: Readonly<Record<string, unknown>>,
    state: RequestState,
    info: GraphQLResolveInfo,
  ): unknown => {
    const field = `${info.parentType.name}.${info.fieldName}`;
    const resolver = this.byField.get(field);
    const root = info.path.prev === undefined;
    const values: FieldValues = {
      args,
      parent: root ? null : source,
      vars: {},
      workflow: undefined,
      agent: undefined,
      framed: resolver !== undefined,
    };
    if (resolver !== undefined) {
      return this.resolve(resolver, state, values, info, field);
    }
    const path = (): string => formatPath(responsePathAsArray(info.path));
    if (root) {
      return this.notImplemented(state, values, { field, path: path() }, state.spans?.anchor(info.path));
    }
    const value = isRecord(source) && Object.hasOwn(source, info.fieldName) ? source[info.fieldName] : undefined;
    const problems = checkOutput(this.schema, value, info.returnType);
    if (problems.length === 0) {
      return value;
    }
    const at = responsePathAsArray(info.path);
    return this.fail(
      state,
      values,
      { field, path: path(), reason: 'data', problems: problems.map((problem) => describe(at, problem)) },
      undefined,
      state.spans?.anchor(info.path),
    ).then((answer) => {
      throw answer;
    });
  };

  // Resolves one field with its resolver: its handlers, in order, any of
  // which can answer with an error; then its call, whose result is kept as
  // `workflow` or `agent`; then its errors, the first of which whose
  // condition holds answers; and else its value, or its call's result,
  // checked against the field's type.
  //
  // Each field it resolves is a debug frame of its own, at the resolver,
  // named after its type, `Query(orders)`, `Mutation(placeOrder)` or
  // `Field(Order.customer)`, on a thread named after the operation and the
  // field's path, from a point at the field to the reply with its value or
  // the error that answers it (DBG-011).
  //
  // The field has a span of the same name (OBS-011), which its items share:
  // one for each field of the request, by its path, every index of a list
  // as one, `orders.*.customer`, the child of the span of the field above
  // it that has one. It gives how many items it resolved, and fails if any
  // failed. What its handlers and its call do for an item runs in it.
  private resolve(
    resolver: GraphqlResolver,
    state: RequestState,
    values: FieldValues,
    info: GraphQLResolveInfo,
    field: string,
  ): Promise<unknown> {
    const path = formatPath(responsePathAsArray(info.path));
    const { operation, operationName } = state.operation;
    const named = operationName ?? operation;
    const source = resolver.getSource();
    const type =
      info.parentType === info.schema.getQueryType()
        ? 'Query'
        : info.parentType === info.schema.getMutationType()
          ? 'Mutation'
          : 'Field';
    // A field of a type by its coordinate, since a field's name is unique
    // only within its type.
    const id = type === 'Field' ? field : resolver.getId();
    const frame = { name: debugName(type, id), thread: named === undefined ? path : `${named} ${path}`, source };
    const shared = state.spans?.field(info.path, () => {
      let built = this.fieldNames.get(field);
      if (built === undefined) {
        built = blockSpan(type, id, { source });
        this.fieldNames.set(field, built);
      }
      return built;
    });
    return this.within(state, shared, () =>
      this.traceField(resolver, { type, id, field }, state, values, shared, () =>
        this.resolveIn(resolver, state, values, info, { field, path, frame, source }, shared),
      ),
    );
  }

  // Runs a field's work, and gives the field's span the values of its
  // resolver's traced map (OBS-013), once its first value in the request is
  // resolved or has failed, and not for those after it, which share the
  // span, in the scope of its errors and its value without what `vars`
  // holds. `vars` is there, undefined, since its expressions are compiled in
  // the scope of the resolver's blocks, which `tessere validate` keeps them
  // from reading.
  private async traceField<T>(
    resolver: GraphqlResolver,
    block: { readonly type: string; readonly id: string; readonly field: string },
    state: RequestState,
    values: FieldValues,
    shared: SharedSpan | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } finally {
      const map = resolver.getTraced();
      if (map !== undefined && shared !== undefined && shared.span.isRecording() && !this.tracedFields.has(shared)) {
        this.tracedFields.add(shared);
        const named = this.fieldNames.get(block.field) ?? blockSpan(block.type, block.id);
        await this.tracedMaps.record(
          shared.span,
          {
            key: resolver,
            type: block.type,
            id: block.id,
            name: named.name,
            traced: map,
            called: {
              ...callees([resolver.getCall(), ...resolver.getHandlers().map((handler) => handler.getCall())]),
              // A field of the query or the mutation type has no parent.
              ...(block.type === 'Field' ? { parent: this.parentsOf(block.field.split('.', 1)[0] ?? '') } : {}),
            },
          },
          { ...this.scope(state, values), vars: undefined },
        );
      }
    }
  }

  // A field's work with its resolver, in its debug frame: see `resolve`.
  private resolveIn(
    resolver: GraphqlResolver,
    state: RequestState,
    values: FieldValues,
    info: GraphQLResolveInfo,
    at: {
      readonly field: string;
      readonly path: string;
      readonly frame: { readonly name: string; readonly thread: string; readonly source?: SourceLocation | undefined };
      readonly source: SourceLocation | undefined;
    },
    shared: SharedSpan | undefined,
  ): Promise<unknown> {
    const { field, path, frame, source } = at;
    return this.debug.frame(frame, async () => {
      if (this.debug.enabled) {
        const { request } = state.execution.values();
        await this.debug.point({
          name: 'event',
          source,
          values: { request, args: values.args, parent: values.parent },
        });
      }
      let value: unknown;
      try {
        value = await this.resolved(resolver, state, values, info, { field, path }, shared);
      } catch (error) {
        if (this.debug.enabled && error instanceof FieldAnswer) {
          await this.reply(error.source ?? source, state, values, {
            error: { message: error.message, extensions: error.extensions },
          });
        }
        throw error;
      }
      if (this.debug.enabled) {
        await this.reply(source, state, values, { value });
      }
      return value;
    });
  }

  // Runs the work of an item of a field in the span its items share, if
  // telemetry is on, and notes how the item ended: failed, with what failed
  // it, when the work throws, but for an error of the script's that answers
  // the field as the script says (OBS-011), which is the client's: it
  // refuses the span, and the request's (OBS-014).
  private async within<T>(state: RequestState, shared: SharedSpan | undefined, work: () => Promise<T>): Promise<T> {
    if (shared === undefined) {
      return work();
    }
    let result: T;
    try {
      result = await shared.span.run(work);
    } catch (error) {
      if (isRefusal(error, state)) {
        state.refused = true;
        refuse(shared.span);
      }
      shared.settle(error instanceof FieldAnswer ? error.fault : { error });
      throw error;
    }
    shared.settle(undefined);
    return result;
  }

  // The span of a block tried for an item inside the span of another, a
  // handler's or an error's, which the items share, named as the script
  // writes it, `Handler`, `Error(missing)`, or, for one of the listener's own
  // reached through an alias, `Handler(@check-token)`, whose `code.*` are
  // where it is defined (OBS-011). Its name and attributes are built the
  // first time, and kept. Undefined while telemetry is off.
  private tried(
    state: RequestState,
    holder: SharedSpan | undefined,
    block: object,
    type: string,
    id: string | undefined,
    source: SourceLocation | undefined,
    reference: boolean,
  ): SharedSpan | undefined {
    if (holder === undefined || state.spans === undefined) {
      return undefined;
    }
    const names = reference ? this.aliases : this.blocks;
    let named = names.get(block);
    if (named === undefined) {
      named = blockSpan(type, id, { reference, source });
      names.set(block, named);
    }
    return state.spans.inside(holder, named);
  }

  // Tries an error for an item, in its span: whether its condition holds,
  // which the span gives as `tessere.condition` if it has one, and, if it
  // does, the answer it gives. One whose expressions fail fails its span.
  // What its condition reads, `called` gives what its scope's `workflow`,
  // `agent` and `parent` may hold, by which they are masked.
  private tryError(
    form: GraphqlErrorForm,
    tried: SharedSpan | undefined,
    state: RequestState,
    values: FieldValues,
    called: () => Callees,
    replaced?: { readonly message: string; readonly code: string },
  ): Promise<GraphqlFieldAnswer | undefined> {
    return this.within(state, tried, async () => {
      const scope = this.scope(state, values);
      this.captureReads(form, tried, scope, called);
      const holds = await form.matches(scope);
      if (!form.isUnconditional()) {
        tried?.holds(holds);
      }
      return holds ? await form.answer(scope, replaced) : undefined;
    });
  }

  // Gives an error's span what its condition read, as
  // `tessere.condition.reads`, which it builds when it ends, if the operator
  // captures conditions and it qualifies (OBS-014): once for the items of a
  // field that share the span, the first item's, as its traced values are
  // evaluated once. Masked as a field's traced values are: a header of
  // OBS-012 as REDACTED, and what the Result of a workflow or an agent that
  // its scope's `workflow`, `agent` or `parent` may hold, which `called`
  // gives, marks sensitive as ‹sensitive›. Nothing is kept otherwise.
  private captureReads(
    form: GraphqlErrorForm,
    tried: SharedSpan | undefined,
    scope: Readonly<Record<string, unknown>>,
    called: () => Callees,
  ): void {
    const condition = form.getCondition();
    if (
      condition === undefined ||
      tried === undefined ||
      this.conditionsCaptured.has(tried) ||
      !captures(this.telemetry, 'conditions')
    ) {
      return;
    }
    this.conditionsCaptured.add(tried);
    let known: Callees | undefined;
    captureConditionReads(
      this.telemetry,
      tried.span,
      condition,
      scope,
      (resolver) => headerMasked(resolver) ?? calledMask(resolver, (known ??= called())),
    );
  }

  // What the scope of an error of a resolver or a handler may hold of what
  // a call gave back: its call's result, as `workflow` or `agent`, and, for
  // a field of an object type, `field` being its coordinate, such as
  // `Order.customer`, what its parent may hold.
  private calleesOf(call: WorkflowCall | undefined, field: string): Callees {
    const [type = ''] = field.split('.', 1);
    return { ...callees([call]), parent: this.parentsOf(type) };
  }

  // What the scope of an error of the listener's, which replaces its own
  // and which any field may reach, may hold of what a call gave back: the
  // results of every resolver's and handler's calls, and what the parent of
  // any field may hold.
  private anyCallees(): Callees {
    this.parents ??= this.parentSignatures();
    const resolvers = [...this.byField.values()];
    return {
      ...callees(
        resolvers.flatMap((resolver) => [
          resolver.getCall(),
          ...resolver.getHandlers().map((handler) => handler.getCall()),
        ]),
      ),
      parent: [...this.parents.values()].flat(),
    };
  }

  // Emits one of the listener's own events in the request's span, whose
  // record carries it, whatever span of a field or a block is current: those
  // are for what the script's blocks do (OBS-011).
  private emit(state: RequestState, name: GraphqlListenerEvent, data: Readonly<Record<string, unknown>>): void {
    state.span.run(() => {
      this.events.emit(name, data);
    });
  }

  // The reply's point of a field, with its value or the error that answers
  // it, before graphql-js puts it in the response. One whose request has
  // been cancelled isn't sent.
  private async reply(
    source: SourceLocation | undefined,
    state: RequestState,
    values: FieldValues,
    response: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.debug.point({
      name: 'reply',
      source,
      values: { ...this.fieldValues(state, values), response },
      ...(state.signal.aborted ? { note: 'not sent: the request was cancelled' } : {}),
    });
  }

  // What a field's debug points expose: the values its expressions read,
  // without the service's config, which the debugger shows beside them.
  private fieldValues(state: RequestState, values: FieldValues): Record<string, unknown> {
    return Object.fromEntries(Object.entries(this.scope(state, values)).filter(([name]) => name !== 'config'));
  }

  // Reports a failure of one of the script's expressions to the debugger, at
  // the definition that holds it, before the field is answered because of it
  // (DBG-011). A failure of the workflow or agent is its own to report.
  private async failed(
    source: SourceLocation | undefined,
    state: RequestState,
    values: FieldValues,
    error: unknown,
    more: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    if (this.debug.enabled && values.framed) {
      await this.debug.point({
        name: 'failure',
        source,
        values: { ...this.fieldValues(state, values), ...more },
        error,
      });
    }
  }

  // A field's value, from its resolver: see `resolve`. `field` is the span
  // its items share, which each handler's and error's that it tries is the
  // child of.
  private async resolved(
    resolver: GraphqlResolver,
    state: RequestState,
    values: FieldValues,
    info: GraphQLResolveInfo,
    ids: { readonly field: string; readonly path: string },
    field: SharedSpan | undefined,
  ): Promise<unknown> {
    try {
      for (const handler of resolver.getHandlers()) {
        const reference = this.handlers.has(handler);
        const tried = this.tried(state, field, handler, 'Handler', handler.getId(), handler.getSource(), reference);
        await this.within(state, tried, () => this.runHandler(handler, state, values, ids, tried));
      }
      const call = resolver.getCall();
      const called = call === undefined ? ids : { ...ids, [call.kind]: call.getWorkflowId() };
      let result: unknown;
      if (call !== undefined) {
        result = await this.run(call, state, values, called, field);
        values[call.kind] = result;
      }
      await this.tryErrors(resolver.getErrors(), state, values, called, field, () =>
        this.calleesOf(resolver.getCall(), ids.field),
      );
      let value: unknown;
      try {
        value = await resolver.getValue(this.scope(state, values), result);
      } catch (error) {
        await this.failed(resolver.getSource(), state, values, error);
        throw await this.fail(state, values, { ...called, reason: 'value', error: messageOf(error) }, error, field);
      }
      const problems = checkOutput(this.schema, value, info.returnType);
      if (problems.length > 0) {
        const at = responsePathAsArray(info.path);
        const described = problems.map((problem) => describe(at, problem));
        const error = new Error(described.join('; '));
        await this.failed(resolver.getSource(), state, values, error, { value });
        throw await this.fail(state, values, { ...called, reason: 'data', problems: described }, error, field);
      }
      return value;
    } catch (error) {
      if (error instanceof FieldAnswer) {
        throw error;
      }
      // A fault the script did not cause: the operator needs the error
      // itself (LOG-021).
      state.span.run(() => {
        this.failedUnexpectedly({ ...state.operation, ...ids }, error);
      });
      throw await this.fail(state, values, { ...ids, reason: 'internal' }, error, field);
    }
  }

  // Runs one handler, before its resolver's call: its call, if it has one,
  // whose result only its store and its errors read; its store, whose
  // values are added to the field's `vars`; and its errors, the first of
  // which whose condition holds answers the field. A store that fails fails
  // the field, without trying the errors, which only ever see what
  // succeeded. A handler that doesn't answer lets the next one run. It runs
  // in `tried`, the span that the items of its field share for it, the
  // child of its field's.
  private async runHandler(
    handler: GraphqlHandler,
    state: RequestState,
    values: FieldValues,
    fields: Readonly<Record<string, unknown>>,
    tried: SharedSpan | undefined,
  ): Promise<void> {
    const call = handler.getCall();
    const handlerId = handler.getId();
    const ids = {
      ...fields,
      ...(handlerId === undefined ? {} : { handler: handlerId }),
      ...(call === undefined ? {} : { [call.kind]: call.getWorkflowId() }),
    };
    // Its call's result is its own: what comes after it reads what it keeps.
    const own: FieldValues = { ...values, workflow: undefined, agent: undefined };
    if (call !== undefined) {
      own[call.kind] = await this.run(call, state, own, ids, tried);
    }
    let stored: Readonly<Record<string, unknown>> | undefined;
    try {
      stored = await handler.getStore(this.scope(state, own));
    } catch (error) {
      await this.failed(handler.getSource(), state, own, error);
      throw await this.fail(state, own, { ...ids, reason: 'store', error: messageOf(error) }, error, tried);
    }
    if (stored !== undefined) {
      // A value that is undefined is left out; null is kept.
      const given = Object.entries(stored).filter(([, value]) => value !== undefined);
      values.vars = { ...values.vars, ...Object.fromEntries(given) };
      own.vars = values.vars;
    }
    await this.tryErrors(handler.getErrors(), state, own, ids, tried, () =>
      this.calleesOf(call, typeof fields.field === 'string' ? fields.field : ''),
    );
  }

  // Runs the call of a resolver or a handler, with the parameters it maps
  // from the field's values, and gives its result. The call has no span of
  // its own: the run of what it calls, which the workflow or the agent
  // starts, `Workflow(@order)`, the child of the span current here,
  // `holder`'s, is the call's (OBS-011), and what it fails with fails
  // `holder` too.
  private async run(
    call: WorkflowCall,
    state: RequestState,
    values: FieldValues,
    ids: Readonly<Record<string, unknown>>,
    holder: SharedSpan | undefined,
  ): Promise<WorkflowResult> {
    let params: WorkflowRequest | undefined;
    try {
      params = await call.getParams(this.scope(state, values));
    } catch (error) {
      await this.failed(call.getSource(), state, values, error);
      throw await this.fail(state, values, { ...ids, reason: 'mapping', error: messageOf(error) }, error, holder);
    }
    // A client that went away starts no more runs: nothing will be sent.
    if (state.signal.aborted) {
      throw new FieldAnswer(INTERNAL.message, { code: INTERNAL.code });
    }
    // The call's point, once its parameters are mapped (DBG-011). The run of
    // what it calls has a frame of its own.
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'call',
        source: call.getSource(),
        values: { ...this.fieldValues(state, values), params },
      });
    }
    try {
      return await state.context.workflowResolver(call.getWorkflowId(), params as WorkflowRequest);
    } catch (error) {
      // Parameters that the workflow or agent rejects are a mistake in the
      // script, not in the request (LSN-009); it reports nothing, since it
      // hasn't started, so the field's failure says what is wrong.
      if (error instanceof WorkflowParamsError) {
        await this.failed(call.getSource(), state, values, error, { params });
        throw await this.fail(state, values, { ...ids, reason: 'parameters', problems: error.problems }, error, holder);
      }
      // The workflow or agent reports its own failure, with the error (WF-041).
      throw await this.fail(state, values, { ...ids, reason: call.kind }, error, holder);
    }
  }

  // Tries errors in order: the first whose condition holds answers the
  // field with it. One whose expressions fail fails the field. Each error
  // tried has a span, the child of `holder`'s, the handler's or the
  // field's, with the result of its condition, if it has one; those after
  // the one that answers, never tried, have none (OBS-011).
  private async tryErrors(
    errors: readonly GraphqlErrorForm[],
    state: RequestState,
    values: FieldValues,
    ids: Readonly<Record<string, unknown>>,
    holder: SharedSpan | undefined,
    called: () => Callees,
  ): Promise<void> {
    for (const form of errors) {
      const errorId = form.getId();
      const tried = this.tried(state, holder, form, 'Error', errorId, form.getSource(), this.errors.has(form));
      let answer: GraphqlFieldAnswer | undefined;
      try {
        answer = await this.tryError(form, tried, state, values, called);
      } catch (error) {
        await this.failed(form.getSource(), state, values, error);
        throw await this.fail(
          state,
          values,
          { ...ids, ...(errorId === undefined ? {} : { errorId }), reason: 'error', error: messageOf(error) },
          error,
          holder,
        );
      }
      if (answer !== undefined) {
        // The error that answers the field is a refusal, the client's fault,
        // as the field's span is (OBS-014): its span, which the field's items
        // share, captures what its condition read under `failed`.
        if (tried !== undefined && !state.signal.aborted) {
          refuse(tried.span);
        }
        throw new FieldAnswer(answer.message, answer.extensions, form.getSource(), undefined, true);
      }
    }
  }

  // The values a field's expressions read: the execution's, and the field's
  // own.
  private scope(state: RequestState, values: FieldValues): Readonly<Record<string, unknown>> {
    return {
      ...state.execution.values(),
      args: values.args,
      parent: values.parent,
      vars: values.vars,
      workflow: values.workflow,
      agent: values.agent,
    };
  }

  // A field that failed, with `error`, which fails the spans it passes
  // through: it is answered with the error the listener gives itself,
  // `Internal error`, or the error of the script's that replaces it, which
  // acts in `holder`, the span current where the field failed, and
  // field.failed says why, in the request's span.
  private async fail(
    state: RequestState,
    values: FieldValues,
    data: Readonly<Record<string, unknown>>,
    error: unknown,
    holder: SharedSpan | undefined,
  ): Promise<FieldAnswer> {
    state.failures += 1;
    const { answer, data: reported, failure } = await this.builtIn('internal', state, values, data, holder, { error });
    if (failure !== undefined) {
      await this.failed(failure.source, state, values, failure.error);
    }
    this.emit(state, 'field.failed', reported);
    return answer;
  }

  // A field of the query or the mutation type without a resolver. Only an
  // error of the script's that replaces its error, and fails, makes it a
  // failure.
  private async notImplemented(
    state: RequestState,
    values: FieldValues,
    data: Readonly<Record<string, unknown>>,
    holder: SharedSpan | undefined,
  ): Promise<never> {
    const {
      answer,
      data: reported,
      failed,
    } = await this.builtIn('not-implemented', state, values, data, holder, undefined);
    if (failed) {
      state.failures += 1;
      this.emit(state, 'field.failed', reported);
    }
    throw answer;
  }

  // An error the listener gives a field itself: the error of the
  // listener's that replaces it, if there is one and its condition holds,
  // else its own (RSP-002). A replacement that fails is the script's error:
  // the field gets the plain `Internal error`. `fault` is what failed the
  // field, if anything did, which the answer carries.
  //
  // The replacement acts here, so its span is the child of `holder`'s, the
  // span current where the listener builds the error: the handler's or the
  // field's where the field failed, or the request's, for a field without a
  // resolver. It is named as the error, without `@`, with the result of its
  // condition, if it has one, and its items share it as a field's do
  // (OBS-011). An error the listener gives itself, with no block, has no
  // span.
  private async builtIn(
    id: 'internal' | 'not-implemented',
    state: RequestState,
    values: FieldValues,
    data: Readonly<Record<string, unknown>>,
    holder: SharedSpan | undefined,
    fault: Fault | undefined,
  ): Promise<{
    answer: FieldAnswer;
    data: Readonly<Record<string, unknown>>;
    failed: boolean;
    /** The error of the script's that replaces the listener's and failed, for the debugger. */
    failure?: { readonly source: SourceLocation | undefined; readonly error: unknown };
  }> {
    const plain = BUILT_IN_ERRORS[id] ?? INTERNAL;
    const own = { answer: new FieldAnswer(plain.message, { code: plain.code }, undefined, fault), data, failed: false };
    const override = this.overrides.get(id);
    if (override === undefined) {
      return own;
    }
    const tried = this.tried(state, holder, override, 'Error', id, override.getSource(), false);
    try {
      const answer = await this.tryError(override, tried, state, values, () => this.anyCallees(), plain);
      if (answer === undefined) {
        return own;
      }
      return {
        answer: new FieldAnswer(answer.message, answer.extensions, override.getSource(), fault),
        data: { ...data, errorId: id },
        failed: false,
      };
    } catch (error) {
      // The failure is the replacement's now: the problems of the one it
      // replaced, for parameters or data, no longer say why.
      const { problems: _problems, ...rest } = data;
      return {
        answer: new FieldAnswer(INTERNAL.message, { code: INTERNAL.code }, undefined, fault ?? { error }),
        data: { ...rest, errorId: id, reason: 'error', error: messageOf(error) },
        failed: true,
        failure: { source: override.getSource(), error },
      };
    }
  }

  // What a request's span and the duration of requests say once it is
  // answered: its status, failing the span for a 5xx, as HTTP's conventions
  // say, and for a field that failed.
  private answered(
    span: ISpan,
    outcome: Outcome,
    state: RequestState,
    method: string,
    served: boolean,
    arrivedAt: number,
  ): void {
    const { status } = outcome.answer;
    let errorType: string | undefined;
    if (status >= 500) {
      errorType = String(status);
    } else if (state.failures > 0) {
      errorType = INTERNAL.code;
    }
    span.setAttributes({ 'http.response.status_code': status });
    if (errorType !== undefined) {
      span.fail(errorType);
    }
    this.durations.record(since(arrivedAt), {
      'http.request.method': method,
      'http.route': served ? this.path : undefined,
      'http.response.status_code': status,
      'url.scheme': 'http',
      'graphql.operation.type': state.operation.operation,
      'error.type': errorType,
      'tessere.component.id': this.id,
    });
  }

  // A request failed for a reason the script did not cause: the operator
  // needs the error itself (LOG-021).
  private failedUnexpectedly(fields: Readonly<Record<string, unknown>>, error: unknown): void {
    this.logger.error('A GraphQL request failed unexpectedly', {
      listener: this.id,
      ...fields,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
  }
}

// How many lists a field's type is inside, such as 2 for [[Order!]]!.
function listDepth(type: GraphQLOutputType): number {
  const nullable = getNullableType(type);
  return isListType(nullable) ? 1 + listDepth(nullable.ofType) : 0;
}

// The schema of an item of a call's Result, as many lists deep: undefined for
// a Result that is undefined, and null for one that isn't that deep a list,
// which then says nothing of what an item holds.
function itemsOf(result: Schema | undefined, depth: number): Schema | undefined | null {
  if (depth === 0 || result === undefined) {
    return result;
  }
  return result.type === 'array' && result.items !== undefined ? itemsOf(result.items, depth - 1) : null;
}
