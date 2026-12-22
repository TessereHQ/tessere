import type {
  BlockSpan,
  Config,
  IConnector,
  IEventEmitter,
  IHistogram,
  ISpan,
  ITelemetry,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import { blockSpan, capture, captures, errorCauses, NOOP_TELEMETRY } from '@tessere/core';
import type {
  AbstractCursor,
  Collection,
  Db,
  Document,
  MongoClient,
  MongoClientOptions,
  Sort,
  TopologyDescriptionChangedEvent,
} from 'mongodb';
import { DocumentError } from './Documents';
import { createClient } from './Driver';
import { MongodbConnectorConfigError, MongodbConnectorError, Problem } from './Errors';
import type { MongodbErrorCode, MongodbErrorFields } from './Errors';
import { MongodbQuery } from './MongodbQuery';
import { fillOperation, PARTS, readOperation } from './Operation';
import type { Filled, Operation } from './Operation';
import type { MongodbConnectorResponse, MongodbDocument } from './Responses';
import { fromBson, UnsafeNumberError, ValueError } from './Values';

export const TYPE = 'MongodbConnector';

// The type of a connector's query, as the script writes it inside its connector.
const QUERY_TYPE = 'Query';

// The manifest's defaults.
const DEFAULT_POOL_SIZE = 10;
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_MAX_DOCUMENTS = 1000;
const DEFAULT_APPLICATION_NAME = 'tessere';

/** The events a MongoDB connector emits. */
export type MongodbConnectorEvent = 'queries.checked' | 'call.completed' | 'call.retried' | 'call.failed';

export type MongodbConnectorConfig = Config & {
  /** Where the deployment is, as `mongodb://host:27017` or `mongodb+srv://cluster.example.com`. */
  uri?: string;
  /** The database the connector works in. */
  database?: string;
  /** The user it signs in as, when the uri doesn't say. */
  user?: string;
  password?: string;
  /** The certificate, in PEM, of the authority to trust; it turns TLS on. */
  tlsCa?: string;
  /** Whether the connector refuses every write. False if not given. */
  readOnly?: boolean;
  /** How many connections it keeps at most. 10 if not given. */
  poolSize?: number;
  /** Milliseconds an attempt of an operation may take. 30000 if not given. */
  timeout?: number;
  /** Documents a step may get. 1000 if not given. */
  maxDocuments?: number;
  /** How many times an operation that failed in a way that is safe to repeat is tried again. 0 if not given. */
  retryCount?: number;
  /** Milliseconds to wait before each retry. 0 if not given. */
  retryDelay?: number;
  /** Whether the collections of the queries are checked when the service starts. True if not given. */
  verify?: boolean;
  /** The name the connections give, as their `appName`. `tessere` if not given. */
  applicationName?: string;
};

/** What a `MongodbConnector` may be made without. */
export type MongodbConnectorOptions = {
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * What a ConnectorStep asks of the connector, in its options: one of its
 * queries, or an operation of the step's own, and the values of the
 * parameters, by name.
 */
export type MongodbConnectorRequest = {
  query?: MongodbQuery;
  collection?: string;
  operation?: string;
  filter?: unknown;
  projection?: unknown;
  sort?: unknown;
  skip?: unknown;
  limit?: unknown;
  pipeline?: unknown;
  document?: unknown;
  documents?: unknown;
  update?: unknown;
  replacement?: unknown;
  upsert?: unknown;
  params?: Readonly<Record<string, unknown>>;
};

// What events and errors name an operation by: its query's id, if it is one,
// its collection and its name.
type Label = { query?: string; collection?: string; operation?: string };

// The server telemetry names, from a uri with one host: its name and port.
// A uri with several hosts, or a mongodb+srv one, names a deployment rather
// than a server, so neither is given.
function serverOf(uri: string | undefined): { address?: string; port?: number } {
  if (uri?.startsWith('mongodb://') !== true) {
    return {};
  }
  try {
    const url = new URL(uri);
    return url.hostname === '' ? {} : { address: url.hostname, port: url.port === '' ? 27017 : Number(url.port) };
  } catch {
    return {};
  }
}

// An attempt that failed: whether it was because it took too long, and if
// so, whether no server was known all the while, so that nothing was sent.
class AttemptError extends Error {
  constructor(
    readonly timedOut: boolean,
    readonly unreachable: boolean,
    options: ErrorOptions,
  ) {
    super('The attempt failed', options);
  }
}

const REQUEST_KEYS: ReadonlySet<string> = new Set(['query', 'collection', 'operation', ...PARTS, 'params']);
const OPERATION_KEYS: readonly string[] = ['collection', 'operation', ...PARTS];

// Options of a uri that the connector sets itself, lower-cased as MongoDB
// reads them, with the setting that says each.
const OWN_OPTIONS: Readonly<Record<string, string>> = {
  appname: 'applicationName',
  maxpoolsize: 'poolSize',
  serverselectiontimeoutms: 'timeout',
  connecttimeoutms: 'timeout',
  waitqueuetimeoutms: 'timeout',
};

// MongoDB's numbers for errors, by what they mean to a step.
const DUPLICATE = new Set([11000, 11001, 12582]);
const VALIDATION = new Set([121]);
const PERMISSION = new Set([13]);
const CONNECTION = new Set([6, 7, 18, 89, 91, 189, 9001, 10107, 11600, 11602, 13435, 13436]);
const TIMEOUT = new Set([50, 262]);
const INVALID_QUERY = new Set([
  2, 9, 20, 40, 52, 56, 57, 72, 166, 168, 15998, 16410, 31249, 31250, 31253, 31254, 40323, 40324,
]);
const INVALID_VALUE = new Set([14, 241]);
// A server that isn't the primary refuses a write before it makes it.
const NOT_PRIMARY = new Set([10107, 13435, 13436]);
// Errors a read can be tried again after, as the driver's own retries do.
const TRANSIENT = new Set([6, 7, 89, 91, 134, 189, 9001, 10107, 11600, 11602, 13435, 13436]);
// The driver's errors of a connection, by name.
const CONNECTION_ERRORS = new Set([
  'MongoServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoPoolClearedError',
  'MongoTopologyClosedError',
  'MongoNotConnectedError',
  'MongoClientClosedError',
  'MongoServerClosedError',
]);

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  const message = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined;
  return typeof message === 'string' ? message : String(error);
}

function nameOf(error: unknown): string | undefined {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return typeof name === 'string' ? name : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The values of a call's parameters, as the step gave them, each as
// `db.query.parameter.<name>`, as OpenTelemetry's conventions name them,
// which the engine writes as JSON, masks and cuts (OBS-014, OBS-016).
function parameterAttributes(params: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).map(([name, value]) => [`db.query.parameter.${name}`, value]));
}

// What an attempt failed with, which its span captures when it ends, if it
// qualifies (OBS-014): kept only while the connector captures `calls`.
type Captured = { error?: unknown };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// An error MongoDB raised, told by its shape, since the driver's class may
// come from another realm: the driver's own errors have a code that is text,
// or none.
type ServerError = {
  code: number;
  codeName?: string;
  message: string;
  keyPattern?: unknown;
  result?: unknown;
  writeErrors?: unknown;
};

function serverError(error: unknown): ServerError | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  return typeof (error as { code?: unknown }).code === 'number' ? (error as ServerError) : undefined;
}

/**
 * MongoDB's message without the values it can quote: every quoted text and
 * every document is written `…`, except the name of an operator, such as
 * `'$foo'`, which comes from the script.
 */
export function redacted(message: string): string {
  // Documents from the innermost out, each first written as a mark without
  // braces, so that the one around it can be found next.
  const mark = '\u0000';
  let text = message.replaceAll(mark, '');
  for (let previous = ''; previous !== text;) {
    previous = text;
    text = text.replace(/\{[^{}]*\}/g, mark);
  }
  return text
    .replaceAll(mark, '{…}')
    .replace(/"(?:[^"\\]|\\.)*"/g, '"…"')
    .replace(/'(?:[^'\\]|\\.)*'/g, (quoted) => (/^'\$[A-Za-z]\w*'$/.test(quoted) ? quoted : "'…'"));
}

// The fields of a server's error that hold no data.
function fieldsOf(error: ServerError): MongodbErrorFields {
  const duplicate = DUPLICATE.has(error.code);
  // The driver gives the index's pattern for a write of one document, but
  // not for a write of several, whose message names the fields.
  const keys = isRecord(error.keyPattern)
    ? Object.keys(error.keyPattern)
    : duplicate
      ? namesOfDuplicate(error.message)
      : undefined;
  const index = duplicate ? /index: (\S+)/.exec(error.message)?.[1] : undefined;
  return {
    serverCode: error.code,
    ...(error.codeName !== undefined && error.codeName !== '' ? { codeName: error.codeName } : {}),
    ...(index !== undefined ? { index } : {}),
    ...(keys !== undefined ? { keys } : {}),
  };
}

// The names of the fields of a duplicate key, from MongoDB's message, as
// `dup key: { email: "ann@example.com" }`: each name before a colon at the
// top level of the document, outside quotes, never a value.
function namesOfDuplicate(message: string): string[] | undefined {
  const start = message.indexOf('dup key: {');
  if (start === -1) {
    return undefined;
  }
  const names: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let name = '';
  for (let at = start + 'dup key: '.length; at < message.length; at += 1) {
    const char = message.charAt(at);
    if (quote !== undefined) {
      if (char === '\\') {
        at += 1;
      } else if (char === quote) {
        quote = undefined;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '{' || char === '[' || char === '(') {
      depth += 1;
      name = '';
    } else if (char === '}' || char === ']' || char === ')') {
      depth -= 1;
      if (depth === 0) {
        break;
      }
    } else if (depth === 1 && char === ':') {
      if (name.trim() !== '') {
        names.push(name.trim());
      }
      name = '';
    } else if (depth === 1 && char === ',') {
      name = '';
    } else if (depth === 1) {
      name += char;
    }
  }
  return names.length > 0 ? names : undefined;
}

// A server's error as the connector's code.
function codeOf(code: number): MongodbErrorCode {
  if (DUPLICATE.has(code) || VALIDATION.has(code)) {
    return 'MONGODB_CONSTRAINT';
  }
  if (PERMISSION.has(code)) {
    return 'MONGODB_PERMISSION';
  }
  if (CONNECTION.has(code)) {
    return 'MONGODB_CONNECTION';
  }
  if (TIMEOUT.has(code)) {
    return 'MONGODB_TIMEOUT';
  }
  if (INVALID_QUERY.has(code)) {
    return 'MONGODB_INVALID_QUERY';
  }
  if (INVALID_VALUE.has(code)) {
    return 'MONGODB_INVALID_VALUE';
  }
  return 'MONGODB_ERROR';
}

// A server's error in the connector's words where its message would quote a
// value, and in MongoDB's, without the values, otherwise.
function serverMessage(error: ServerError): string {
  const { code, message } = error;
  if (DUPLICATE.has(code)) {
    const { index, keys } = fieldsOf(error);
    const what = keys !== undefined && keys.length > 0 ? `the same ${keys.join(', ')}` : 'the same key';
    return `a document with ${what} exists, which the unique index${index !== undefined ? ` '${index}'` : ''} refuses`;
  }
  if (VALIDATION.has(code)) {
    return "a document doesn't match the collection's validation rules";
  }
  if (code === 50) {
    return 'it took longer than its timeout, and MongoDB stopped it';
  }
  return redacted(message);
}

// The documents a write made before it failed, for one of several.
function inserted(error: ServerError): number {
  const result = error.result;
  const count = isRecord(result) ? result.insertedCount : undefined;
  return typeof count === 'number' ? count : 0;
}

/**
 * Reads and writes documents in a MongoDB database: the script type
 * `MongodbConnector`. A ConnectorStep names one of its queries, `query =
 * @order-by-id`, or gives an operation of its own, and the values of the
 * parameters by name, `params = { id = ... }`. The documents of an operation,
 * its filter, update or pipeline, are fixed when the script is written; a
 * value a run gives is a parameter, written ":name", and MongoDB can only
 * read it as a value, never as an operator or a field. Each operation is
 * reported as an event, without the value of a parameter or a document.
 */
export class MongodbConnector implements IConnector<MongodbConnectorRequest, MongodbConnectorResponse> {
  private readonly client: MongoClient;
  private readonly db: Db;
  private readonly database: string;
  private readonly queries: readonly MongodbQuery[];
  private readonly durations: IHistogram;
  private readonly readOnly: boolean;
  private readonly timeout: number;
  private readonly maxDocuments: number;
  private readonly retryCount: number;
  private readonly retryDelay: number;
  private readonly verify: boolean;
  // The collections known to exist, and the operations that steps gave,
  // read once.
  private readonly collections = new Set<string>();
  private readonly own = new Map<string, Operation>();
  private closed = false;
  // When the driver last stopped knowing any server of the deployment, or
  // undefined while it knows one. Before it has known one, it is -Infinity.
  private unknownSince: number | undefined = Number.NEGATIVE_INFINITY;
  // The name and attributes of the connector's spans, and of each query's,
  // built the first time telemetry is on, and kept, since they are the same
  // for every call.
  private named: BlockSpan | undefined;
  private readonly queryNames = new Map<MongodbQuery, BlockSpan>();
  private readonly source: SourceLocation | undefined;

  /**
   * @param telemetry The connector's `$telemetry`: a client span for each
   *   attempt of an operation, inside a span of the call for one of its
   *   queries, and the durations of operations (OBS-003, OBS-004, OBS-011).
   *   Undefined to record nothing.
   * @throws MongodbConnectorConfigError if the settings don't say where the
   *   deployment is, say a thing twice, or a setting is not valid; or if the
   *   connector is readOnly and one of its queries writes.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: MongodbConnectorConfig,
    queries: readonly MongodbQuery[] | undefined,
    private readonly events: IEventEmitter<MongodbConnectorEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    { source }: MongodbConnectorOptions = {},
  ) {
    this.source = source;
    this.durations = telemetry.histogram('db.client.operation.duration', {
      description: 'Duration of database client operations',
      duration: true,
    });
    this.queries = queries ?? [];
    this.readOnly = this.flag('readOnly', false);
    this.verify = this.flag('verify', true);
    this.timeout = this.setting('timeout', DEFAULT_TIMEOUT, 1);
    this.maxDocuments = this.setting('maxDocuments', DEFAULT_MAX_DOCUMENTS, 1);
    this.retryCount = this.setting('retryCount', 0, 0);
    this.retryDelay = this.setting('retryDelay', 0, 0);
    const { database } = config;
    if (typeof database !== 'string' || database === '') {
      throw new MongodbConnectorConfigError(
        `MongodbConnector '${id}' needs the name of its database`,
        id,
        'database',
        database,
      );
    }
    this.database = database;
    const writer = this.readOnly ? this.queries.find((query) => query.operation.writes) : undefined;
    if (writer !== undefined) {
      throw new MongodbConnectorConfigError(
        `MongodbConnector '${id}' is readOnly, but its query '${writer.getId()}' runs ${writer.operation.operation}, which writes`,
        id,
        'readOnly',
        true,
      );
    }
    const uri = this.uri();
    const options = this.clientOptions();
    try {
      this.client = createClient(uri, options);
    } catch (error) {
      throw new MongodbConnectorConfigError(
        `MongodbConnector '${id}' uri can't be read: ${redacted(messageOf(error))}`,
        id,
        'uri',
        '(uri)',
        { cause: error },
      );
    }
    this.db = this.client.db(database);
    // The driver waits for a server for as long as serverSelectionTimeoutMS,
    // the attempt's own timeout, so an attempt against a deployment it can't
    // reach times out first. Whether it knew a server all the while tells
    // whether anything can have been sent.
    this.client.on('topologyDescriptionChanged', ({ newDescription }: TopologyDescriptionChangedEvent) => {
      if (newDescription.hasKnownServers) {
        this.unknownSince = undefined;
      } else {
        this.unknownSince ??= performance.now();
      }
    });
  }

  getType(): string {
    return TYPE;
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getConfig(): MongodbConnectorConfig {
    return this.config;
  }

  /**
   * Checks, when the service starts, that the collection of every query
   * exists, unless `verify` is false. A collection that doesn't, or a
   * deployment that can't be reached, stops the service from starting.
   *
   * @throws MongodbConnectorError naming the query.
   */
  async checkQueries(): Promise<void> {
    if (!this.verify || this.queries.length === 0) {
      return;
    }
    const start = performance.now();
    let failed: MongodbQuery | undefined;
    try {
      const wanted = [...new Set(this.queries.map((query) => query.operation.collection))];
      const found = await this.deadline((signal) => this.existing(wanted, signal));
      failed = this.queries.find((query) => !found.has(query.operation.collection));
      if (failed !== undefined) {
        throw new Problem('MONGODB_INVALID_QUERY', this.missing(failed.operation.collection));
      }
      for (const name of found) {
        this.collections.add(name);
      }
    } catch (error) {
      // Nothing else would close the client of a connector that wasn't built.
      await this.close().catch(() => undefined);
      const failure = this.failure(error, false);
      const about = failed !== undefined ? `the query '${failed.getId()}'` : 'its queries';
      const message =
        failure.code === 'MONGODB_CONNECTION' || failure.code === 'MONGODB_TIMEOUT'
          ? `MongodbConnector '${this.id}' can't check ${about}, since the database can't be reached: ${failure.message}. With verify = false, the service starts without checking them`
          : failure.code === 'MONGODB_INVALID_QUERY'
            ? `MongodbConnector '${this.id}': ${about} ${failed !== undefined ? 'is' : 'are'} not valid: ${failure.message}`
            : failure.code === 'MONGODB_ERROR'
              ? `MongodbConnector '${this.id}': the check of ${about} failed unexpectedly: ${failure.message}`
              : `MongodbConnector '${this.id}' can't check ${about}: ${failure.message}`;
      throw new MongodbConnectorError(message, failure.code, this.id, failed?.getId(), failure.fields, {
        cause: error,
      });
    }
    this.events.emit('queries.checked', { count: this.queries.length, duration: since(start) });
  }

  /**
   * Runs one query, or an operation of a step's own, for a ConnectorStep.
   *
   * @throws MongodbConnectorError if the request is not valid, or the
   *   operation fails.
   */
  async do(request: MongodbConnectorRequest): Promise<MongodbConnectorResponse> {
    const raw = isRecord(request) ? request : undefined;
    // While telemetry is off, nothing is built for it (OBS-006).
    const query = this.telemetry.enabled ? this.declared(raw) : undefined;
    if (query === undefined) {
      return this.call(raw, undefined);
    }
    // A call of one of its queries has a span of its own, which covers its
    // retries and holds the query's span for each attempt (OBS-011).
    const { name, attributes } = this.connectorSpan();
    return this.telemetry.span(name, { attributes }, () => this.call(raw, this.querySpan(query)));
  }

  // A call, with the span of each attempt named for the query it runs, if
  // given, and else for the connector.
  private async call(
    raw: Record<string, unknown> | undefined,
    named: BlockSpan | undefined,
  ): Promise<MongodbConnectorResponse> {
    const start = performance.now();
    const label = this.label(raw);
    let writes = false;
    try {
      const { operation, params } = this.parse(raw);
      writes = operation.writes;
      let filled: Filled;
      try {
        filled = fillOperation(operation, params);
      } catch (error) {
        throw error instanceof ValueError ? new Problem('MONGODB_INVALID_VALUE', error.message) : error;
      }
      const response = await this.attempts(operation, filled, params, label, named);
      this.events.emit('call.completed', { ...label, count: response.count, duration: since(start) });
      return response;
    } catch (error) {
      throw this.failed(label, start, error, writes);
    }
  }

  /** Ends the connector's connections (CONN-005). */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.client.close();
  }

  // The uri, checked: its scheme, and that it says nothing the connector's
  // own settings say. It is never named in an error, since it can hold a
  // password.
  private uri(): string {
    const { uri, user, password, tlsCa } = this.config;
    if (typeof uri !== 'string' || !/^mongodb(\+srv)?:\/\/[^/?]/.test(uri)) {
      throw new MongodbConnectorConfigError(
        `MongodbConnector '${this.id}' uri must be mongodb://host:27017 or mongodb+srv://host`,
        this.id,
        'uri',
        '(uri)',
      );
    }
    const rest = uri.slice(uri.indexOf('://') + 3);
    const authority = rest.split(/[/?]/, 1)[0] ?? '';
    if ((user !== undefined || password !== undefined) && authority.includes('@')) {
      throw new MongodbConnectorConfigError(
        `MongodbConnector '${this.id}' takes a user and password in its uri or as settings, not both`,
        this.id,
        'user',
        user,
      );
    }
    if (password !== undefined && user === undefined) {
      throw new MongodbConnectorConfigError(
        `MongodbConnector '${this.id}' has a password, but no user`,
        this.id,
        'user',
        undefined,
      );
    }
    const query = rest.includes('?') ? rest.slice(rest.indexOf('?') + 1) : '';
    for (const key of new URLSearchParams(query).keys()) {
      const lower = key.toLowerCase();
      const setting = OWN_OPTIONS[lower] ?? (lower === 'tlscafile' && tlsCa !== undefined ? 'tlsCa' : undefined);
      if (setting !== undefined) {
        throw new MongodbConnectorConfigError(
          `MongodbConnector '${this.id}' uri sets ${key}, which the connector's own setting ${setting} says: give it there`,
          this.id,
          'uri',
          '(uri)',
        );
      }
    }
    return uri;
  }

  // The options of the client: its pool, its timeouts, and how it reads
  // values. A 64-bit integer is read as a bigint, and bytes and regular
  // expressions as the driver's own types, so that each is converted here.
  private clientOptions(): MongoClientOptions {
    const { user, password, tlsCa, applicationName } = this.config;
    for (const [field, value] of Object.entries({ user, password, tlsCa, applicationName })) {
      if (value !== undefined && (typeof value !== 'string' || value === '')) {
        throw new MongodbConnectorConfigError(`MongodbConnector ${field} must be text`, this.id, field, '(text)');
      }
    }
    return {
      appName: applicationName ?? DEFAULT_APPLICATION_NAME,
      maxPoolSize: this.setting('poolSize', DEFAULT_POOL_SIZE, 1),
      serverSelectionTimeoutMS: this.timeout,
      connectTimeoutMS: this.timeout,
      waitQueueTimeoutMS: this.timeout,
      ...(user !== undefined ? { auth: { username: user, ...(password !== undefined ? { password } : {}) } } : {}),
      ...(tlsCa !== undefined ? { tls: true, ca: tlsCa } : {}),
      useBigInt64: true,
      promoteBuffers: false,
      bsonRegExp: true,
      ignoreUndefined: false,
    };
  }

  // Checks a request, and reads its operation, once for each a step gives.
  private parse(request: Record<string, unknown> | undefined): {
    operation: Operation;
    params: Readonly<Record<string, unknown>>;
  } {
    if (request === undefined) {
      throw new Problem(
        'MONGODB_INVALID_REQUEST',
        'it must give a query, or an operation and its collection, and the params of their documents',
      );
    }
    const unknown = Object.keys(request).filter((key) => !REQUEST_KEYS.has(key));
    if (unknown.length > 0) {
      throw new Problem(
        'MONGODB_INVALID_REQUEST',
        `it takes no ${unknown.map((key) => `'${key}'`).join(', ')}; it takes query, or an operation and its documents, and params`,
      );
    }
    const { query, params = {} } = request;
    const given = OPERATION_KEYS.filter((key) => request[key] !== undefined);
    let operation: Operation;
    if (query !== undefined) {
      if (given.length > 0) {
        throw new Problem(
          'MONGODB_INVALID_REQUEST',
          `it gives a query and ${given.join(', ')}: give one of the connector's queries, or an operation of its own`,
        );
      }
      if (!(query instanceof MongodbQuery) || !this.queries.includes(query)) {
        throw new Problem('MONGODB_INVALID_REQUEST', `its query is not one of the queries of '${this.id}'`);
      }
      operation = query.operation;
    } else if (given.length === 0) {
      throw new Problem('MONGODB_INVALID_REQUEST', 'it must give a query, or an operation and its collection');
    } else {
      operation = this.readOwn(request);
    }
    if (this.readOnly && operation.writes) {
      throw new Problem(
        'MONGODB_READ_ONLY',
        `${operation.operation} writes, and the connector '${this.id}' is readOnly`,
      );
    }
    if (!isRecord(params)) {
      throw new Problem('MONGODB_INVALID_REQUEST', 'its params must be an object of values by name');
    }
    const { names } = operation;
    const missing = names.filter((name) => !Object.hasOwn(params, name));
    if (missing.length > 0) {
      throw new Problem(
        'MONGODB_INVALID_REQUEST',
        `its documents use ${missing.map((name) => `:${name}`).join(', ')}, which params doesn't give`,
      );
    }
    const extra = Object.keys(params).filter((name) => !names.includes(name));
    if (extra.length > 0) {
      throw new Problem(
        'MONGODB_INVALID_REQUEST',
        `params gives ${extra.join(', ')}, which its documents don't use${names.length > 0 ? `; they use ${names.map((name) => `:${name}`).join(', ')}` : ''}`,
      );
    }
    const undefinedValues = names.filter((name) => params[name] === undefined);
    if (undefinedValues.length > 0) {
      throw new Problem(
        'MONGODB_INVALID_REQUEST',
        `params gives no value for ${undefinedValues.join(', ')}: give null for none`,
      );
    }
    return { operation, params };
  }

  // An operation of a step's own, read the first time the step gives it.
  private readOwn(request: Record<string, unknown>): Operation {
    const spec = Object.fromEntries(OPERATION_KEYS.map((key) => [key, request[key]]));
    const key = JSON.stringify(spec);
    let operation = this.own.get(key);
    if (operation === undefined) {
      try {
        operation = readOperation(spec);
      } catch (error) {
        if (error instanceof DocumentError) {
          throw new Problem('MONGODB_INVALID_QUERY', error.message);
        }
        throw error;
      }
      this.own.set(key, operation);
    }
    return operation;
  }

  // Runs an operation, and tries it again as `retryCount` says when it failed
  // in a way that can't have changed anything.
  private async attempts(
    operation: Operation,
    filled: Filled,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
  ): Promise<MongodbConnectorResponse> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.traced(operation, params, label, named, () =>
          this.deadline((signal) => this.run(operation, filled, signal)),
        );
      } catch (error) {
        if (attempt > this.retryCount || !this.repeatable(error, operation.writes)) {
          throw error;
        }
        const server = serverError(error instanceof AttemptError ? error.cause : error);
        this.events.emit('call.retried', {
          ...label,
          attempt,
          ...(server !== undefined ? { serverCode: server.code } : {}),
          ...(server?.codeName !== undefined ? { codeName: server.codeName } : {}),
          error: this.failure(error, false).message,
        });
        if (this.retryDelay > 0) {
          await sleep(this.retryDelay);
        }
      }
    }
  }

  // One attempt in a client span of its own from its start, named for the
  // query it runs, `Query(@by-id)`, or else for the connector as the script
  // reaches it, `MongodbConnector(@db)` (OBS-011), so that the wait for a
  // server and a connection is inside it, and one that can't be had fails
  // it. Neither a filter nor a document is on it, nor are the values of its
  // parameters, unless the operator captures `calls`. A failure fails the span
  // with the connector's code for it, and MongoDB's own, if MongoDB gave one.
  private async traced(
    operation: Operation,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
    fn: () => Promise<MongodbConnectorResponse>,
  ): Promise<MongodbConnectorResponse> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return fn();
    }
    const server = serverOf(this.config.uri);
    const attributes: TelemetryAttributes = {
      'db.system.name': 'mongodb',
      'db.namespace': this.database,
      'db.collection.name': operation.collection,
      'db.operation.name': operation.operation,
      'server.address': server.address,
      'server.port': server.port,
      'tessere.query.id': label.query,
    };
    const block = named ?? this.connectorSpan();
    const span = this.telemetry.startSpan(block.name, {
      kind: 'client',
      attributes: { ...block.attributes, ...attributes },
    });
    const captured = this.capturing(span, params);
    const start = performance.now();
    let failure: TelemetryAttributes = {};
    try {
      return await span.run(fn);
    } catch (error) {
      if (captured !== undefined) {
        captured.error = error;
      }
      const known = this.failure(error, operation.writes);
      const code = known.fields.serverCode;
      failure = { 'error.type': known.code, 'db.response.status_code': code === undefined ? undefined : String(code) };
      span.setAttributes(failure);
      span.fail(known);
      throw error;
    } finally {
      span.end();
      this.durations.record(since(start), { ...attributes, ...failure, 'tessere.component.id': this.id });
    }
  }

  // Gives an attempt's span what it sent, and what it failed with, which it
  // captures when it ends, if it qualifies (OBS-014): the values of its
  // parameters, as the step gave them, by name, not its filter or its
  // documents, nor the documents it got; and the causes of the error of
  // MongoDB or its driver that it failed with, not of one of the connector's
  // own, nor of a timeout, whose message is the span's status. Nothing is
  // kept, nor any function made, unless the operator captures `calls` and
  // the span is recording.
  private capturing(span: ISpan, params: Readonly<Record<string, unknown>>): Captured | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const captured: Captured = {};
    capture(span, 'calls', () => {
      const { error } = captured;
      const cause = error instanceof AttemptError ? error.cause : error;
      const own =
        (error instanceof AttemptError && error.timedOut) ||
        cause instanceof Problem ||
        cause instanceof UnsafeNumberError;
      return {
        'tessere.error.causes': own ? undefined : errorCauses(error),
        ...parameterAttributes(params),
      };
    });
    return captured;
  }

  // The name and attributes of the connector's spans, as the script reaches
  // it, through a reference: `MongodbConnector(@db)`.
  private connectorSpan(): BlockSpan {
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.source });
    return this.named;
  }

  // The name and attributes of a query's span, as the script reaches it,
  // `Query(@by-id)`, built once for each query.
  private querySpan(query: MongodbQuery): BlockSpan {
    let named = this.queryNames.get(query);
    if (named === undefined) {
      named = blockSpan(QUERY_TYPE, query.getId(), { reference: true, source: query.getSource() });
      this.queryNames.set(query, named);
    }
    return named;
  }

  // The query of the connector's that a request runs, if it runs one.
  private declared(request: Record<string, unknown> | undefined): MongodbQuery | undefined {
    const query = request?.query;
    return query instanceof MongodbQuery && this.queries.includes(query) ? query : undefined;
  }

  // Whether an attempt failed in a way that can't have changed anything: no
  // server could be reached, so nothing was sent; a server that isn't the
  // primary refused it; or, for a read, the connection failed, or the server
  // was in a state the driver's own retries wait out.
  private repeatable(error: unknown, writes: boolean): boolean {
    if (!(error instanceof AttemptError)) {
      return false;
    }
    if (error.timedOut) {
      return error.unreachable;
    }
    const cause = error.cause;
    if (cause instanceof Problem || cause instanceof UnsafeNumberError || cause instanceof ValueError) {
      return false;
    }
    const name = nameOf(cause);
    if (name === 'MongoServerSelectionError') {
      return true;
    }
    const server = serverError(cause);
    if (server !== undefined) {
      return NOT_PRIMARY.has(server.code) || (!writes && TRANSIENT.has(server.code));
    }
    return (
      !writes &&
      (name === 'MongoNetworkError' || name === 'MongoNetworkTimeoutError' || name === 'MongoPoolClearedError')
    );
  }

  // Runs `work` within `timeout` milliseconds. A read is stopped through the
  // signal; a write the driver can't stop, so the attempt ends when its time
  // is up, whatever the write does, and MongoDB stops it at maxTimeMS.
  private async deadline<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const start = performance.now();
    const controller = new AbortController();
    let timedOut = false;
    let unreachable = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        unreachable = this.unknownSince !== undefined && this.unknownSince <= start;
        const reason = new Error('The attempt took too long');
        controller.abort(reason);
        reject(reason);
      }, this.timeout);
    });
    const running = work(controller.signal);
    // What the work does after the attempt timed out goes nowhere.
    running.catch(() => undefined);
    try {
      return await Promise.race([running, timeout]);
    } catch (error) {
      throw new AttemptError(timedOut, unreachable, { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  // The collections of `names` that exist, as the user may see them.
  private async existing(names: readonly string[], signal: AbortSignal): Promise<Set<string>> {
    const found = await this.db
      .listCollections({ name: { $in: names } }, { nameOnly: true, authorizedCollections: true, signal })
      .toArray();
    return new Set(found.map(({ name }) => name));
  }

  private missing(collection: string): string {
    return `the collection '${collection}' doesn't exist in the database '${this.database}'`;
  }

  // One attempt of an operation.
  private async run(operation: Operation, filled: Filled, signal: AbortSignal): Promise<MongodbConnectorResponse> {
    const name = operation.collection;
    if (this.verify && !this.collections.has(name)) {
      if (!(await this.existing([name], signal)).has(name)) {
        throw new Problem('MONGODB_INVALID_QUERY', this.missing(name));
      }
      this.collections.add(name);
    }
    const collection: Collection = this.db.collection(name);
    const maxTimeMS = this.timeout;
    const filter = filled.filter ?? {};
    const upsert = operation.upsert;
    // The fields a find gives, and their order. A sort is a document of
    // fields and directions, which MongoDB checks.
    const view = {
      ...(filled.projection !== undefined ? { projection: filled.projection } : {}),
      ...(filled.sort !== undefined ? { sort: filled.sort as Sort } : {}),
    };
    switch (operation.operation) {
      case 'find': {
        const limit = Math.min(
          filled.limit !== undefined && filled.limit > 0 ? filled.limit : Number.POSITIVE_INFINITY,
          this.maxDocuments + 1,
        );
        return this.found(
          collection.find(filter, {
            ...view,
            ...(filled.skip !== undefined ? { skip: filled.skip } : {}),
            limit,
            maxTimeMS,
            signal,
          }),
        );
      }
      case 'aggregate':
        // A stage at the end that keeps one document past maxDocuments, so
        // that a result with more is known without reading the rest.
        return this.found(
          collection.aggregate([...(filled.pipeline ?? []), { $limit: this.maxDocuments + 1 }], { maxTimeMS, signal }),
        );
      case 'count':
        return this.response([], await collection.countDocuments(filter, { maxTimeMS, signal }), []);
      case 'insertOne': {
        const result = await collection.insertOne(filled.document ?? {}, { maxTimeMS });
        return this.response([], 1, [result.insertedId]);
      }
      case 'insertMany': {
        const documents = filled.documents ?? [];
        if (documents.length === 0) {
          return this.response([], 0, []);
        }
        const result = await collection.insertMany(documents, { ordered: true, maxTimeMS });
        const ids = documents.map((_document, index) => result.insertedIds[index] as unknown);
        return this.response([], result.insertedCount, ids);
      }
      case 'updateOne':
      case 'updateMany':
      case 'replaceOne': {
        const options = { upsert, maxTimeMS };
        const result =
          operation.operation === 'updateOne'
            ? await collection.updateOne(filter, filled.update ?? {}, options)
            : operation.operation === 'updateMany'
              ? await collection.updateMany(filter, filled.update ?? {}, options)
              : await collection.replaceOne(filter, filled.replacement ?? {}, options);
        return this.response(
          [],
          result.matchedCount + result.upsertedCount,
          result.upsertedId !== null ? [result.upsertedId] : [],
        );
      }
      case 'deleteOne':
      case 'deleteMany': {
        const result =
          operation.operation === 'deleteOne'
            ? await collection.deleteOne(filter, { maxTimeMS })
            : await collection.deleteMany(filter, { maxTimeMS });
        return this.response([], result.deletedCount, []);
      }
      case 'findOneAndUpdate':
      case 'findOneAndReplace':
      case 'findOneAndDelete': {
        const options = {
          ...view,
          includeResultMetadata: true as const,
          maxTimeMS,
        };
        const result =
          operation.operation === 'findOneAndUpdate'
            ? await collection.findOneAndUpdate(filter, filled.update ?? {}, {
                ...options,
                upsert,
                returnDocument: 'after',
              })
            : operation.operation === 'findOneAndReplace'
              ? await collection.findOneAndReplace(filter, filled.replacement ?? {}, {
                  ...options,
                  upsert,
                  returnDocument: 'after',
                })
              : await collection.findOneAndDelete(filter, options);
        const meta = isRecord(result.lastErrorObject) ? result.lastErrorObject : {};
        const documents = result.value !== null ? [result.value] : [];
        return this.response(
          documents,
          typeof meta.n === 'number' ? meta.n : documents.length,
          meta.upserted !== undefined ? [meta.upserted] : [],
        );
      }
    }
  }

  // Reads the documents of a cursor, at most maxDocuments of them.
  private async found(cursor: AbstractCursor<Document>): Promise<MongodbConnectorResponse> {
    const documents: Document[] = [];
    try {
      for await (const document of cursor) {
        documents.push(document);
        if (documents.length > this.maxDocuments) {
          throw new Problem(
            'MONGODB_TOO_MANY_DOCUMENTS',
            `it found more than maxDocuments, ${String(this.maxDocuments)} documents`,
          );
        }
      }
    } finally {
      await cursor.close().catch(() => undefined);
    }
    return this.response(documents, documents.length, []);
  }

  // What a step stores, each value converted to JSON data.
  private response(documents: readonly Document[], count: number, ids: readonly unknown[]): MongodbConnectorResponse {
    const converted = documents.map((document) => fromBson(document, '') as MongodbDocument);
    const insertedIds = ids.map((id) => fromBson(id, '_id'));
    return {
      documents: converted,
      document: converted[0] ?? null,
      count,
      insertedIds,
      insertedId: insertedIds[0] ?? null,
    };
  }

  private label(request: Record<string, unknown> | undefined): Label {
    if (request?.query instanceof MongodbQuery) {
      const { collection, operation } = request.query.operation;
      return { query: request.query.getId(), collection, operation };
    }
    const { collection, operation } = request ?? {};
    return typeof collection === 'string' && typeof operation === 'string' ? { collection, operation } : {};
  }

  // The connector's code and message for an error, and the fields of
  // MongoDB's own, if it raised it.
  private failure(
    error: unknown,
    writes: boolean,
  ): { code: MongodbErrorCode; message: string; fields: MongodbErrorFields } {
    const attempt = error instanceof AttemptError ? error : undefined;
    const cause = attempt === undefined ? error : attempt.cause;
    if (attempt?.unreachable === true) {
      return {
        code: 'MONGODB_CONNECTION',
        message: `no server could be reached within ${String(this.timeout)} milliseconds`,
        fields: {},
      };
    }
    if (attempt?.timedOut === true) {
      return {
        code: 'MONGODB_TIMEOUT',
        message: `it took longer than ${String(this.timeout)} milliseconds${writes ? ', so whether MongoDB made its change is not known' : ''}`,
        fields: {},
      };
    }
    if (cause instanceof Problem) {
      return { code: cause.code, message: cause.message, fields: cause.fields };
    }
    if (cause instanceof UnsafeNumberError) {
      // What a write gives is read after MongoDB made its change.
      return {
        code: 'MONGODB_UNSAFE_NUMBER',
        message: `${cause.message}${writes ? '; MongoDB made the change all the same' : ''}`,
        fields: { field: cause.field },
      };
    }
    const server = serverError(cause);
    if (server !== undefined) {
      const count = inserted(server);
      return {
        code: codeOf(server.code),
        message: `${serverMessage(server)}${count > 0 ? `, after ${String(count)} documents were inserted` : ''}`,
        fields: fieldsOf(server),
      };
    }
    const name = nameOf(cause) ?? '';
    const message = redacted(messageOf(cause));
    if (CONNECTION_ERRORS.has(name)) {
      return { code: 'MONGODB_CONNECTION', message, fields: {} };
    }
    if (name === 'MongoInvalidArgumentError') {
      return { code: 'MONGODB_INVALID_QUERY', message, fields: {} };
    }
    if (name.startsWith('BSON')) {
      return { code: 'MONGODB_INVALID_VALUE', message, fields: {} };
    }
    return { code: 'MONGODB_ERROR', message, fields: {} };
  }

  // Reports an operation that failed, and gives the error to throw for it.
  private failed(label: Label, start: number, error: unknown, writes: boolean): MongodbConnectorError {
    const { code, message, fields } = this.failure(error, writes);
    const about =
      label.query !== undefined
        ? `The query '${label.query}'`
        : label.operation !== undefined
          ? `The step's ${label.operation} on '${label.collection}'`
          : 'The operation';
    const text =
      code === 'MONGODB_INVALID_REQUEST'
        ? `The request to '${this.id}' is not valid: ${message}`
        : `${about} failed: ${message}`;
    this.events.emit('call.failed', {
      ...label,
      code,
      ...(fields.serverCode !== undefined ? { serverCode: fields.serverCode } : {}),
      ...(fields.codeName !== undefined ? { codeName: fields.codeName } : {}),
      error: text,
      duration: since(start),
    });
    const cause = error instanceof AttemptError ? error.cause : error;
    return new MongodbConnectorError(text, code, this.id, label.query, fields, { cause });
  }

  private flag(field: 'readOnly' | 'verify', fallback: boolean): boolean {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'boolean') {
      throw new MongodbConnectorConfigError(`MongodbConnector ${field} must be true or false`, this.id, field, value);
    }
    return value;
  }

  private setting(
    field: 'poolSize' | 'timeout' | 'maxDocuments' | 'retryCount' | 'retryDelay',
    fallback: number,
    minimum: number,
  ): number {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
      throw new MongodbConnectorConfigError(
        `MongodbConnector ${field} must be a whole number of ${String(minimum)} or more`,
        this.id,
        field,
        value,
      );
    }
    return value;
  }
}
