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
import neo4j from 'neo4j-driver-lite';
import type {
  AuthToken,
  BookmarkManager,
  Driver,
  QueryStatistics,
  ResultSummary,
  Session,
  SessionConfig,
} from 'neo4j-driver-lite';
import { CypherError, lineAndColumn, parseCypher } from './Cypher';
import type { Cypher } from './Cypher';
import { Neo4jConnectorConfigError, Neo4jConnectorError, Problem } from './Errors';
import type { Neo4jErrorCode, Neo4jErrorFields } from './Errors';
import { Neo4jQuery } from './Neo4jQuery';
import type { Neo4jConnectorResponse, Neo4jCounters, Neo4jRow } from './Responses';
import { fromNeo4j, InvalidValueError, toNeo4j, UnsafeNumberError } from './Values';

export const TYPE = 'Neo4jConnector';

// The type of a connector's query, as the script writes it inside its connector.
const QUERY_TYPE = 'Query';

// The manifest's defaults.
const DEFAULT_POOL_SIZE = 10;
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_MAX_ROWS = 1000;
const DEFAULT_APPLICATION_NAME = 'tessere';

// How much of a step's Cypher its events give.
const SHOWN_CYPHER = 200;

// What the connector puts before a query to have Neo4j plan it.
const EXPLAIN = 'EXPLAIN ';

// The warning Neo4j gives of a query planned without the values of its
// parameters, which every check is.
// The driver types its options as classes; these are the same options as a
// plain object.
type SessionOptions = { [K in keyof SessionConfig]?: SessionConfig[K] };
type DriverOptions = NonNullable<Parameters<typeof neo4j.driver>[2]>;
type PlainDriverOptions = { [K in keyof DriverOptions]?: DriverOptions[K] };

const PARAMETER_NOT_PROVIDED = 'Neo.ClientNotification.Statement.ParameterNotProvided';

// The code of a database that Neo4j doesn't have.
const DATABASE_NOT_FOUND = 'Neo.ClientError.Database.DatabaseNotFound';

/** The events a Neo4j connector emits. */
export type Neo4jConnectorEvent =
  'queries.checked' | 'query.warned' | 'call.completed' | 'call.retried' | 'call.failed';

export type Neo4jConnectorConfig = Config & {
  /** Where Neo4j is: `neo4j://host:7687` for a cluster or Aura, `bolt://host:7687` for one server; `+s` or `+ssc` for TLS. */
  uri?: string;
  user?: string;
  password?: string;
  /** The database; the user's home database if not given. */
  database?: string;
  /** Whether the connector refuses every query that writes. False if not given. */
  readOnly?: boolean;
  /** How many connections it keeps at most to each server. 10 if not given. */
  poolSize?: number;
  /** Milliseconds an attempt of an operation may take. 30000 if not given. */
  timeout?: number;
  /** Records a step may get. 1000 if not given. */
  maxRows?: number;
  /** How many times an operation that failed in a way that is safe to repeat is tried again. 0 if not given. */
  retryCount?: number;
  /** Milliseconds to wait before each retry. 0 if not given. */
  retryDelay?: number;
  /** Whether it signs in, and every query is checked, when the service starts. True if not given. */
  verify?: boolean;
  /** The name its connections and transactions give. `tessere` if not given. */
  applicationName?: string;
};

/** What a `Neo4jConnector` may be made without. */
export type Neo4jConnectorOptions = {
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * What a ConnectorStep asks of the connector, in its options: one of its
 * queries, or Cypher of the step's own, and the values of its parameters, by
 * name.
 */
export type Neo4jConnectorRequest = {
  query?: Neo4jQuery;
  cypher?: string;
  params?: Readonly<Record<string, unknown>>;
};

// What Neo4j planned a query as: one that reads, reads and writes, or writes.
type Kind = 'r' | 'rw' | 'w';

// What events and errors name an operation by: its query's id, or the start
// of its Cypher.
type Label = { query: string } | { cypher: string } | Record<string, never>;

// Where an attempt was when it failed, which says whether it may be tried
// again.
type Phase = 'connect' | 'run' | 'commit';

class AttemptError extends Error {
  constructor(
    readonly phase: Phase,
    readonly timedOut: boolean,
    readonly kind: Kind | undefined,
    options: ErrorOptions,
  ) {
    super('The attempt failed', options);
  }
}

const REQUEST_KEYS: ReadonlySet<string> = new Set(['query', 'cypher', 'params']);

const COUNTERS: readonly (keyof Neo4jCounters)[] = [
  'nodesCreated',
  'nodesDeleted',
  'relationshipsCreated',
  'relationshipsDeleted',
  'propertiesSet',
  'labelsAdded',
  'labelsRemoved',
];

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  const message = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined;
  return typeof message === 'string' ? message : String(error);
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

// An error of the driver's or Neo4j's, told by its shape, since its class
// may come from another realm: its code, and its GQL status.
type DriverError = { code: string; message: string; gqlStatus?: string };

function driverError(error: unknown): DriverError | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  return typeof code === 'string' && code !== '' && typeof message === 'string' ? (error as DriverError) : undefined;
}

function fieldsOf(error: DriverError): Neo4jErrorFields {
  return {
    neo4jCode: error.code,
    ...(typeof error.gqlStatus === 'string' && error.gqlStatus !== '' ? { gqlStatus: error.gqlStatus } : {}),
  };
}

// The codes of a connection that couldn't be had, or was lost.
function isConnectionCode(code: string): boolean {
  return (
    code === 'ServiceUnavailable' ||
    code === 'SessionExpired' ||
    code === 'Neo.ClientError.Cluster.NotALeader' ||
    code === 'Neo.TransientError.General.DatabaseUnavailable' ||
    (code.startsWith('Neo.ClientError.Security.') && code !== 'Neo.ClientError.Security.Forbidden')
  );
}

// What is quoted in Neo4j's message, which can be a value, as in a
// constraint's `property email = 'ann@example.com'`, left out of it. Only its
// first line: the lines after it repeat the query.
function redacted(message: string): string {
  return (message.split('\n')[0] ?? '').replace(/"(?:[^"\\]|\\.)*"/g, '"…"').replace(/'(?:[^'\\]|\\.)*'/g, "'…'");
}

// An error of Neo4j's or the driver's as the connector's code and message.
function classify(error: DriverError): { code: Neo4jErrorCode; message: string } {
  const { code } = error;
  const message = redacted(error.message);
  if (code === 'Neo.ClientError.Statement.SyntaxError' || code === 'Neo.ClientError.Statement.SemanticError') {
    return { code: 'NEO4J_INVALID_QUERY', message: error.message.split('\n')[0] ?? '' };
  }
  if (code.startsWith('Neo.ClientError.Schema.Constraint')) {
    return { code: 'NEO4J_CONSTRAINT', message };
  }
  if (
    code === 'Neo.ClientError.Statement.TypeError' ||
    code === 'Neo.ClientError.Statement.ArgumentError' ||
    code === 'Neo.ClientError.Statement.ArithmeticError' ||
    code === 'Neo.ClientError.Statement.EntityNotFound' ||
    code === 'Neo.ClientError.Statement.ParameterMissing'
  ) {
    return { code: 'NEO4J_INVALID_VALUE', message };
  }
  if (code.includes('TransactionTimedOut')) {
    return { code: 'NEO4J_TIMEOUT', message: 'it took longer than its timeout, and Neo4j stopped it' };
  }
  if (code.includes('Deadlock')) {
    return { code: 'NEO4J_CONFLICT', message };
  }
  if (
    code === 'Neo.ClientError.Statement.AccessMode' ||
    code === 'Neo.ClientError.General.ForbiddenOnReadOnlyDatabase'
  ) {
    return { code: 'NEO4J_READ_ONLY', message };
  }
  if (code === 'Neo.ClientError.Security.Forbidden') {
    return { code: 'NEO4J_PERMISSION', message };
  }
  if (isConnectionCode(code) || code === DATABASE_NOT_FOUND) {
    return { code: 'NEO4J_CONNECTION', message };
  }
  return { code: 'NEO4J_ERROR', message };
}

// A step's Cypher as events give it, cut short if it is long.
function shown(cypher: string): string {
  const text = cypher.trim();
  return text.length <= SHOWN_CYPHER ? text : `${text.slice(0, SHOWN_CYPHER - 1)}…`;
}

// Where Neo4j is, as telemetry names it, from the URI, which holds no
// credentials.
function whereOf(uri: URL): { address: string; port: number } {
  return { address: uri.hostname, port: uri.port === '' ? 7687 : Number(uri.port) };
}

function countersOf(statistics: QueryStatistics): Neo4jCounters {
  const updates = statistics.updates();
  return Object.fromEntries(COUNTERS.map((name) => [name, updates[name]])) as Neo4jCounters;
}

/**
 * Runs Cypher against a Neo4j graph: the script type `Neo4jConnector`. A
 * ConnectorStep names one of its queries, `query = @also-bought`, or gives
 * Cypher of its own, `cypher = "..."`, and the values of the parameters by
 * name, `params = { customer = ... }`. The Cypher is fixed when the script is
 * written, and values are sent apart from it, so data can't change a query.
 * Each operation runs in a transaction of its own, so a step that fails has
 * changed nothing. Each operation is reported as an event, without the value
 * of a parameter or a record.
 */
export class Neo4jConnector implements IConnector<Neo4jConnectorRequest, Neo4jConnectorResponse> {
  private readonly driver: Driver;
  private readonly bookmarks: BookmarkManager;
  private readonly durations: IHistogram;
  private readonly where: { address: string; port: number };
  private readonly queries: readonly Neo4jQuery[];
  private readonly database: string | undefined;
  private readonly readOnly: boolean;
  private readonly timeout: number;
  private readonly maxRows: number;
  private readonly retryCount: number;
  private readonly retryDelay: number;
  private readonly verify: boolean;
  private readonly applicationName: string;
  // What Neo4j planned each query as, by its text.
  private readonly kinds = new Map<string, Kind>();
  // The Cypher that steps gave, read once.
  private readonly stepCypher = new Map<string, Cypher>();
  private closed = false;
  // The name and attributes of the connector's spans, and of each query's,
  // built the first time telemetry is on, and kept, since they are the same
  // for every call.
  private named: BlockSpan | undefined;
  private readonly queryNames = new Map<Neo4jQuery, BlockSpan>();
  private readonly source: SourceLocation | undefined;

  /**
   * @param telemetry The connector's `$telemetry`: a client span for each
   *   attempt of an operation, inside a span of the call for one of its
   *   queries, and the durations of operations (OBS-003, OBS-004, OBS-011).
   *   Undefined to record nothing.
   * @throws Neo4jConnectorConfigError if the settings don't say where Neo4j
   *   is, or a setting is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: Neo4jConnectorConfig,
    queries: readonly Neo4jQuery[] | undefined,
    private readonly events: IEventEmitter<Neo4jConnectorEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    { source }: Neo4jConnectorOptions = {},
  ) {
    this.source = source;
    this.queries = queries ?? [];
    this.readOnly = this.flag('readOnly', false);
    this.verify = this.flag('verify', true);
    this.timeout = this.setting('timeout', DEFAULT_TIMEOUT, 1);
    this.maxRows = this.setting('maxRows', DEFAULT_MAX_ROWS, 1);
    this.retryCount = this.setting('retryCount', 0, 0);
    this.retryDelay = this.setting('retryDelay', 0, 0);
    this.database = this.text('database');
    this.applicationName = this.text('applicationName') ?? DEFAULT_APPLICATION_NAME;
    const uri = this.uri();
    this.where = whereOf(uri);
    const options: PlainDriverOptions = {
      maxConnectionPoolSize: this.setting('poolSize', DEFAULT_POOL_SIZE, 1),
      connectionAcquisitionTimeout: this.timeout,
      connectionTimeout: this.timeout,
      // The connector decides what is tried again (CONN-003).
      maxTransactionRetryTime: 0,
      // Integers as they are, so that none is rounded before they are read.
      useBigInt: true,
      fetchSize: this.maxRows + 1,
      userAgent: this.applicationName,
      telemetryDisabled: true,
    };
    this.driver = neo4j.driver(this.config.uri ?? '', this.auth(), options);
    this.bookmarks = neo4j.bookmarkManager();
    this.durations = telemetry.histogram('db.client.operation.duration', {
      description: 'Duration of database client operations',
      duration: true,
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

  getConfig(): Neo4jConnectorConfig {
    return this.config;
  }

  /**
   * Signs in, reads from the `database`, if one is given, and has Neo4j plan
   * every query, when the service starts, unless `verify` is false. A query
   * Neo4j refuses, or plans as anything but a read or a write, a `database`
   * Neo4j doesn't have, or a server that can't be reached, stops the service
   * from starting. What Neo4j warns of, such as a label no node has, is reported
   * as `query.warned`.
   *
   * @throws Neo4jConnectorError naming the query and where in its Cypher.
   */
  async checkQueries(): Promise<void> {
    if (!this.verify) {
      return;
    }
    const start = performance.now();
    let label: Label = {};
    // Whether what failed was the check of the database, not of a query.
    let ofDatabase = false;
    try {
      await this.driver.verifyConnectivity(this.database === undefined ? {} : { database: this.database });
      if (this.database !== undefined) {
        ofDatabase = true;
        await this.checkDatabase(this.database);
        ofDatabase = false;
      }
      for (const query of this.queries) {
        label = { query: query.getId() };
        await this.check(query.cypher, label);
      }
    } catch (error) {
      // Nothing else would close the driver of a connector that wasn't built.
      await this.close().catch(() => undefined);
      const failure = this.failure(error, false);
      const about = 'query' in label ? `the query '${label.query}'` : 'its queries';
      const database = `'${this.database ?? ''}'`;
      const unreachable = failure.code === 'NEO4J_CONNECTION' || failure.code === 'NEO4J_TIMEOUT';
      const message =
        ofDatabase && failure.fields.neo4jCode === DATABASE_NOT_FOUND
          ? `Neo4jConnector '${this.id}': Neo4j has no database ${database}`
          : unreachable
            ? `Neo4jConnector '${this.id}' can't check ${about}, since Neo4j can't be reached: ${failure.message}. With verify = false, the service starts without checking them`
            : ofDatabase
              ? `Neo4jConnector '${this.id}' may not use the database ${database}: ${failure.message}`
              : `Neo4jConnector '${this.id}': ${about} is not valid: ${failure.message}`;
      throw new Neo4jConnectorError(
        message,
        failure.code,
        this.id,
        'query' in label ? label.query : undefined,
        failure.fields,
        { cause: error },
      );
    }
    this.events.emit('queries.checked', { count: this.queries.length, duration: since(start) });
  }

  /**
   * Runs one query, or the Cypher of a step, for a ConnectorStep.
   *
   * @throws Neo4jConnectorError if the request is not valid, or the operation
   *   fails.
   */
  async do(request: Neo4jConnectorRequest): Promise<Neo4jConnectorResponse> {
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
  ): Promise<Neo4jConnectorResponse> {
    const start = performance.now();
    const label = this.label(raw);
    try {
      const { cypher, params } = this.parse(raw);
      const response = await this.run(cypher, params, label, named);
      this.events.emit('call.completed', { ...label, rowCount: response.rowCount, duration: since(start) });
      return response;
    } catch (error) {
      throw this.failed(label, start, error);
    }
  }

  /** Closes the driver and its connections (CONN-005). */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.driver.close();
  }

  // The URI, checked: Neo4j's own schemes, a host, and nothing that is a
  // setting of its own, such as a user or options after ?.
  private uri(): URL {
    const { uri } = this.config;
    const refuse = (why: string): never => {
      throw new Neo4jConnectorConfigError(`Neo4jConnector '${this.id}' uri ${why}`, this.id, 'uri', uri);
    };
    if (typeof uri !== 'string' || uri.trim() === '') {
      return refuse('is required: where Neo4j is, such as neo4j://localhost:7687');
    }
    if (!/^(?:neo4j|bolt)(?:\+s|\+ssc)?:\/\//i.test(uri)) {
      return refuse('must start with neo4j://, bolt://, or either with +s or +ssc for TLS');
    }
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      return refuse('is not a URI');
    }
    if (url.hostname === '') {
      return refuse('names no host');
    }
    if (url.username !== '' || url.password !== '') {
      return refuse("can't hold a user or a password: give them as user and password");
    }
    if (url.search !== '' || url.hash !== '' || !['', '/'].includes(url.pathname)) {
      return refuse('can hold no path, options after ? or fragment: each option is a setting');
    }
    return url;
  }

  private auth(): AuthToken {
    const user = this.text('user');
    const password = this.text('password');
    if (user === undefined && password === undefined) {
      return neo4j.auth.none() as AuthToken;
    }
    if (user === undefined || password === undefined) {
      throw new Neo4jConnectorConfigError(
        `Neo4jConnector '${this.id}' takes a user and a password, or neither`,
        this.id,
        user === undefined ? 'user' : 'password',
        user === undefined ? undefined : '(password)',
      );
    }
    return neo4j.auth.basic(user, password) as AuthToken;
  }

  // Checks a request, and reads its Cypher, once for each text a step gives.
  private parse(request: Record<string, unknown> | undefined): {
    cypher: Cypher;
    params: Readonly<Record<string, unknown>>;
  } {
    if (request === undefined) {
      throw new Problem('NEO4J_INVALID_REQUEST', 'it must give a query or cypher, and the params of its Cypher');
    }
    const unknown = Object.keys(request).filter((key) => !REQUEST_KEYS.has(key));
    if (unknown.length > 0) {
      throw new Problem(
        'NEO4J_INVALID_REQUEST',
        `it takes no ${unknown.map((key) => `'${key}'`).join(', ')}; it takes query, cypher and params`,
      );
    }
    const { query, cypher: text, params = {} } = request;
    if ((query === undefined) === (text === undefined)) {
      throw new Problem('NEO4J_INVALID_REQUEST', 'it must give a query or cypher, and only one of them');
    }
    let cypher: Cypher;
    if (query !== undefined) {
      if (!(query instanceof Neo4jQuery) || !this.queries.includes(query)) {
        throw new Problem('NEO4J_INVALID_REQUEST', `its query is not one of the queries of '${this.id}'`);
      }
      cypher = query.cypher;
    } else {
      if (typeof text !== 'string' || text.trim() === '') {
        throw new Problem('NEO4J_INVALID_REQUEST', 'its cypher must be a query');
      }
      cypher = this.readCypher(text);
    }
    if (!isRecord(params)) {
      throw new Problem('NEO4J_INVALID_REQUEST', 'its params must be an object of values by name');
    }
    const missing = cypher.names.filter((name) => !Object.hasOwn(params, name));
    if (missing.length > 0) {
      throw new Problem(
        'NEO4J_INVALID_REQUEST',
        `its Cypher uses ${missing.map((name) => `$${name}`).join(', ')}, which params doesn't give`,
      );
    }
    const extra = Object.keys(params).filter((name) => !cypher.names.includes(name));
    if (extra.length > 0) {
      throw new Problem(
        'NEO4J_INVALID_REQUEST',
        `params gives ${extra.join(', ')}, which its Cypher doesn't use${cypher.names.length > 0 ? `; it uses ${cypher.names.map((name) => `$${name}`).join(', ')}` : ''}`,
      );
    }
    const undefinedValues = cypher.names.filter((name) => params[name] === undefined);
    if (undefinedValues.length > 0) {
      throw new Problem(
        'NEO4J_INVALID_REQUEST',
        `params gives no value for ${undefinedValues.join(', ')}: give null for Cypher's null`,
      );
    }
    return { cypher, params };
  }

  private readCypher(text: string): Cypher {
    let cypher = this.stepCypher.get(text);
    if (cypher === undefined) {
      try {
        cypher = parseCypher(text);
      } catch (error) {
        if (error instanceof CypherError) {
          const { line, column } = lineAndColumn(text, error.index);
          throw new Problem('NEO4J_INVALID_QUERY', `${error.message}, at line ${line}, column ${column} of its Cypher`);
        }
        throw error;
      }
      this.stepCypher.set(text, cypher);
    }
    return cypher;
  }

  // The values of a query's parameters, as the driver sends them.
  private values(cypher: Cypher, params: Readonly<Record<string, unknown>>): Record<string, unknown> {
    return Object.fromEntries(
      cypher.names.map((name) => {
        try {
          return [name, toNeo4j(params[name], `the parameter '${name}'`)];
        } catch (error) {
          if (error instanceof InvalidValueError) {
            throw new Problem('NEO4J_INVALID_VALUE', error.message);
          }
          throw error;
        }
      }),
    );
  }

  // Runs an operation, and tries it again as `retryCount` says when it failed
  // in a way that can't have changed anything.
  private async run(
    cypher: Cypher,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
  ): Promise<Neo4jConnectorResponse> {
    const values = this.values(cypher, params);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.attempt(cypher, values, params, label, named);
      } catch (error) {
        if (attempt > this.retryCount || !this.repeatable(error)) {
          throw error;
        }
        const known = driverError(error instanceof AttemptError ? error.cause : error);
        this.events.emit('call.retried', {
          ...label,
          attempt,
          ...(known !== undefined ? { neo4jCode: known.code } : {}),
          error: this.failure(error, false).message,
        });
        if (this.retryDelay > 0) {
          await sleep(this.retryDelay);
        }
      }
    }
  }

  // Whether an attempt failed in a way that can't have changed anything: a
  // connection that couldn't be had, or was lost before the commit, which
  // ends the transaction; an error Neo4j calls transient, which rolled the
  // transaction back; or a member of a cluster that no longer takes writes.
  // A read can't have changed anything at all.
  private repeatable(error: unknown): boolean {
    if (!(error instanceof AttemptError) || error.timedOut) {
      return false;
    }
    const { cause } = error;
    if (cause instanceof Problem || cause instanceof UnsafeNumberError || cause instanceof InvalidValueError) {
      return false;
    }
    const known = driverError(cause);
    if (known !== undefined) {
      if (known.code.includes('TransactionTimedOut')) {
        return false;
      }
      if (
        known.code.startsWith('Neo.TransientError.') ||
        known.code === 'Neo.ClientError.Cluster.NotALeader' ||
        known.code === 'Neo.ClientError.General.ForbiddenOnReadOnlyDatabase'
      ) {
        return true;
      }
      if (known.code !== 'ServiceUnavailable' && known.code !== 'SessionExpired') {
        return false;
      }
    }
    return error.phase !== 'commit' || error.kind === 'r';
  }

  // One attempt, in a client span of its own from its start, named for the
  // query it runs, `Query(@customer)`, or else for the connector as the
  // script reaches it, `Neo4jConnector(@graph)` (OBS-011), so that the wait
  // for a connection, and the query's plan, are inside it, and a connection
  // that can't be had fails it. Its Cypher is on it, since values are always
  // sent apart from it; they aren't, unless the operator captures `calls`,
  // which captures them as the step gave them, `params`, not as they are
  // sent. A failure fails the span with the connector's code for it, and
  // Neo4j's GQL status, if Neo4j gave one.
  private async attempt(
    cypher: Cypher,
    values: Record<string, unknown>,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
  ): Promise<Neo4jConnectorResponse> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.tried(cypher, values, label, undefined);
    }
    const attributes: TelemetryAttributes = {
      'db.system.name': 'neo4j',
      'db.namespace': this.database,
      'db.operation.name': cypher.operation,
      'server.address': this.where.address,
      'server.port': this.where.port,
      'tessere.query.id': 'query' in label ? label.query : undefined,
    };
    const block = named ?? this.connectorSpan();
    const span = this.telemetry.startSpan(block.name, {
      kind: 'client',
      attributes: { ...block.attributes, ...attributes, 'db.query.text': cypher.text },
    });
    const captured = this.capturing(span, params);
    try {
      return await span.run(() => this.tried(cypher, values, label, attributes));
    } catch (error) {
      if (captured !== undefined) {
        captured.error = error;
      }
      const known = this.failure(error, false);
      span.setAttributes(this.failureAttributes(known));
      span.fail(known);
      throw error;
    } finally {
      span.end();
    }
  }

  // Gives an attempt's span what it sent, and what it failed with, which it
  // captures when it ends, if it qualifies (OBS-014): the values of its
  // parameters, as the step gave them, by name; and the causes of the error
  // of Neo4j or its driver that it failed with, not of one of the
  // connector's own, nor of a timeout, whose message is the span's status.
  // No record is captured. Nothing is kept, nor any function made, unless the
  // operator captures `calls` and the span is recording.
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
        cause instanceof UnsafeNumberError ||
        cause instanceof InvalidValueError;
      return {
        'tessere.error.causes': own ? undefined : errorCauses(error),
        ...parameterAttributes(params),
      };
    });
    return captured;
  }

  // What an attempt does, within the budget of `timeout`: the query planned,
  // if it isn't yet, then run in a transaction of its own, which Neo4j is
  // given the time that is left as its time limit, and its records read and
  // converted before the commit. The attributes of the attempt's span, for
  // the duration of its transaction, are undefined while telemetry is off.
  private async tried(
    cypher: Cypher,
    values: Record<string, unknown>,
    label: Label,
    attributes: TelemetryAttributes | undefined,
  ): Promise<Neo4jConnectorResponse> {
    const deadline = performance.now() + this.timeout;
    // Set by the timer, which the compiler doesn't follow.
    const state: { phase: Phase; timedOut: boolean; kind: Kind | undefined; session: Session | undefined } = {
      phase: 'connect',
      timedOut: false,
      kind: undefined,
      session: undefined,
    };
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          state.timedOut = true;
          // Closing the session rolls its transaction back, once Neo4j
          // answers; Neo4j's own time limit ends it if it doesn't.
          state.session?.close().catch(() => undefined);
          reject(new Error(`it took longer than ${this.timeout} milliseconds`));
        },
        Math.max(0, deadline - performance.now()),
      );
    });
    const work = (async (): Promise<Neo4jConnectorResponse> => {
      const kind = await this.check(cypher, label);
      state.kind = kind;
      if (this.readOnly && kind !== 'r') {
        throw new Problem('NEO4J_READ_ONLY', 'it writes, and the connector is readOnly');
      }
      return this.measured(attributes, () => this.runIn(kind, cypher, values, label, deadline, state));
    })();
    try {
      return await Promise.race([work, expired]);
    } catch (error) {
      // What the attempt does after its time ran out fails on its own.
      work.catch(() => undefined);
      throw new AttemptError(state.phase, state.timedOut, state.kind, { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  // An attempt's transaction, in a session in the mode of its query.
  private async runIn(
    kind: Kind,
    cypher: Cypher,
    values: Record<string, unknown>,
    label: Label,
    deadline: number,
    state: { phase: Phase; timedOut: boolean; session: Session | undefined },
  ): Promise<Neo4jConnectorResponse> {
    const options: SessionOptions = {
      defaultAccessMode: kind === 'r' || this.readOnly ? neo4j.session.READ : neo4j.session.WRITE,
      bookmarkManager: this.bookmarks,
      fetchSize: this.maxRows + 1,
      ...(this.database === undefined ? {} : { database: this.database }),
    };
    const session = this.driver.session(options);
    state.session = session;
    try {
      const transaction = await session.beginTransaction({
        timeout: Math.max(1, Math.ceil(deadline - performance.now())),
        metadata: { app: this.applicationName, ...('query' in label ? { query: label.query } : {}) },
      });
      state.phase = 'run';
      try {
        const result = transaction.run(cypher.text, values);
        const rows: Neo4jRow[] = [];
        for await (const record of result) {
          if (rows.length === this.maxRows) {
            throw new Problem('NEO4J_TOO_MANY_ROWS', `it gave more than maxRows, ${this.maxRows} records`);
          }
          rows.push(
            Object.fromEntries(record.keys.map((key) => [String(key), fromNeo4j(record.get(key), String(key))])),
          );
        }
        const summary = await result.summary();
        state.phase = 'commit';
        await transaction.commit();
        return {
          rows,
          rowCount: rows.length,
          row: rows[0] ?? null,
          counters: countersOf(summary.counters),
        };
      } catch (error) {
        if (state.phase !== 'commit' && transaction.isOpen()) {
          await transaction.rollback().catch(() => undefined);
        }
        throw error;
      }
    } finally {
      if (!state.timedOut) {
        await session.close().catch(() => undefined);
      }
    }
  }

  // Runs an attempt's transaction, and records its duration, as the
  // operation's, with the attempt's attributes, unless they are undefined
  // while telemetry is off (OBS-004).
  private async measured(
    attributes: TelemetryAttributes | undefined,
    fn: () => Promise<Neo4jConnectorResponse>,
  ): Promise<Neo4jConnectorResponse> {
    if (attributes === undefined) {
      return fn();
    }
    const start = performance.now();
    let failure: TelemetryAttributes = {};
    try {
      return await fn();
    } catch (error) {
      failure = this.failureAttributes(this.failure(error, false));
      throw error;
    } finally {
      this.durations.record(since(start), { ...attributes, ...failure, 'tessere.component.id': this.id });
    }
  }

  // The attributes of an attempt that failed: the connector's code for it,
  // and Neo4j's GQL status, if Neo4j gave one.
  private failureAttributes(known: { code: Neo4jErrorCode; fields: Neo4jErrorFields }): TelemetryAttributes {
    return { 'error.type': known.code, 'db.response.status_code': known.fields.gqlStatus };
  }

  // The name and attributes of the connector's spans, as the script reaches
  // it, through a reference: `Neo4jConnector(@graph)`.
  private connectorSpan(): BlockSpan {
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.source });
    return this.named;
  }

  // The name and attributes of a query's span, as the script reaches it,
  // `Query(@customer)`, built once for each query.
  private querySpan(query: Neo4jQuery): BlockSpan {
    let named = this.queryNames.get(query);
    if (named === undefined) {
      named = blockSpan(QUERY_TYPE, query.getId(), { reference: true, source: query.getSource() });
      this.queryNames.set(query, named);
    }
    return named;
  }

  // The query of the connector's that a request runs, if it runs one.
  private declared(request: Record<string, unknown> | undefined): Neo4jQuery | undefined {
    const query = request?.query;
    return query instanceof Neo4jQuery && this.queries.includes(query) ? query : undefined;
  }

  // Runs a query that reads nothing on the database, since
  // `verifyConnectivity` asks nothing of it, so that a database Neo4j doesn't
  // have stops the start, with or without queries.
  private async checkDatabase(database: string): Promise<void> {
    const options: SessionOptions = { defaultAccessMode: neo4j.session.READ, database };
    const session = this.driver.session(options);
    try {
      await session.run('RETURN 1').summary();
    } finally {
      await session.close().catch(() => undefined);
    }
  }

  // Has Neo4j plan a query once, without running it, and gives what it
  // planned it as. A query it refuses, or plans as a change to the schema or
  // anything but a read or a write, is a problem of the query, named with
  // where it is in its Cypher. Each warning Neo4j gives of it is reported.
  private async check(cypher: Cypher, label: Label): Promise<Kind> {
    const known = this.kinds.get(cypher.text);
    if (known !== undefined) {
      return known;
    }
    const options: SessionOptions = {
      defaultAccessMode: this.readOnly ? neo4j.session.READ : neo4j.session.WRITE,
      ...(this.database === undefined ? {} : { database: this.database }),
    };
    const session = this.driver.session(options);
    let type: string | undefined;
    let notifications: ResultSummary['notifications'];
    try {
      const summary = await session.run(`${EXPLAIN}${cypher.text}`).summary();
      type = summary.queryType;
      notifications = summary.notifications;
    } catch (error) {
      const server = driverError(error);
      if (server === undefined || classify(server).code !== 'NEO4J_INVALID_QUERY') {
        throw error;
      }
      throw new Problem('NEO4J_INVALID_QUERY', this.located(server.message, cypher), fieldsOf(server));
    } finally {
      await session.close().catch(() => undefined);
    }
    if (type !== 'r' && type !== 'rw' && type !== 'w') {
      throw new Problem(
        'NEO4J_INVALID_QUERY',
        type === 's'
          ? "it changes the graph's schema, such as its indexes or constraints, which the connector doesn't do"
          : "it neither reads nor writes the graph's data, which is all the connector does",
      );
    }
    for (const notification of notifications) {
      if (notification.severityLevel !== 'WARNING' || notification.code === PARAMETER_NOT_PROVIDED) {
        continue;
      }
      this.events.emit('query.warned', {
        ...label,
        notification: notification.code,
        message: `${notification.title}${notification.description === '' ? '' : `: ${notification.description}`}`,
      });
    }
    this.kinds.set(cypher.text, type);
    return type;
  }

  // Neo4j's message of a query it refused, with the line and column it
  // points at given in the script's Cypher, and without the lines that
  // repeat the query.
  private located(message: string, cypher: Cypher): string {
    const first = message.split('\n')[0] ?? '';
    const found = /\s*\(line \d+, column \d+ \(offset: (\d+)\)\)/.exec(first);
    if (found === null) {
      return first;
    }
    const offset = Number(found[1]) - EXPLAIN.length;
    const { line, column } = lineAndColumn(cypher.source, cypher.offset + Math.max(0, offset));
    return `${first.slice(0, found.index)}, at line ${line}, column ${column} of its Cypher`;
  }

  private label(request: Record<string, unknown> | undefined): Label {
    if (request?.query instanceof Neo4jQuery) {
      return { query: request.query.getId() };
    }
    return typeof request?.cypher === 'string' ? { cypher: shown(request.cypher) } : {};
  }

  // The connector's code and message for an error, and the fields of
  // Neo4j's own, if it raised it.
  private failure(error: unknown, final: boolean): { code: Neo4jErrorCode; message: string; fields: Neo4jErrorFields } {
    const attempt = error instanceof AttemptError ? error : undefined;
    const cause = attempt === undefined ? error : attempt.cause;
    if (attempt?.timedOut === true) {
      return {
        code: 'NEO4J_TIMEOUT',
        message:
          attempt.phase === 'connect'
            ? `no connection could be had, or the query planned, within ${this.timeout} milliseconds`
            : `it took longer than ${this.timeout} milliseconds`,
        fields: {},
      };
    }
    if (cause instanceof Problem) {
      return { code: cause.code, message: cause.message, fields: cause.fields };
    }
    if (cause instanceof UnsafeNumberError) {
      return { code: 'NEO4J_UNSAFE_NUMBER', message: cause.message, fields: { column: cause.column } };
    }
    if (cause instanceof InvalidValueError) {
      return {
        code: 'NEO4J_INVALID_VALUE',
        message: cause.message,
        fields: cause.column === undefined ? {} : { column: cause.column },
      };
    }
    const known = driverError(cause);
    if (known !== undefined) {
      const { code, message } = classify(known);
      if (attempt?.phase === 'commit' && code === 'NEO4J_CONNECTION' && attempt.kind !== 'r') {
        return {
          code,
          message: `the connection was lost while the transaction was committed, so whether it was is not known: ${message}`,
          fields: fieldsOf(known),
        };
      }
      const conflict =
        final && code === 'NEO4J_CONFLICT' && this.retryCount > 0 ? `, after ${this.retryCount + 1} attempts` : '';
      return { code, message: `${message}${conflict}`, fields: fieldsOf(known) };
    }
    return { code: 'NEO4J_CONNECTION', message: redacted(messageOf(cause)), fields: {} };
  }

  // Reports an operation that failed, and gives the error to throw for it.
  private failed(label: Label, start: number, error: unknown): Neo4jConnectorError {
    const { code, message, fields } = this.failure(error, true);
    const about =
      'query' in label ? `The query '${label.query}'` : 'cypher' in label ? 'The Cypher of the step' : 'The operation';
    const text =
      code === 'NEO4J_INVALID_REQUEST'
        ? `The request to '${this.id}' is not valid: ${message}`
        : `${about} failed: ${message}`;
    this.events.emit('call.failed', {
      ...label,
      code,
      ...(fields.neo4jCode !== undefined ? { neo4jCode: fields.neo4jCode } : {}),
      error: text,
      duration: since(start),
    });
    const cause = error instanceof AttemptError ? error.cause : error;
    return new Neo4jConnectorError(text, code, this.id, 'query' in label ? label.query : undefined, fields, { cause });
  }

  private flag(field: 'readOnly' | 'verify', fallback: boolean): boolean {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'boolean') {
      throw new Neo4jConnectorConfigError(`Neo4jConnector ${field} must be true or false`, this.id, field, value);
    }
    return value;
  }

  private text(field: 'user' | 'password' | 'database' | 'applicationName'): string | undefined {
    const value = this.config[field];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== 'string' || value === '') {
      throw new Neo4jConnectorConfigError(
        `Neo4jConnector ${field} must be a text that isn't empty`,
        this.id,
        field,
        field === 'password' ? '(password)' : value,
      );
    }
    return value;
  }

  private setting(
    field: 'poolSize' | 'timeout' | 'maxRows' | 'retryCount' | 'retryDelay',
    fallback: number,
    minimum: number,
  ): number {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
      throw new Neo4jConnectorConfigError(
        `Neo4jConnector ${field} must be a whole number of ${minimum} or more`,
        this.id,
        field,
        value,
      );
    }
    return value;
  }
}
