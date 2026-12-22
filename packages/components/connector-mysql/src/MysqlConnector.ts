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
import mysql from 'mysql2';
import type { ConnectionOptions, FieldPacket, Pool, PoolConnection, PoolOptions, ResultSetHeader } from 'mysql2';
import { MysqlConnectorConfigError, MysqlConnectorError, Problem } from './Errors';
import type { MysqlErrorCode, MysqlErrorFields } from './Errors';
import { MysqlQuery } from './MysqlQuery';
import type { MysqlConnectorResponse, MysqlRow } from './Responses';
import { lineAndColumn, originOf, parseSql, SqlError } from './Sql';
import type { Sql, Statement } from './Sql';
import { fromMysql, toMysql, UnsafeNumberError } from './Values';

export const TYPE = 'MysqlConnector';

// The type of a connector's query, as the script writes it inside its connector.
const QUERY_TYPE = 'Query';

// The manifest's defaults.
const DEFAULT_PORT = 3306;
const DEFAULT_POOL_SIZE = 10;
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_MAX_ROWS = 1000;
const DEFAULT_APPLICATION_NAME = 'tessere';

// How much of a step's SQL its events give.
const SHOWN_SQL = 200;

// MySQL's number for a column of text, for a field the driver doesn't type.
const VAR_STRING = 253;

/** The events a MySQL connector emits. */
export type MysqlConnectorEvent =
  'queries.checked' | 'call.completed' | 'call.retried' | 'call.failed' | 'connection.lost';

/** How a connection is encrypted: not, without checking the server, or checking its certificate and name. */
export type MysqlSsl = 'disable' | 'require' | 'verify';

export type MysqlConnectorConfig = Config & {
  /** Where the database is, as `mysql://user:password@host:port/database`; or the parts below. */
  connectionString?: string;
  host?: string;
  /** 3306 if not given. */
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** `disable` if not given. */
  ssl?: MysqlSsl;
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
  /** Whether every query is checked by MySQL when the service starts. True if not given. */
  verify?: boolean;
  /** The name the connections give, as their `program_name`. `tessere` if not given. */
  applicationName?: string;
};

/** What a `MysqlConnector` may be made without. */
export type MysqlConnectorOptions = {
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * What a ConnectorStep asks of the connector, in its options: one of its
 * queries, or SQL of the step's own, and the values of its parameters, by
 * name.
 */
export type MysqlConnectorRequest = {
  query?: MysqlQuery;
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

// No connection of the pool was free in time.
class WaitTimeout extends Error {}

const REQUEST_KEYS: ReadonlySet<string> = new Set(['query', 'sql', 'params']);

// MySQL's numbers for errors, by what they mean to a step.
const CONSTRAINT = new Set([1022, 1048, 1062, 1169, 1216, 1217, 1364, 1451, 1452, 1557, 1586, 3819]);
const VALUE = new Set([1265, 1292, 1366, 1367, 1406, 1411, 1690, 3140, 3156]);
const CONFLICT = new Set([1205, 1213]);
const READ_ONLY = new Set([1290, 1792, 1836]);
const PERMISSION = new Set([1044, 1142, 1143, 1227, 1370]);
const CONNECTION = new Set([1040, 1045, 1049, 1053, 1129, 1130, 1203, 1226, 1927, 4031]);
const TIMEOUT = new Set([3024]);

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

// An error as a promise rejects with it: the error itself, which the driver
// gives, told by its shape, since its class may come from another realm.
function asError(error: unknown): Error {
  return typeof error === 'object' && error !== null ? (error as Error) : new Error(String(error));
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

// An error MySQL raised, told by its shape, since the driver's class may
// come from another realm.
type ServerError = { errno: number; sqlState: string; sqlMessage: string };

// Where the database is, as telemetry names it: its host, port and name,
// from the connection string or the parts, never with the credentials.
function whereOf(config: MysqlConnectorConfig): { address?: string; port?: number; namespace?: string } {
  if (typeof config.connectionString === 'string') {
    try {
      const url = new URL(config.connectionString);
      const namespace = decodeURIComponent(url.pathname.replace(/^\//, ''));
      return {
        ...(url.hostname === '' ? {} : { address: url.hostname }),
        port: url.port === '' ? 3306 : Number(url.port),
        ...(namespace === '' ? {} : { namespace }),
      };
    } catch {
      return {};
    }
  }
  return {
    ...(config.host === undefined ? {} : { address: config.host }),
    port: config.port ?? 3306,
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
  return /^\s*([A-Za-z]+)/.exec(first.text)?.[1]?.toUpperCase() ?? 'BATCH';
}

function serverError(error: unknown): ServerError | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const { errno, sqlMessage } = error as { errno?: unknown; sqlMessage?: unknown };
  return typeof errno === 'number' && typeof sqlMessage === 'string' ? (error as ServerError) : undefined;
}

// MySQL's message without the values it quotes, such as the one of a
// duplicate entry or of an integer that isn't one. Names it quotes, such as
// a column's or a key's, stay.
function redacted(message: string): string {
  return message.replace(/((?:entry|value:?|values:)\s*)'(?:[^'\\]|\\.|'')*'/gi, "$1'…'");
}

// The fields of a server's error that hold no data: the constraint, table
// and column its message names.
function fieldsOf(error: ServerError): MysqlErrorFields {
  const message = error.sqlMessage;
  const constraint =
    /for key '([^']+)'/.exec(message)?.[1] ??
    /CONSTRAINT `([^`]+)`/.exec(message)?.[1] ??
    /[Cc]heck constraint '([^']+)'/.exec(message)?.[1];
  const table = /\(`[^`]+`\.`([^`]+)`/.exec(message)?.[1];
  const column = /for column '([^']+)'/.exec(message)?.[1] ?? /^Column '([^']+)'/.exec(message)?.[1];
  return {
    errno: error.errno,
    ...(error.sqlState !== '' ? { sqlState: error.sqlState } : {}),
    ...(constraint !== undefined ? { constraint } : {}),
    ...(table !== undefined ? { table } : {}),
    ...(column !== undefined ? { column } : {}),
  };
}

// Whether the driver gave up signing in because MySQL asked for the password
// itself, rather than a hash of it, on a connection without TLS. MySQL 8 does
// so unless the user has signed in over TLS since the server started. The
// driver could encrypt the password with a key it asks the server for, but
// refuses to, since anyone on the network could answer with theirs.
function needsTls(error: unknown): boolean {
  return isRecord(error) && error.code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED';
}

// Whether the driver or the network gave an error, which then has a code,
// such as ECONNREFUSED or PROTOCOL_CONNECTION_LOST, or MySQL's number, rather
// than the driver failing in a way nobody foresaw, such as with a TypeError.
function isDriverError(error: unknown): boolean {
  return isRecord(error) && (typeof error.code === 'string' || typeof error.errno === 'number');
}

function isConnectionErrno(errno: number): boolean {
  return CONNECTION.has(errno);
}

// A server's error as the connector's code.
function codeOf(error: ServerError): MysqlErrorCode {
  const { errno, sqlState } = error;
  if (CONFLICT.has(errno)) {
    return 'MYSQL_CONFLICT';
  }
  if (READ_ONLY.has(errno)) {
    return 'MYSQL_READ_ONLY';
  }
  if (PERMISSION.has(errno)) {
    return 'MYSQL_PERMISSION';
  }
  if (isConnectionErrno(errno)) {
    return 'MYSQL_CONNECTION';
  }
  if (TIMEOUT.has(errno)) {
    return 'MYSQL_TIMEOUT';
  }
  if (CONSTRAINT.has(errno) || sqlState === '23000') {
    return 'MYSQL_CONSTRAINT';
  }
  if (VALUE.has(errno) || sqlState.startsWith('22')) {
    return 'MYSQL_INVALID_VALUE';
  }
  if (sqlState.startsWith('42') || sqlState.startsWith('21') || errno === 1064 || errno === 1295) {
    return 'MYSQL_INVALID_QUERY';
  }
  return 'MYSQL_ERROR';
}

// A step's SQL as events give it, cut short if it is long.
function shown(sql: string): string {
  const text = sql.trim();
  return text.length <= SHOWN_SQL ? text : `${text.slice(0, SHOWN_SQL - 1)}…`;
}

// Runs a statement that gives no rows, such as SET or COMMIT.
function run(connection: PoolConnection, sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    connection.query(sql, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

/**
 * Runs SQL against a MySQL database: the script type `MysqlConnector`. A
 * ConnectorStep names one of its queries, `query = @order-by-id`, or gives
 * SQL of its own, `sql = "..."`, and the values of the parameters by name,
 * `params = { id = ... }`. The SQL is fixed when the script is written, and
 * values are sent apart from it, so data can't change a statement. Only
 * statements that read and write rows are run, and each operation in a
 * transaction of its own, so a step that fails has changed nothing. Each
 * operation is reported as an event, without the value of a parameter or a
 * row.
 */
export class MysqlConnector implements IConnector<MysqlConnectorRequest, MysqlConnectorResponse> {
  private readonly pool: Pool;
  private readonly durations: IHistogram;
  private readonly waits: IHistogram;
  private readonly where: { address?: string; port?: number; namespace?: string };
  private readonly options: ConnectionOptions;
  private readonly queries: readonly MysqlQuery[];
  private readonly readOnly: boolean;
  private readonly timeout: number;
  private readonly maxRows: number;
  private readonly retryCount: number;
  private readonly retryDelay: number;
  private readonly verify: boolean;
  // The connections whose session is set up, and those a step uses.
  private readonly ready = new WeakSet<object>();
  private readonly busy = new WeakSet<object>();
  // The SQL that steps gave, read once.
  private readonly stepSql = new Map<string, Sql>();
  private closed = false;
  // The name and attributes of the connector's spans, and of each query's,
  // built the first time telemetry is on, and kept, since they are the same
  // for every call.
  private named: BlockSpan | undefined;
  private readonly queryNames = new Map<MysqlQuery, BlockSpan>();
  private readonly source: SourceLocation | undefined;

  /**
   * @param telemetry The connector's `$telemetry`: a client span for each
   *   attempt of an operation, inside a span of the call for one of its
   *   queries, and the durations of operations and of the waits for a
   *   connection (OBS-003, OBS-004, OBS-011). Undefined to record nothing.
   * @throws MysqlConnectorConfigError if the settings don't say where the
   *   database is, or say it twice, or a setting is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: MysqlConnectorConfig,
    queries: readonly MysqlQuery[] | undefined,
    private readonly events: IEventEmitter<MysqlConnectorEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    { source }: MysqlConnectorOptions = {},
  ) {
    this.source = source;
    this.where = whereOf(config);
    this.durations = telemetry.histogram('db.client.operation.duration', {
      description: 'Duration of database client operations',
      duration: true,
    });
    this.waits = telemetry.histogram('db.client.connection.wait_time', {
      description: 'The time it took to obtain an open connection from the pool',
      duration: true,
    });
    this.queries = queries ?? [];
    this.readOnly = this.flag('readOnly', false);
    this.verify = this.flag('verify', true);
    this.timeout = this.setting('timeout', DEFAULT_TIMEOUT, 1);
    this.maxRows = this.setting('maxRows', DEFAULT_MAX_ROWS, 1);
    this.retryCount = this.setting('retryCount', 0, 0);
    this.retryDelay = this.setting('retryDelay', 0, 0);
    this.options = this.connectionOptions();
    const pool: PoolOptions = {
      ...this.options,
      connectionLimit: this.setting('poolSize', DEFAULT_POOL_SIZE, 1),
      waitForConnections: true,
      queueLimit: 0,
      resetOnRelease: false,
    };
    this.pool = mysql.createPool(pool);
    // A connection of the pool emits an error when it is lost, which would
    // otherwise end the process; one that is idle is reported, and one a
    // step uses fails that step.
    this.pool.on('connection', (connection: PoolConnection) => {
      connection.on('error', (error: unknown) => {
        if (!this.busy.has(connection)) {
          this.events.emit('connection.lost', { error: messageOf(error) });
        }
      });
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

  getConfig(): MysqlConnectorConfig {
    return this.config;
  }

  /**
   * Has MySQL check every statement of every query when the service starts,
   * by preparing it, unless `verify` is false. A statement it refuses, or a
   * database that can't be reached, stops the service from starting.
   *
   * @throws MysqlConnectorError naming the query and where in its SQL.
   */
  async checkQueries(): Promise<void> {
    if (!this.verify || this.queries.length === 0) {
      return;
    }
    const start = performance.now();
    let borrowed: { connection: PoolConnection; release: (destroy: boolean) => void } | undefined;
    let label: Label = {};
    try {
      borrowed = await this.borrow(this.timeout);
      await this.setUp(borrowed.connection);
      for (const query of this.queries) {
        label = { query: query.getId() };
        for (const statement of query.sql.statements) {
          await this.prepare(borrowed.connection, statement, query.sql);
        }
      }
      borrowed.release(false);
    } catch (error) {
      borrowed?.release(true);
      // Nothing else would close the pool of a connector that wasn't built.
      await this.close().catch(() => undefined);
      const failure = this.failure(
        error instanceof WaitTimeout ? new AttemptError('connect', true, { cause: error }) : error,
        false,
      );
      // An error that is neither MySQL's nor the network's, which failure()
      // counts as a lost connection, doesn't mean that the database can't be
      // reached, nor that verify = false would help.
      const code = failure.code === 'MYSQL_CONNECTION' && !isDriverError(error) ? 'MYSQL_ERROR' : failure.code;
      const one = 'query' in label;
      const about = one ? `the query '${label.query}'` : 'its queries';
      // Without the check, a user that needs TLS would fail each step instead.
      const message = needsTls(error)
        ? `MysqlConnector '${this.id}' can't check ${about}: ${failure.message}`
        : code === 'MYSQL_CONNECTION' || code === 'MYSQL_TIMEOUT'
          ? `MysqlConnector '${this.id}' can't check ${about}, since the database can't be reached: ${failure.message}. With verify = false, the service starts without checking them`
          : code === 'MYSQL_INVALID_QUERY'
            ? `MysqlConnector '${this.id}': ${about} ${one ? 'is' : 'are'} not valid: ${failure.message}`
            : code === 'MYSQL_ERROR'
              ? `MysqlConnector '${this.id}': the check of ${about} failed unexpectedly: ${failure.message}`
              : `MysqlConnector '${this.id}' can't check ${about}: ${failure.message}`;
      throw new MysqlConnectorError(
        message,
        code,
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
   * @throws MysqlConnectorError if the request is not valid, or the
   *   operation fails.
   */
  async do(request: MysqlConnectorRequest): Promise<MysqlConnectorResponse> {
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
  ): Promise<MysqlConnectorResponse> {
    const start = performance.now();
    const label = this.label(raw);
    try {
      const { sql, params } = this.parse(raw);
      const response = await this.attempts(sql, params, label, named);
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
    await new Promise<void>((resolve, reject) => {
      this.pool.end((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }

  // The options of every connection: where the database is, and how values
  // are read. The driver reads big numbers, decimals, dates and JSON as
  // text, which the connector converts itself; it tells the server it sends
  // no file the server asks for (LOCAL_FILES), which it would refuse anyway
  // without a way to read one; and it runs one statement at a time.
  private connectionOptions(): ConnectionOptions {
    const { connectionString, host, database, user, password } = this.config;
    const parts = { host, database, user, password };
    const given = Object.entries(parts).filter(([, value]) => value !== undefined);
    if (connectionString !== undefined && given.length > 0) {
      throw new MysqlConnectorConfigError(
        `MysqlConnector '${this.id}' takes a connectionString or its parts, not both: ${given.map(([name]) => name).join(', ')}`,
        this.id,
        given[0]?.[0] ?? 'connectionString',
        given[0]?.[1],
      );
    }
    if (connectionString === undefined && host === undefined) {
      throw new MysqlConnectorConfigError(
        `MysqlConnector '${this.id}' needs a connectionString, or a host`,
        this.id,
        'host',
        undefined,
      );
    }
    const where =
      connectionString !== undefined
        ? this.parseConnectionString(connectionString)
        : {
            ...(host !== undefined ? { host } : {}),
            port: this.setting('port', DEFAULT_PORT, 1),
            ...(database !== undefined ? { database } : {}),
            ...(user !== undefined ? { user } : {}),
            ...(password !== undefined ? { password } : {}),
          };
    return {
      ...where,
      ...this.ssl(),
      connectTimeout: this.timeout,
      charset: 'utf8mb4',
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
      dateStrings: true,
      jsonStrings: true,
      timezone: 'Z',
      multipleStatements: false,
      namedPlaceholders: false,
      flags: ['-LOCAL_FILES'],
      maxPreparedStatements: 256,
      connectAttributes: { program_name: this.config.applicationName ?? DEFAULT_APPLICATION_NAME },
    };
  }

  // A connection string, `mysql://user:password@host:port/database`. Its
  // query string could set any option of the driver, such as running several
  // statements at once, so it is refused: the connector's own settings say
  // the rest.
  private parseConnectionString(text: string): ConnectionOptions {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new MysqlConnectorConfigError(
        `MysqlConnector '${this.id}' connectionString must be a URL, as mysql://user:password@host:3306/database`,
        this.id,
        'connectionString',
        '(connection string)',
      );
    }
    if (url.protocol !== 'mysql:' || url.search !== '') {
      throw new MysqlConnectorConfigError(
        `MysqlConnector '${this.id}' connectionString must be mysql://user:password@host:3306/database, without settings after ?: give them as the connector's own, such as ssl`,
        this.id,
        'connectionString',
        '(connection string)',
      );
    }
    const database = decodeURIComponent(url.pathname.slice(1));
    return {
      host: decodeURIComponent(url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname),
      port: url.port === '' ? DEFAULT_PORT : Number(url.port),
      ...(url.username !== '' ? { user: decodeURIComponent(url.username) } : {}),
      ...(url.password !== '' ? { password: decodeURIComponent(url.password) } : {}),
      ...(database !== '' ? { database } : {}),
    };
  }

  private ssl(): Pick<ConnectionOptions, 'ssl'> {
    const { ssl, sslCa } = this.config;
    if (ssl !== undefined && !['disable', 'require', 'verify'].includes(ssl)) {
      throw new MysqlConnectorConfigError(
        `MysqlConnector '${this.id}' ssl must be one of disable, require, verify`,
        this.id,
        'ssl',
        ssl,
      );
    }
    if (sslCa !== undefined && ssl !== 'verify') {
      throw new MysqlConnectorConfigError(
        `MysqlConnector '${this.id}' sslCa is used only with ssl = "verify"`,
        this.id,
        'sslCa',
        '(certificate)',
      );
    }
    switch (ssl ?? 'disable') {
      case 'disable':
        return {};
      case 'require':
        return { ssl: { rejectUnauthorized: false } };
      case 'verify':
        return { ssl: { rejectUnauthorized: true, ...(sslCa !== undefined ? { ca: sslCa } : {}) } };
    }
  }

  // Checks a request, and reads its SQL, once for each text a step gives.
  private parse(request: Record<string, unknown> | undefined): { sql: Sql; params: Readonly<Record<string, unknown>> } {
    if (request === undefined) {
      throw new Problem('MYSQL_INVALID_REQUEST', 'it must give a query or sql, and the params of its SQL');
    }
    const unknown = Object.keys(request).filter((key) => !REQUEST_KEYS.has(key));
    if (unknown.length > 0) {
      throw new Problem(
        'MYSQL_INVALID_REQUEST',
        `it takes no ${unknown.map((key) => `'${key}'`).join(', ')}; it takes query, sql and params`,
      );
    }
    const { query, sql: text, params = {} } = request;
    if ((query === undefined) === (text === undefined)) {
      throw new Problem('MYSQL_INVALID_REQUEST', 'it must give a query or sql, and only one of them');
    }
    let sql: Sql;
    if (query !== undefined) {
      if (!(query instanceof MysqlQuery) || !this.queries.includes(query)) {
        throw new Problem('MYSQL_INVALID_REQUEST', `its query is not one of the queries of '${this.id}'`);
      }
      sql = query.sql;
    } else {
      if (typeof text !== 'string' || text.trim() === '') {
        throw new Problem('MYSQL_INVALID_REQUEST', 'its sql must be a statement');
      }
      sql = this.readSql(text);
    }
    if (!isRecord(params)) {
      throw new Problem('MYSQL_INVALID_REQUEST', 'its params must be an object of values by name');
    }
    const missing = sql.names.filter((name) => !Object.hasOwn(params, name));
    if (missing.length > 0) {
      throw new Problem(
        'MYSQL_INVALID_REQUEST',
        `its SQL uses ${missing.map((name) => `:${name}`).join(', ')}, which params doesn't give`,
      );
    }
    const extra = Object.keys(params).filter((name) => !sql.names.includes(name));
    if (extra.length > 0) {
      throw new Problem(
        'MYSQL_INVALID_REQUEST',
        `params gives ${extra.join(', ')}, which its SQL doesn't use${sql.names.length > 0 ? `; it uses ${sql.names.map((name) => `:${name}`).join(', ')}` : ''}`,
      );
    }
    const undefinedValues = sql.names.filter((name) => params[name] === undefined);
    if (undefinedValues.length > 0) {
      throw new Problem(
        'MYSQL_INVALID_REQUEST',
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
          throw new Problem('MYSQL_INVALID_QUERY', `${error.message}, at line ${line}, column ${column} of its SQL`);
        }
        throw error;
      }
      this.stepSql.set(text, sql);
    }
    return sql;
  }

  // Runs an operation, and tries it again as `retryCount` says when it failed
  // in a way that can't have changed anything.
  private async attempts(
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
  ): Promise<MysqlConnectorResponse> {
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
          ...(server !== undefined ? { errno: server.errno } : {}),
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
  // ends the transaction, or a conflict whose transaction was rolled back.
  private repeatable(error: unknown): boolean {
    if (!(error instanceof AttemptError) || error.timedOut) {
      return false;
    }
    const server = serverError(error.cause);
    if (server !== undefined) {
      return CONFLICT.has(server.errno) || (error.phase !== 'commit' && isConnectionErrno(server.errno));
    }
    if (error.cause instanceof Problem || error.cause instanceof UnsafeNumberError) {
      return false;
    }
    return error.phase !== 'commit' || this.readOnly;
  }

  // One attempt, in a client span of its own from its start, named for the
  // query it runs, `Query(@order-by-id)`, or else for the connector as the
  // script reaches it, `MysqlConnector(@db)` (OBS-011), so that the wait for
  // a connection is inside it, and a connection that can't be had fails it.
  // Its SQL is on it, since its values are always sent apart from it; they
  // aren't, unless the operator captures `calls`. A failure fails the span with the connector's code for it,
  // and MySQL's error number, if MySQL gave one.
  private async attempt(
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    label: Label,
    named: BlockSpan | undefined,
  ): Promise<MysqlConnectorResponse> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.connected(sql, params, undefined);
    }
    const attributes: TelemetryAttributes = {
      'db.system.name': 'mysql',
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
  // of MySQL or its driver that it failed with, not of one of the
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
  ): Promise<MysqlConnectorResponse> {
    // One budget for the attempt: waiting for a connection, which the pool
    // doesn't bound, and then running the statements.
    const deadline = performance.now() + this.timeout;
    let connection: PoolConnection;
    let release: (destroy: boolean) => void;
    const waiting = performance.now();
    try {
      ({ connection, release } = await this.borrow(this.timeout));
    } catch (error) {
      throw new AttemptError('connect', error instanceof WaitTimeout || messageOf(error).includes('ETIMEDOUT'), {
        cause: error,
      });
    } finally {
      if (this.telemetry.enabled) {
        this.waits.record(since(waiting), { 'db.client.connection.pool.name': this.id });
      }
    }
    if (attributes === undefined) {
      return this.runOn(connection, release, sql, params, deadline);
    }
    const start = performance.now();
    let failure: TelemetryAttributes = {};
    try {
      return await this.runOn(connection, release, sql, params, deadline);
    } catch (error) {
      failure = this.failureAttributes(this.failure(error, false));
      throw error;
    } finally {
      this.durations.record(since(start), { ...attributes, ...failure, 'tessere.component.id': this.id });
    }
  }

  // The attributes of an attempt that failed: the connector's code for it,
  // and MySQL's error number, if MySQL gave one.
  private failureAttributes(known: { code: MysqlErrorCode; fields: MysqlErrorFields }): TelemetryAttributes {
    const { errno } = known.fields;
    return { 'error.type': known.code, 'db.response.status_code': errno === undefined ? undefined : String(errno) };
  }

  // The name and attributes of the connector's spans, as the script reaches
  // it, through a reference: `MysqlConnector(@db)`.
  private connectorSpan(): BlockSpan {
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.source });
    return this.named;
  }

  // The name and attributes of a query's span, as the script reaches it,
  // `Query(@order-by-id)`, built once for each query.
  private querySpan(query: MysqlQuery): BlockSpan {
    let named = this.queryNames.get(query);
    if (named === undefined) {
      named = blockSpan(QUERY_TYPE, query.getId(), { reference: true, source: query.getSource() });
      this.queryNames.set(query, named);
    }
    return named;
  }

  // The query of the connector's that a request runs, if it runs one.
  private declared(request: Record<string, unknown> | undefined): MysqlQuery | undefined {
    const query = request?.query;
    return query instanceof MysqlQuery && this.queries.includes(query) ? query : undefined;
  }

  // What an attempt does once it has a connection.
  private async runOn(
    connection: PoolConnection,
    release: (destroy: boolean) => void,
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    deadline: number,
  ): Promise<MysqlConnectorResponse> {
    // Where the attempt is, and whether it timed out, which the timer and
    // the statements share.
    const state: { phase: Phase; timedOut: boolean } = { phase: 'connect', timedOut: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The driver doesn't fail what a connection runs when the connection is
    // dropped on purpose, so the attempt ends when its time is up, whatever
    // the statements do. MySQL keeps running a statement whose connection is
    // dropped, so it is stopped first, from a connection of its own.
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => {
          state.timedOut = true;
          this.kill(connection.threadId);
          release(true);
          reject(new AttemptError(state.phase, true, { cause: new Error('The attempt took too long') }));
        },
        Math.max(0, deadline - performance.now()),
      );
    });
    const statements = this.statements(connection, release, sql, params, state);
    // What the statements do after the attempt timed out goes nowhere.
    statements.catch(() => undefined);
    try {
      return await Promise.race([statements, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  // The statements of an attempt, in a transaction of their own, and their
  // result read and converted before the commit. The connection is given
  // back, or dropped when it may be broken.
  private async statements(
    connection: PoolConnection,
    release: (destroy: boolean) => void,
    sql: Sql,
    params: Readonly<Record<string, unknown>>,
    state: { phase: Phase; timedOut: boolean },
  ): Promise<MysqlConnectorResponse> {
    const transaction = !(this.readOnly && sql.statements.length === 1);
    let begun = false;
    try {
      await this.setUp(connection);
      state.phase = 'run';
      if (transaction) {
        await run(connection, 'START TRANSACTION');
        begun = true;
      }
      let last: MysqlConnectorResponse = { rows: [], rowCount: 0, row: null, insertId: null };
      for (const statement of sql.statements) {
        const values = statement.names.map((name) => toMysql(params[name]));
        last = await this.execute(connection, statement, values, sql);
      }
      if (begun) {
        state.phase = 'commit';
        await run(connection, 'COMMIT');
        begun = false;
      }
      release(false);
      return last;
    } catch (error) {
      // An error MySQL raised leaves the connection usable, once its
      // transaction is rolled back, and so do the connector's own, unless a
      // result is still arriving; anything else may have broken it.
      const server = serverError(error);
      const usable =
        !state.timedOut &&
        ((server !== undefined && !isConnectionErrno(server.errno)) ||
          (error instanceof Problem && !error.drop) ||
          error instanceof UnsafeNumberError);
      if (usable && begun) {
        await run(connection, 'ROLLBACK').catch(() => undefined);
      }
      release(!usable);
      throw new AttemptError(state.phase, state.timedOut, { cause: error });
    }
  }

  // A connection of the pool, within `wait` milliseconds, and how to give it
  // back, once. The pool waits for a free connection without a limit, so the
  // wait is bounded here; a connection that comes later goes back at once.
  private borrow(wait: number): Promise<{ connection: PoolConnection; release: (destroy: boolean) => void }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new WaitTimeout('no connection was free in time'));
      }, wait);
      this.pool.getConnection((error, connection) => {
        if (settled) {
          if (!error) {
            connection.release();
          }
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (error) {
          reject(error);
          return;
        }
        this.busy.add(connection);
        let released = false;
        resolve({
          connection,
          release: (destroy) => {
            if (released) {
              return;
            }
            released = true;
            this.busy.delete(connection);
            if (destroy) {
              connection.destroy();
            } else {
              connection.release();
            }
          },
        });
      });
    });
  }

  // Stops the statement a connection runs, from a connection of its own,
  // without waiting. A user may stop its own statements.
  private kill(threadId: number | null): void {
    if (threadId === null) {
      return;
    }
    const killer = mysql.createConnection(this.options);
    killer.on('error', () => undefined);
    killer.query(`KILL QUERY ${String(Math.trunc(threadId))}`, () => {
      killer.destroy();
    });
  }

  // Runs one statement, reads at most `maxRows` rows of what it gives, and
  // converts them. A result with more drops the connection, rather than
  // read the rest.
  private execute(
    connection: PoolConnection,
    statement: Statement,
    values: unknown[],
    sql: Sql,
  ): Promise<MysqlConnectorResponse> {
    return new Promise((resolve, reject) => {
      let fields: FieldPacket[] | undefined;
      let header: ResultSetHeader | undefined;
      const rows: unknown[][] = [];
      let done = false;
      // The driver tells only the connection, not the statement it runs,
      // that the connection was lost.
      const lost = (error: unknown): void => {
        fail(error);
      };
      const fail = (error: unknown): void => {
        if (!done) {
          done = true;
          connection.off('error', lost);
          reject(this.located(error, statement, sql));
        }
      };
      connection.on('error', lost);
      const command = connection.execute({ sql: statement.text, values, rowsAsArray: true });
      command.on('fields', (received: FieldPacket[] | undefined) => {
        fields = received;
      });
      command.on('result', (result: unknown) => {
        if (done) {
          return;
        }
        if (fields === undefined) {
          header = result as ResultSetHeader;
          return;
        }
        rows.push(result as unknown[]);
        if (rows.length > this.maxRows) {
          fail(new Problem('MYSQL_TOO_MANY_ROWS', `it gave more than maxRows, ${this.maxRows} rows`, {}, true));
        }
      });
      command.on('error', fail);
      command.on('end', () => {
        if (done) {
          return;
        }
        done = true;
        connection.off('error', lost);
        try {
          resolve(this.response(fields, rows, header));
        } catch (error) {
          reject(asError(error));
        }
      });
    });
  }

  private response(
    fields: FieldPacket[] | undefined,
    rows: unknown[][],
    header: ResultSetHeader | undefined,
  ): MysqlConnectorResponse {
    if (fields === undefined) {
      const affected = header?.affectedRows ?? 0;
      const inserted = header?.insertId ?? 0;
      const insertId = String(inserted) === '0' ? null : fromMysql(8, inserted, 'insertId');
      return {
        rows: [],
        rowCount: Number(fromMysql(8, affected, 'rowCount')),
        row: null,
        insertId: insertId as number | null,
      };
    }
    const names = fields.map(({ name }) => name);
    const twice = names.find((name, index) => names.indexOf(name) !== index);
    if (twice !== undefined) {
      throw new Problem(
        'MYSQL_INVALID_QUERY',
        `it gives two columns named '${twice}': give each a name of its own, as in ${twice} AS other_${twice}`,
      );
    }
    const converted: MysqlRow[] = rows.map((row) =>
      Object.fromEntries(
        fields.map((field, index) => [
          field.name,
          fromMysql(field.columnType ?? field.type ?? VAR_STRING, row[index], field.name),
        ]),
      ),
    );
    return { rows: converted, rowCount: converted.length, row: converted[0] ?? null, insertId: null };
  }

  // A connection's session, set up the first time it is used: utf8mb4 with
  // the server's own collation for it, UTC, the timeout, which MySQL applies
  // to a SELECT, and whether it may write. The driver connects with
  // utf8mb4_general_ci, while MySQL 8's tables have utf8mb4_0900_ai_ci, so a
  // text of the session's, such as one of JSON_TABLE, couldn't be compared
  // with a column. SET NAMES without COLLATE takes each server's default:
  // 0900_ai_ci on MySQL 8, general_ci on MySQL 5.7.
  private async setUp(connection: PoolConnection): Promise<void> {
    if (this.ready.has(connection)) {
      return;
    }
    await run(connection, `SET NAMES utf8mb4, time_zone = '+00:00', max_execution_time = ${String(this.timeout)}`);
    if (this.readOnly) {
      await run(connection, 'SET SESSION TRANSACTION READ ONLY');
    }
    this.ready.add(connection);
  }

  // Has MySQL prepare a statement, which reads it and finds every table and
  // column it names, without running it, and forgets it again.
  private prepare(connection: PoolConnection, statement: Statement, sql: Sql): Promise<void> {
    return new Promise((resolve, reject) => {
      connection.prepare(statement.text, (error, prepared) => {
        if (error) {
          reject(this.located(error, statement, sql));
          return;
        }
        prepared.close();
        resolve();
      });
    });
  }

  // An error MySQL raised about a statement's SQL, as a problem of the query,
  // with the line of its SQL that MySQL points at, if it does.
  private located(error: unknown, statement: Statement, sql: Sql): Error {
    const server = serverError(error);
    if (server === undefined || codeOf(server) !== 'MYSQL_INVALID_QUERY') {
      return asError(error);
    }
    const line = /at line (\d+)$/.exec(server.sqlMessage)?.[1];
    let where = '';
    if (line !== undefined) {
      const lines = statement.text.split('\n');
      const index = lines.slice(0, Number(line) - 1).reduce((sum, text) => sum + text.length + 1, 0);
      where = `, at line ${String(lineAndColumn(sql.source, originOf(statement, index)).line)} of its SQL`;
    }
    return new Problem(
      'MYSQL_INVALID_QUERY',
      `${server.sqlMessage.replace(/ at line \d+$/, '')}${where}`,
      fieldsOf(server),
    );
  }

  private label(request: Record<string, unknown> | undefined): Label {
    if (request?.query instanceof MysqlQuery) {
      return { query: request.query.getId() };
    }
    return typeof request?.sql === 'string' ? { sql: shown(request.sql) } : {};
  }

  // The connector's code and message for an error, and the fields of MySQL's
  // own, if it raised it.
  private failure(error: unknown, final: boolean): { code: MysqlErrorCode; message: string; fields: MysqlErrorFields } {
    const attempt = error instanceof AttemptError ? error : undefined;
    const cause = attempt === undefined ? error : attempt.cause;
    if (attempt?.timedOut === true) {
      return {
        code: 'MYSQL_TIMEOUT',
        message:
          attempt.phase === 'connect'
            ? `no connection could be had within ${String(this.timeout)} milliseconds`
            : `it took longer than ${String(this.timeout)} milliseconds`,
        fields: {},
      };
    }
    if (cause instanceof Problem) {
      return { code: cause.code, message: cause.message, fields: cause.fields };
    }
    if (cause instanceof UnsafeNumberError) {
      return { code: 'MYSQL_UNSAFE_NUMBER', message: cause.message, fields: { column: cause.column } };
    }
    if (needsTls(cause)) {
      return {
        code: 'MYSQL_CONNECTION',
        message: `MySQL takes this user's password only over TLS, so set ssl = "require", or "verify", in the connector's Config`,
        fields: {},
      };
    }
    const server = serverError(cause);
    if (server !== undefined) {
      const code = codeOf(server);
      const message =
        code === 'MYSQL_TIMEOUT'
          ? 'it took longer than its timeout, and MySQL stopped it'
          : `${redacted(server.sqlMessage)}${final && code === 'MYSQL_CONFLICT' && this.retryCount > 0 ? `, after ${String(this.retryCount + 1)} attempts` : ''}`;
      return { code, message, fields: fieldsOf(server) };
    }
    if (attempt?.phase === 'commit') {
      return {
        code: 'MYSQL_CONNECTION',
        message: `the connection was lost while the transaction was committed, so whether it was is not known: ${messageOf(cause)}`,
        fields: {},
      };
    }
    return { code: 'MYSQL_CONNECTION', message: messageOf(cause), fields: {} };
  }

  // Reports an operation that failed, and gives the error to throw for it.
  private failed(label: Label, start: number, error: unknown): MysqlConnectorError {
    const { code, message, fields } = this.failure(error, true);
    const about =
      'query' in label ? `The query '${label.query}'` : 'sql' in label ? 'The SQL of the step' : 'The operation';
    const text =
      code === 'MYSQL_INVALID_REQUEST'
        ? `The request to '${this.id}' is not valid: ${message}`
        : `${about} failed: ${message}`;
    this.events.emit('call.failed', {
      ...label,
      code,
      ...(fields.errno !== undefined ? { errno: fields.errno } : {}),
      error: text,
      duration: since(start),
    });
    const cause = error instanceof AttemptError ? error.cause : error;
    return new MysqlConnectorError(text, code, this.id, 'query' in label ? label.query : undefined, fields, {
      cause,
    });
  }

  private flag(field: 'readOnly' | 'verify', fallback: boolean): boolean {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'boolean') {
      throw new MysqlConnectorConfigError(`MysqlConnector ${field} must be true or false`, this.id, field, value);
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
      throw new MysqlConnectorConfigError(
        `MysqlConnector ${field} must be a whole number of ${String(minimum)} or more`,
        this.id,
        field,
        value,
      );
    }
    return value;
  }
}
