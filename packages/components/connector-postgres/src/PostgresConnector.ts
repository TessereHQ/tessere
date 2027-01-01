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
import pg from 'pg';
import type { FieldDef, PoolClient, PoolConfig, QueryResult } from 'pg';
import Cursor from 'pg-cursor';
import { parse as parseArray } from 'postgres-array';
import { PostgresConnectorConfigError, PostgresConnectorError, Problem } from './Errors';
import type { PostgresErrorCode, PostgresErrorFields } from './Errors';
import { PostgresQuery } from './PostgresQuery';
import type { PostgresConnectorResponse, PostgresRow } from './Responses';
import { lineAndColumn, originOf, parseSql, SqlError } from './Sql';
import type { Sql, Statement } from './Sql';
import { fromPostgres, toPostgres, UnsafeNumberError } from './Values';

export const TYPE = 'PostgresConnector';

// The type of a connector's query, as the script writes it inside its connector.
const QUERY_TYPE = 'Query';

// The manifest's defaults.
const DEFAULT_PORT = 5432;
const DEFAULT_POOL_SIZE = 10;
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_MAX_ROWS = 1000;
const DEFAULT_APPLICATION_NAME = 'tessere';

// How much of a step's SQL its events give.
const SHOWN_SQL = 200;

// The name of the statement Postgres checks, which a connection holds only
// while it checks one.
const CHECK = 'tessere_check';
const CHECK_PREFIX = `PREPARE ${CHECK} AS `;

/** The events a Postgres connector emits. */
export type PostgresConnectorEvent =
  'queries.checked' | 'call.completed' | 'call.retried' | 'call.failed' | 'connection.lost';

/** How a connection is encrypted: not, without checking the server, or checking its certificate and name. */
export type PostgresSsl = 'disable' | 'require' | 'verify';

export type PostgresConnectorConfig = Config & {
  /** Where the database is, as `postgresql://user:password@host:port/database`; or the parts below. */
  connectionString?: string;
  host?: string;
  /** 5432 if not given. */
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** `disable` if not given. */
  ssl?: PostgresSsl;
  /** The certificate, in PEM, of the authority to trust for `verify`. */
  sslCa?: string;
  /** Whether the database refuses every write of the connector. False if not given. */
  readOnly?: boolean;
  /** How many connections it keeps at most. 10 if not given. */
  poolSize?: number;
  /** Milliseconds an attempt of an operation may take. 30000 if not given. */
  timeout?: number;
  /** Rows a step may get. 1000 if not given. */
  maxRows?: number;
  /** How many times an operation that failed in a way that is safe to repeat is tried again. 0 if not given. */
  retryCount?: number;
  /** Milliseconds to wait before each retry. 0 if not given. */
  retryDelay?: number;
  /** Whether every query is checked by Postgres when the service starts. True if not given. */
  verify?: boolean;
  /** The name the connections give, which `pg_stat_activity` shows. `tessere` if not given. */
  applicationName?: string;
};

/** What a `PostgresConnector` may be made without. */
export type PostgresConnectorOptions = {
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * What a ConnectorStep asks of the connector, in its options: one of its
 * queries, or SQL of the step's own, and the values of its parameters, by
 * name.
 */
export type PostgresConnectorRequest = {
  query?: PostgresQuery;
  sql?: string;
  params?: Readonly<Record<string, unknown>>;
};

// What events and errors name an operation by: its query's id, or the start
// of its SQL.
type Label = { query: string } | { sql: string } | Record<string, never>;

// Where an attempt was when it failed, which says whether it may be tried
// again.
type Phase = 'connect' | 'run' | 'commit';

class AttemptError extends Error {
  constructor(
    readonly phase: Phase,
    readonly timedOut: boolean,
    options: ErrorOptions,
  ) {
    super('The attempt failed', options);
  }
}

const RAW_TYPES = { getTypeParser: () => (value: string) => value };

const REQUEST_KEYS: ReadonlySet<string> = new Set(['query', 'sql', 'params']);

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

// An error Postgres raised, told by its shape, since the driver's class may
// come from another realm: what it said, and its code.
type ServerError = {
  code: string;
  message: string;
  severity: string;
  position?: string;
  constraint?: string;
  table?: string;
  column?: string;
};

// Where the database is, as telemetry names it: its host, port and name,
// from the connection string or the parts, never with the credentials.
function whereOf(config: PostgresConnectorConfig): { address?: string; port?: number; namespace?: string } {
  if (typeof config.connectionString === 'string') {
    try {
      const url = new URL(config.connectionString);
      const namespace = decodeURIComponent(url.pathname.replace(/^\//, ''));
      return {
        ...(url.hostname === '' ? {} : { address: url.hostname }),
        port: url.port === '' ? 5432 : Number(url.port),
        ...(namespace === '' ? {} : { namespace }),
      };
    } catch {
      return {};
    }
  }
  return {
    ...(config.host === undefined ? {} : { address: config.host }),
    port: config.port ?? 5432,
    ...(config.database === undefined ? {} : { namespace: config.database }),
  };
}

// The operation of an operation's SQL, as the database conventions name it:
// the first word of its one statement, such as SELECT, or BATCH for several.
function operationOf(sql: Sql): string {
  const [first, ...rest] = sql.statements;
  if (first === undefined || rest.length > 0) {
    return 'BATCH';
  }
  return /^[A-Za-z]+/.exec(first.text.slice(first.start))?.[0]?.toUpperCase() ?? 'BATCH';
}

function serverError(error: unknown): ServerError | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && typeof severity === 'string'
    ? (error as ServerError)
    : undefined;
}

// The fields of a server's error that hold no data.
function fieldsOf(error: ServerError): PostgresErrorFields {
  return {
    sqlState: error.code,
    ...(error.constraint !== undefined ? { constraint: error.constraint } : {}),
    ...(error.table !== undefined ? { table: error.table } : {}),
    ...(error.column !== undefined ? { column: error.column } : {}),
  };
}

// The codes Postgres raises when a connection can't be had or is lost:
// classes 08 and 28, too many connections, and the server shutting down.
function isConnectionState(code: string): boolean {
  return code.startsWith('08') || code.startsWith('28') || ['53300', '57P01', '57P02', '57P03'].includes(code);
}

// A server's error as the connector's code and message. A value that doesn't
// fit its type is quoted in Postgres's message, so what is quoted is left
// out of it (class 22).
function classify(error: ServerError): { code: PostgresErrorCode; message: string } {
  const { code, message } = error;
  if (code.startsWith('22')) {
    return {
      code: 'PG_INVALID_VALUE',
      message: message.replace(/"(?:[^"]|"")*"/g, '"…"').replace(/'(?:[^']|'')*'/g, "'…'"),
    };
  }
  if (code.startsWith('23')) {
    return { code: 'PG_CONSTRAINT', message };
  }
  if (code === '40001' || code === '40P01') {
    return { code: 'PG_CONFLICT', message };
  }
  if (code === '25006') {
    return { code: 'PG_READ_ONLY', message };
  }
  if (code === '42501') {
    return { code: 'PG_PERMISSION', message };
  }
  if (code === '57014') {
    return { code: 'PG_TIMEOUT', message: 'it took longer than its timeout, and Postgres stopped it' };
  }
  if (isConnectionState(code)) {
    return { code: 'PG_CONNECTION', message };
  }
  if (code.startsWith('42') || code.startsWith('0A')) {
    return { code: 'PG_INVALID_QUERY', message };
  }
  return { code: 'PG_ERROR', message };
}

// A step's SQL as events give it, cut short if it is long.
function shown(sql: string): string {
  const text = sql.trim();
  return text.length <= SHOWN_SQL ? text : `${text.slice(0, SHOWN_SQL - 1)}…`;
}

// Reads at most `count` rows of a cursor, with the result they belong to.
function read(cursor: Cursor, count: number): Promise<{ rows: unknown[][]; result: QueryResult }> {
  return new Promise((resolve, reject) => {
    cursor.read(count, (error: Error | undefined, rows: unknown[], result: QueryResult) => {
      if (error) {
        reject(error);
      } else {
        resolve({ rows: rows as unknown[][], result });
      }
    });
  });
}

/**
 * Runs SQL against a PostgreSQL database: the script type `PostgresConnector`.
 * A ConnectorStep names one of its queries, `query = @order-by-id`, or gives
 * SQL of its own, `sql = "..."`, and the values of the parameters by name,
 * `params = { id = ... }`. The SQL is fixed when the script is written, and
 * values are sent apart from it, so data can't change a statement. Each
 * operation runs in a transaction of its own, so a step that fails has
 * changed nothing. Each operation is reported as an event, without the value
 * of a parameter or a row.
 */
export class PostgresConnector implements IConnector<PostgresConnectorRequest, PostgresConnectorResponse> {
  private readonly pool: pg.Pool;
  private readonly durations: IHistogram;
  private readonly waits: IHistogram;
  private readonly where: { address?: string; port?: number; namespace?: string };
  private readonly queries: readonly PostgresQuery[];
  private readonly readOnly: boolean;
  private readonly timeout: number;
  private readonly maxRows: number;
  private readonly retryCount: number;
  private readonly retryDelay: number;
  private readonly verify: boolean;
  // The connections whose session is set up, and the statements Postgres has
  // checked, with the types it inferred for their parameters.
  private readonly ready = new WeakSet<object>();
  private readonly checked = new Map<string, readonly string[]>();
  // The SQL that steps gave, read once.
  private readonly stepSql = new Map<string, Sql>();
  private closed = false;
  // The name and attributes of the connector's spans, and of each query's,
  // built the first time telemetry is on, and kept, since they are the same
  // for every call.
  private named: BlockSpan | undefined;
  private readonly queryNames = new Map<PostgresQuery, BlockSpan>();

  /**
   * @param telemetry The connector's `$telemetry`: a client span for each
   *   attempt of an operation, inside a span of the call for one of its
   *   queries, the durations of operations and of the waits for a
   *   connection, and the pool's connections (OBS-003, OBS-004, OBS-011).
   *   Undefined to record nothing.
   * @throws PostgresConnectorConfigError if the settings don't say where the
   *   database is, or say it twice, or a setting is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: PostgresConnectorConfig,
    queries: readonly PostgresQuery[] | undefined,
    private readonly events: IEventEmitter<PostgresConnectorEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    private readonly options: PostgresConnectorOptions = {},
  ) {
    this.queries = queries ?? [];
    this.readOnly = this.flag('readOnly', false);
    this.verify = this.flag('verify', true);
    this.timeout = this.setting('timeout', DEFAULT_TIMEOUT, 1);
    this.maxRows = this.setting('maxRows', DEFAULT_MAX_ROWS, 1);
    this.retryCount = this.setting('retryCount', 0, 0);
    this.retryDelay = this.setting('retryDelay', 0, 0);
    this.pool = new pg.Pool(this.poolConfig());
    // A connection that fails while it waits in the pool would otherwise end
    // the process.
    this.pool.on('error', (error) => {
      this.events.emit('connection.lost', { error: messageOf(error) });
    });
    this.where = whereOf(config);
    this.durations = telemetry.histogram('db.client.operation.duration', {
      description: 'Duration of database client operations',
      duration: true,
    });
    this.waits = telemetry.histogram('db.client.connection.wait_time', {
      description: 'The time it took to obtain an open connection from the pool',
      duration: true,
    });
    const pool = { 'db.client.connection.pool.name': id };
    telemetry.observableUpDownCounter(
      'db.client.connection.count',
      { description: 'The connections of the pool, idle or used', unit: '{connection}' },
      (record) => {
        // While telemetry is off, nothing is recorded (OBS-006).
        if (!telemetry.enabled) {
          return;
        }
        record(this.pool.idleCount, { ...pool, 'db.client.connection.state': 'idle' });
        record(this.pool.totalCount - this.pool.idleCount, { ...pool, 'db.client.connection.state': 'used' });
      },
    );
    telemetry.observableUpDownCounter(
      'db.client.connection.pending_requests',
      { description: 'The operations waiting for a connection of the pool', unit: '{request}' },
      (record) => {
        if (!telemetry.enabled) {
          return;
        }
        record(this.pool.waitingCount, pool);
      },
    );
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

  getConfig(): PostgresConnectorConfig {
    return this.config;
  }

  /**
   * Has Postgres check every statement of every query, when the service
   * starts, unless `verify` is false. A statement it refuses, or a database
   * that can't be reached, stops the service from starting.
   *
   * @throws PostgresConnectorError naming the query and where in its SQL.
   */
  async checkQueries(): Promise<void> {
    if (!this.verify || this.queries.length === 0) {
      return;
    }
    const start = performance.now();
    let borrowed: { client: PoolClient; release: (destroy: boolean) => void } | undefined;
    let label: Label = {};
    try {
      borrowed = await this.borrow();
      await this.setUp(borrowed.client);
      for (const query of this.queries) {
        label = { query: query.getId() };
        for (const statement of query.sql.statements) {
          await this.check(borrowed.client, statement, query.sql);
        }
      }
      borrowed.release(false);
    } catch (error) {
      borrowed?.release(true);
      // Nothing else would close the pool of a connector that wasn't built.
      await this.close().catch(() => undefined);
      const failure = this.failure(error, false);
      const about = 'query' in label ? `the query '${label.query}'` : 'its queries';
      const message =
        failure.code === 'PG_CONNECTION' || failure.code === 'PG_TIMEOUT'
          ? `PostgresConnector '${this.id}' can't check ${about}, since the database can't be reached: ${failure.message}. With verify = false, the service starts without checking them`
          : `PostgresConnector '${this.id}': ${about} is not valid: ${failure.message}`;
      throw new PostgresConnectorError(
        message,
        failure.code,
        this.id,
        'query' in label ? label.query : undefined,
        failure.fields,
        {
          cause: error,
        },
      );
    }
    this.events.emit('queries.checked', { count: this.queries.length, duration: since(start) });
  }

  /**
   * Runs one query, or the SQL of a step, for a ConnectorStep.
   *
   * @throws PostgresConnectorError if the request is not valid, or the
   *   operation fails.
   */
  async do(request: PostgresConnectorRequest): Promise<PostgresConnectorResponse> {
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
  ): Promise<PostgresConnectorResponse> {
    const start = performance.now();
    const label = this.label(raw);
    try {
      const { sql, params } = this.parse(raw);
      const response = await this.run(sql, params, label, named);
      this.events.emit('call.completed', {
        ...label,
        statements: sql.statements.length,
        rowCount: response.rowCount,
        duration: since(start),
      });
      return response;
    } catch (error) {
      throw this.failed(label, start, error);
    }
  }

  /** Ends the connector's connections (CONN-005). */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.pool.end();
  }

  private poolConfig(): PoolConfig {
    const { connectionString, host, database, user, password } = this.config;
    const parts = { host, database, user, password };
    const given = Object.entries(parts).filter(([, value]) => value !== undefined);
    if (connectionString !== undefined && given.length > 0) {
      throw new PostgresConnectorConfigError(
        `PostgresConnector '${this.id}' takes a connectionString or its parts, not both: ${given.map(([name]) => name).join(', ')}`,
        this.id,
        given[0]?.[0] ?? 'connectionString',
        given[0]?.[1],
      );
    }
    if (connectionString === undefined && host === undefined) {
      throw new PostgresConnectorConfigError(
        `PostgresConnector '${this.id}' needs a connectionString, or a host`,
        this.id,
        'host',
        undefined,
      );
    }
    const where: PoolConfig =
      connectionString !== undefined
        ? { connectionString }
        : {
            host,
            port: this.setting('port', DEFAULT_PORT, 1),
            ...(database !== undefined ? { database } : {}),
            ...(user !== undefined ? { user } : {}),
            ...(password !== undefined ? { password } : {}),
          };
    return {
      ...where,
      ...this.ssl(),
      max: this.setting('poolSize', DEFAULT_POOL_SIZE, 1),
      connectionTimeoutMillis: this.timeout,
      application_name: this.config.applicationName ?? DEFAULT_APPLICATION_NAME,
      allowExitOnIdle: true,
      types: RAW_TYPES,
    };
  }

  private ssl(): Pick<PoolConfig, 'ssl'> {
    const { ssl, sslCa, connectionString } = this.config;
    if (ssl !== undefined && !['disable', 'require', 'verify'].includes(ssl)) {
      throw new PostgresConnectorConfigError(
        `PostgresConnector '${this.id}' ssl must be one of disable, require, verify`,
        this.id,
        'ssl',
        ssl,
      );
    }
    if (sslCa !== undefined && ssl !== 'verify') {
      throw new PostgresConnectorConfigError(
        `PostgresConnector '${this.id}' sslCa is used only with ssl = "verify"`,
        this.id,
        'sslCa',
        '(certificate)',
      );
    }
    if (connectionString !== undefined && /[?&]sslmode=/.test(connectionString)) {
      if (ssl !== undefined) {
        throw new PostgresConnectorConfigError(
          `PostgresConnector '${this.id}' takes ssl, or a connectionString with its own sslmode, not both`,
          this.id,
          'ssl',
          ssl,
        );
      }
      return {};
    }
    switch (ssl ?? 'disable') {
      case 'disable':
        return { ssl: false };
      case 'require':
        return { ssl: { rejectUnauthorized: false } };
      case 'verify':
        return { ssl: { rejectUnauthorized: true, ...(sslCa !== undefined ? { ca: sslCa } : {}) } };
    }
  }

  // Checks a request, and reads its SQL, once for each text a step gives.
  private parse(request: Record<string, unknown> | undefined): { sql: Sql; params: Readonly<Record<string, unknown>> } {
    if (request === undefined) {
      throw new Problem('PG_INVALID_REQUEST', 'it must give a query or sql, and the params of its SQL');
    }
    const unknown = Object.keys(request).filter((key) => !REQUEST_KEYS.has(key));
    if (unknown.length > 0) {
      throw new Problem(
        'PG_INVALID_REQUEST',
        `it takes no ${unknown.map((key) => `'${key}'`).join(', ')}; it takes query, sql and params`,
      );
    }
    const { query, sql: text, params = {} } = request;
    if ((query === undefined) === (text === undefined)) {
      throw new Problem('PG_INVALID_REQUEST', 'it must give a query or sql, and only one of them');
    }
    let sql: Sql;
    if (query !== undefined) {
      if (!(query instanceof PostgresQuery) || !this.queries.includes(query)) {
        throw new Problem('PG_INVALID_REQUEST', `its query is not one of the queries of '${this.id}'`);
      }
      sql = query.sql;
    } else {
      if (typeof text !== 'string' || text.trim() === '') {
        throw new Problem('PG_INVALID_REQUEST', 'its sql must be a statement');
      }
      sql = this.readSql(text);
    }
    if (!isRecord(params)) {
      throw new Problem('PG_INVALID_REQUEST', 'its params must be an object of values by name');
    }
    const missing = sql.names.filter((name) => !Object.hasOwn(params, name));
    if (missing.length > 0) {
      throw new Problem(
        'PG_INVALID_REQUEST',
        `its SQL uses ${missing.map((name) => `:${name}`).join(', ')}, which params doesn't give`,
      );
    }
    const extra = Object.keys(params).filter((name) => !sql.names.includes(name));
    if (extra.length > 0) {
      throw new Problem(
        'PG_INVALID_REQUEST',
        `params gives ${extra.join(', ')}, which its SQL doesn't use${sql.names.length > 0 ? `; it uses ${sql.names.map((name) => `:${name}`).join(', ')}` : ''}`,
      );
    }
    const undefinedValues = sql.names.filter((name) => params[name] === undefined);
    if (undefinedValues.length > 0) {
      throw new Problem(
        'PG_INVALID_REQUEST',
        `params gives no value for ${undefinedValues.join(', ')}: give null for SQL's NULL`,
      );
    }
    return { sql, params };
  }

  private readSql(text: string): Sql {
    let sql = this.stepSql.get(text);
    if (sql === undefined) {
      try {
        sql = parseSql(text);
      } catch (error) {
        if (error instanceof SqlError) {
          const { line, column } = lineAndColumn(text, error.index);
          throw new Problem('PG_INVALID_QUERY', `${error.message}, at line ${line}, column ${column} of its SQL`);
        }
        throw error;
      }
      this.stepSql.set(text, sql);
    }
    return sql;
  }

  // Runs an operation, and tries it again as `retryCount` says when it failed
  // in a way that can't have changed anything.
  private async run(
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
  ): Promise<PostgresConnectorResponse> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.attempt(sql, params, label, named);
      } catch (error) {
        if (attempt > this.retryCount || !this.repeatable(error)) {
          throw error;
        }
        const server = serverError(error instanceof AttemptError ? error.cause : error);
        this.events.emit('call.retried', {
          ...label,
          attempt,
          ...(server !== undefined ? { sqlState: server.code } : {}),
          error: this.failure(error, false).message,
        });
        if (this.retryDelay > 0) {
          await sleep(this.retryDelay);
        }
      }
    }
  }

  // Whether an attempt failed in a way that can't have changed anything: a
  // connection that couldn't be had or was lost before the commit, which
  // ends the transaction, or a conflict Postgres rolled back.
  private repeatable(error: unknown): boolean {
    if (!(error instanceof AttemptError) || error.timedOut) {
      return false;
    }
    const server = serverError(error.cause);
    if (server !== undefined) {
      return (
        server.code === '40001' ||
        server.code === '40P01' ||
        (error.phase !== 'commit' && isConnectionState(server.code))
      );
    }
    if (error.cause instanceof Problem || error.cause instanceof UnsafeNumberError) {
      return false;
    }
    return error.phase !== 'commit' || this.readOnly;
  }

  // One attempt, in a client span of its own from its start, named for the
  // query it runs, `Query(@order-by-id)`, or else for the connector as the
  // script reaches it, `PostgresConnector(@db)` (OBS-011), so that the wait
  // for a connection is inside it, and a connection that can't be had fails
  // it. Its SQL is on it, since its values are always sent apart from it;
  // they aren't, unless the operator captures `calls`. A failure fails the
  // span with the connector's code for it, and Postgres's SQLSTATE, if
  // Postgres gave one.
  private async attempt(
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
  ): Promise<PostgresConnectorResponse> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.connected(sql, params, undefined);
    }
    const attributes: TelemetryAttributes = {
      'db.system.name': 'postgresql',
      'db.namespace': this.where.namespace,
      'db.operation.name': operationOf(sql),
      'server.address': this.where.address,
      'server.port': this.where.port,
      'tessere.query.id': 'query' in label ? label.query : undefined,
    };
    const block = named ?? this.connectorSpan();
    const span = this.telemetry.startSpan(block.name, {
      kind: 'client',
      attributes: {
        ...block.attributes,
        ...attributes,
        'db.query.text': sql.statements.map(({ text }) => text).join(';\n'),
        'db.operation.batch.size': sql.statements.length > 1 ? sql.statements.length : undefined,
      },
    });
    const captured = this.capturing(span, params);
    try {
      return await span.run(() => this.connected(sql, params, attributes));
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
  // of Postgres or its driver that it failed with, not of one of the
  // connector's own, nor of a timeout, whose message is the span's status.
  // No row is captured. Nothing is kept, nor any function made, unless the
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
        cause instanceof UnsafeNumberError;
      return {
        'tessere.error.causes': own ? undefined : errorCauses(error),
        ...parameterAttributes(params),
      };
    });
    return captured;
  }

  // What an attempt does: a connection from the pool, its statements in a
  // transaction of their own, and their result read and converted before
  // the commit. The wait for the connection is recorded on its own, and the
  // operation's duration from when it has one, so that a pool that is too
  // small shows as waiting rather than as a slow database (OBS-004). The
  // attributes of the attempt's span, for its duration, are undefined while
  // telemetry is off.
  private async connected(
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    attributes: TelemetryAttributes | undefined,
  ): Promise<PostgresConnectorResponse> {
    // One budget for the attempt: waiting for a connection, which the pool
    // bounds by the timeout too, and then running the statements.
    const deadline = performance.now() + this.timeout;
    let client: PoolClient;
    let release: (destroy: boolean) => void;
    const waiting = performance.now();
    try {
      ({ client, release } = await this.borrow());
    } catch (error) {
      throw new AttemptError('connect', /timeout/i.test(messageOf(error)), { cause: error });
    } finally {
      if (this.telemetry.enabled) {
        this.waits.record(since(waiting), { 'db.client.connection.pool.name': this.id });
      }
    }
    if (attributes === undefined) {
      return this.runOn(client, release, sql, params, deadline);
    }
    const start = performance.now();
    let failure: TelemetryAttributes = {};
    try {
      return await this.runOn(client, release, sql, params, deadline);
    } catch (error) {
      failure = this.failureAttributes(this.failure(error, false));
      throw error;
    } finally {
      this.durations.record(since(start), { ...attributes, ...failure, 'tessere.component.id': this.id });
    }
  }

  // The attributes of an attempt that failed: the connector's code for it,
  // and Postgres's SQLSTATE, if Postgres gave one.
  private failureAttributes(known: { code: PostgresErrorCode; fields: PostgresErrorFields }): TelemetryAttributes {
    return { 'error.type': known.code, 'db.response.status_code': known.fields.sqlState };
  }

  // The name and attributes of the connector's spans, as the script reaches
  // it, through a reference: `PostgresConnector(@db)`.
  private connectorSpan(): BlockSpan {
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.options.source });
    return this.named;
  }

  // The name and attributes of a query's span, as the script reaches it,
  // `Query(@order-by-id)`, built once for each query.
  private querySpan(query: PostgresQuery): BlockSpan {
    let named = this.queryNames.get(query);
    if (named === undefined) {
      named = blockSpan(QUERY_TYPE, query.getId(), { reference: true, source: query.getSource() });
      this.queryNames.set(query, named);
    }
    return named;
  }

  // The query of the connector's that a request runs, if it runs one.
  private declared(request: Record<string, unknown> | undefined): PostgresQuery | undefined {
    const query = request?.query;
    return query instanceof PostgresQuery && this.queries.includes(query) ? query : undefined;
  }

  // What an attempt does once it has a connection.
  private async runOn(
    client: PoolClient,
    release: (destroy: boolean) => void,
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    deadline: number,
  ): Promise<PostgresConnectorResponse> {
    let phase: Phase = 'connect';
    // Set by the timer, which the compiler doesn't follow.
    const state = { timedOut: false };
    // Dropping the connection ends whatever it runs, and its transaction.
    const timer = setTimeout(
      () => {
        state.timedOut = true;
        release(true);
      },
      Math.max(0, deadline - performance.now()),
    );
    const transaction = !(this.readOnly && sql.statements.length === 1);
    let begun = false;
    try {
      await this.setUp(client);
      const types: (readonly string[])[] = [];
      for (const statement of sql.statements) {
        types.push(await this.check(client, statement, sql));
      }
      phase = 'run';
      if (transaction) {
        await client.query('BEGIN');
        begun = true;
      }
      let last: PostgresConnectorResponse = { rows: [], rowCount: 0, row: null };
      for (const [index, statement] of sql.statements.entries()) {
        const statementTypes = types[index] ?? [];
        const values = statement.names.map((name, position) => toPostgres(params[name], statementTypes[position]));
        last = await this.execute(client, statement, values);
      }
      if (begun) {
        phase = 'commit';
        await client.query('COMMIT');
        begun = false;
      }
      clearTimeout(timer);
      release(false);
      return last;
    } catch (error) {
      clearTimeout(timer);
      // An error Postgres raised leaves the connection usable, once its
      // transaction is rolled back; anything else may have broken it.
      const usable =
        !state.timedOut &&
        (serverError(error) !== undefined || error instanceof Problem || error instanceof UnsafeNumberError);
      if (usable && begun) {
        await client.query('ROLLBACK').catch(() => undefined);
      }
      release(!usable);
      throw new AttemptError(phase, state.timedOut, { cause: error });
    }
  }

  // Runs one statement through a cursor, so that no more than `maxRows` rows
  // are read, and converts its rows.
  private async execute(
    client: PoolClient,
    statement: Statement,
    values: unknown[],
  ): Promise<PostgresConnectorResponse> {
    const cursor = client.query(new Cursor(statement.text, values, { rowMode: 'array', types: RAW_TYPES }));
    const { rows, result } = await read(cursor, this.maxRows + 1);
    await cursor.close();
    if (rows.length > this.maxRows) {
      throw new Problem('PG_TOO_MANY_ROWS', `it gave more than maxRows, ${this.maxRows} rows`);
    }
    const fields: readonly FieldDef[] = result.fields;
    const names = fields.map(({ name }) => name);
    const twice = names.find((name, index) => names.indexOf(name) !== index);
    if (twice !== undefined) {
      throw new Problem(
        'PG_INVALID_QUERY',
        `it gives two columns named '${twice}': give each a name of its own, as in ${twice} AS other_${twice}`,
      );
    }
    const converted: PostgresRow[] = rows.map((row) =>
      Object.fromEntries(
        fields.map(({ name, dataTypeID }, index) => {
          const text = row[index];
          return [name, typeof text === 'string' ? fromPostgres(dataTypeID, text, name) : null];
        }),
      ),
    );
    const rowCount = typeof result.rowCount === 'number' ? result.rowCount : converted.length;
    return { rows: converted, rowCount, row: converted[0] ?? null };
  }

  // A connection of the pool, and how to give it back, once. While it is
  // used, a connection that is lost emits an error, which would end the
  // process without a listener; the query it runs fails with it too. One
  // that is destroyed keeps the listener, for an error it emits as it ends.
  private async borrow(): Promise<{ client: PoolClient; release: (destroy: boolean) => void }> {
    const client = await this.pool.connect();
    const ignore = (): void => undefined;
    client.on('error', ignore);
    let released = false;
    return {
      client,
      release: (destroy) => {
        if (released) {
          return;
        }
        released = true;
        if (!destroy) {
          client.off('error', ignore);
        }
        client.release(destroy);
      },
    };
  }

  // A connection's session, set up the first time it is used: UTC, the
  // formats the connector reads, the timeout, and whether it may write.
  private async setUp(client: PoolClient): Promise<void> {
    if (this.ready.has(client)) {
      return;
    }
    const settings = [
      "SET TimeZone = 'UTC'",
      "SET DateStyle = 'ISO, YMD'",
      "SET bytea_output = 'hex'",
      `SET statement_timeout = ${this.timeout}`,
      ...(this.readOnly ? ['SET default_transaction_read_only = on'] : []),
    ];
    await client.query(settings.join('; '));
    this.ready.add(client);
  }

  // Has Postgres check a statement once, against the database as it is, and
  // gives the types it inferred for its parameters. A statement it refuses
  // is a problem of the query, named with where it is in its SQL.
  private async check(client: PoolClient, statement: Statement, sql: Sql): Promise<readonly string[]> {
    const known = this.checked.get(statement.text);
    if (known !== undefined) {
      return known;
    }
    let types: readonly string[];
    try {
      const results = (await client.query(
        `${CHECK_PREFIX}${statement.text}; SELECT parameter_types::text[] AS types FROM pg_prepared_statements WHERE name = '${CHECK}'; DEALLOCATE ${CHECK}`,
      )) as unknown as QueryResult[];
      const text = (results[1]?.rows[0] as { types?: unknown } | undefined)?.types;
      // The types of the parameters are a flat array without nulls.
      types = typeof text === 'string' ? (parseArray(text) as string[]) : [];
    } catch (error) {
      const server = serverError(error);
      if (server === undefined || isConnectionState(server.code)) {
        throw error;
      }
      const position = server.position === undefined ? undefined : Number(server.position) - 1 - CHECK_PREFIX.length;
      const where =
        position === undefined
          ? ''
          : (() => {
              const { line, column } = lineAndColumn(sql.source, originOf(statement, position));
              return `, at line ${line}, column ${column} of its SQL`;
            })();
      if (server.code === '42601' && position === statement.start) {
        throw new Problem(
          'PG_INVALID_QUERY',
          `it is not a statement the connector runs, which is a SELECT, INSERT, UPDATE, DELETE, MERGE or VALUES${where}`,
          fieldsOf(server),
        );
      }
      throw new Problem('PG_INVALID_QUERY', `${server.message}${where}`, fieldsOf(server));
    }
    this.checked.set(statement.text, types);
    return types;
  }

  private label(request: Record<string, unknown> | undefined): Label {
    if (request?.query instanceof PostgresQuery) {
      return { query: request.query.getId() };
    }
    return typeof request?.sql === 'string' ? { sql: shown(request.sql) } : {};
  }

  // The connector's code and message for an error, and the fields of
  // Postgres's own, if it raised it.
  private failure(
    error: unknown,
    final: boolean,
  ): { code: PostgresErrorCode; message: string; fields: PostgresErrorFields } {
    const attempt = error instanceof AttemptError ? error : undefined;
    const cause = attempt === undefined ? error : attempt.cause;
    if (attempt?.timedOut === true) {
      return {
        code: 'PG_TIMEOUT',
        message:
          attempt.phase === 'connect'
            ? `no connection could be had within ${this.timeout} milliseconds`
            : `it took longer than ${this.timeout} milliseconds`,
        fields: {},
      };
    }
    if (cause instanceof Problem) {
      return { code: cause.code, message: cause.message, fields: cause.fields };
    }
    if (cause instanceof UnsafeNumberError) {
      return { code: 'PG_UNSAFE_NUMBER', message: cause.message, fields: { column: cause.column } };
    }
    const server = serverError(cause);
    if (server !== undefined) {
      const { code, message } = classify(server);
      const conflict =
        final && code === 'PG_CONFLICT' && this.retryCount > 0 ? `, after ${this.retryCount + 1} attempts` : '';
      return { code, message: `${message}${conflict}`, fields: fieldsOf(server) };
    }
    if (attempt?.phase === 'commit') {
      return {
        code: 'PG_CONNECTION',
        message: `the connection was lost while the transaction was committed, so whether it was is not known: ${messageOf(cause)}`,
        fields: {},
      };
    }
    return { code: 'PG_CONNECTION', message: messageOf(cause), fields: {} };
  }

  // Reports an operation that failed, and gives the error to throw for it.
  private failed(label: Label, start: number, error: unknown): PostgresConnectorError {
    const { code, message, fields } = this.failure(error, true);
    const about =
      'query' in label ? `The query '${label.query}'` : 'sql' in label ? 'The SQL of the step' : 'The operation';
    const text =
      code === 'PG_INVALID_REQUEST'
        ? `The request to '${this.id}' is not valid: ${message}`
        : `${about} failed: ${message}`;
    this.events.emit('call.failed', {
      ...label,
      code,
      ...(fields.sqlState !== undefined ? { sqlState: fields.sqlState } : {}),
      error: text,
      duration: since(start),
    });
    const cause = error instanceof AttemptError ? error.cause : error;
    return new PostgresConnectorError(text, code, this.id, 'query' in label ? label.query : undefined, fields, {
      cause,
    });
  }

  private flag(field: 'readOnly' | 'verify', fallback: boolean): boolean {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'boolean') {
      throw new PostgresConnectorConfigError(`PostgresConnector ${field} must be true or false`, this.id, field, value);
    }
    return value;
  }

  private setting(
    field: 'port' | 'poolSize' | 'timeout' | 'maxRows' | 'retryCount' | 'retryDelay',
    fallback: number,
    minimum: number,
  ): number {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
      throw new PostgresConnectorConfigError(
        `PostgresConnector ${field} must be a whole number of ${minimum} or more`,
        this.id,
        field,
        value,
      );
    }
    return value;
  }
}
