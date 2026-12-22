import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IEventEmitter, LogInput, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';

// The connector's behavior around the driver, with a stand-in for mysql2
// that behaves as the driver does: a pool of connections whose `execute`
// emits `fields`, a `result` for each row or the header of a write, and
// `end`, or `error`; a connection that is lost emits `error` itself, and
// tells the statement it runs nothing. What each statement gives is the
// test's `server`. Driver.test.ts runs the connector with the real driver,
// against a stand-in for MySQL's server.

type Field = { name: string; columnType: number };
type Reply =
  | { fields: Field[]; rows: unknown[][] }
  | { header: { affectedRows: number | string; insertId: number | string } }
  | { error: unknown }
  | { lost: unknown }
  | { never: true };

type Server = {
  // Everything the connections ran: queries, and the SQL they executed.
  log: string[];
  executed: { sql: string; values: unknown[] }[];
  prepared: string[];
  unprepared: string[];
  killed: string[];
  reply: (sql: string, values: unknown[]) => Reply;
  // An error for a query, such as one for COMMIT.
  queryError: (sql: string) => unknown;
  prepareError: (sql: string) => unknown;
  connectError: () => unknown;
  // Whether getConnection never answers.
  hold: boolean;
  nextThread: number;
};

let server: Server;

function newServer(): Server {
  return {
    log: [],
    executed: [],
    prepared: [],
    unprepared: [],
    killed: [],
    reply: () => ({ fields: [], rows: [] }),
    queryError: () => undefined,
    prepareError: () => undefined,
    connectError: () => undefined,
    hold: false,
    nextThread: 1,
  };
}

class FakeConnection extends EventEmitter {
  readonly threadId: number;
  destroyed = false;
  released = 0;

  constructor(private readonly pool: FakePool) {
    super();
    this.threadId = server.nextThread++;
  }

  query(sql: string, callback: (error: unknown) => void): void {
    server.log.push(sql);
    const error = server.queryError(sql);
    setImmediate(() => {
      callback(error ?? null);
    });
  }

  execute(options: { sql: string; values: unknown[]; rowsAsArray: boolean }): EventEmitter {
    const command = new EventEmitter();
    server.log.push(options.sql);
    server.executed.push({ sql: options.sql, values: options.values });
    const reply = server.reply(options.sql, options.values);
    setImmediate(() => {
      if ('never' in reply) {
        return;
      }
      if ('lost' in reply) {
        this.emit('error', reply.lost);
        return;
      }
      if ('error' in reply) {
        command.emit('error', reply.error);
        command.emit('end');
      } else if ('header' in reply) {
        command.emit('fields', undefined);
        command.emit('result', reply.header);
        command.emit('end');
      } else {
        command.emit('fields', reply.fields);
        for (const row of reply.rows) {
          command.emit('result', row);
        }
        command.emit('end');
      }
    });
    return command;
  }

  prepare(sql: string, callback: (error: unknown, statement?: { close(): void }) => void): void {
    server.prepared.push(sql);
    const error = server.prepareError(sql);
    setImmediate(() => {
      if (error !== undefined) {
        callback(error);
        return;
      }
      callback(null, {
        close: () => {
          server.unprepared.push(sql);
        },
      });
    });
  }

  release(): void {
    this.released += 1;
    this.pool.free.push(this);
  }

  destroy(): void {
    this.destroyed = true;
  }
}

class FakePool extends EventEmitter {
  readonly free: FakeConnection[] = [];
  readonly all: FakeConnection[] = [];
  ended = 0;
  // A connection asked for while the server held them, given later.
  late: ((error: unknown, connection: FakeConnection) => void) | undefined;

  constructor(readonly options: Record<string, unknown>) {
    super();
    pools.push(this);
  }

  getConnection(callback: (error: unknown, connection: FakeConnection) => void): void {
    if (server.hold) {
      this.late = callback;
      return;
    }
    const error = server.connectError();
    if (error !== undefined) {
      setImmediate(() => {
        callback(error, undefined as unknown as FakeConnection);
      });
      return;
    }
    const connection = this.free.pop() ?? this.create();
    setImmediate(() => {
      callback(null, connection);
    });
  }

  create(): FakeConnection {
    const connection = new FakeConnection(this);
    this.all.push(connection);
    this.emit('connection', connection);
    return connection;
  }

  end(callback: (error: unknown) => void): void {
    this.ended += 1;
    setImmediate(() => {
      callback(null);
    });
  }
}

// The connection that stops a statement that runs too long.
class FakeKiller extends EventEmitter {
  constructor(readonly options: Record<string, unknown>) {
    super();
  }
  query(sql: string, callback: () => void): void {
    server.killed.push(sql);
    setImmediate(callback);
  }
  destroy(): void {
    // Nothing to end.
  }
}

const pools: FakePool[] = [];

jest.unstable_mockModule('mysql2', () => ({
  default: {
    createPool: (options: Record<string, unknown>) => new FakePool(options),
    createConnection: (options: Record<string, unknown>) => new FakeKiller(options),
  },
}));

const { MysqlConnector } = await import('./MysqlConnector');
const { MysqlQuery } = await import('./MysqlQuery');
const { MysqlConnectorConfigError, MysqlConnectorError } = await import('./Errors');
type Connector = InstanceType<typeof MysqlConnector>;
type ConnectorConfig = ConstructorParameters<typeof MysqlConnector>[2];

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }

  named(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

const where = { host: 'db', port: 3306, user: 'shop', password: 'secret', database: 'shop' };

function connectorOf(config: Partial<ConnectorConfig> = {}, queries: InstanceType<typeof MysqlQuery>[] = []) {
  const events = new Events();
  const connector = new MysqlConnector('shop', 'The shop', { ...where, ...config }, queries, events);
  const pool = pools.at(-1);
  if (pool === undefined) {
    throw new Error('No pool was created');
  }
  return { connector, events, pool };
}

async function failure(connector: Connector, request: unknown): Promise<InstanceType<typeof MysqlConnectorError>> {
  try {
    await connector.do(request as Parameters<Connector['do']>[0]);
  } catch (error) {
    if (error instanceof MysqlConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('The request did not fail');
}

function serverError(errno: number, sqlState: string, sqlMessage: string): Record<string, unknown> {
  return { errno, sqlState, sqlMessage, message: sqlMessage, code: `ER_${String(errno)}` };
}

// Matchers for a message, as the types of toMatchObject take them.
const containing = (text: string): string => expect.stringContaining(text) as unknown as string;
const matching = (pattern: RegExp): string => expect.stringMatching(pattern) as unknown as string;

const byId = () => new MysqlQuery('order-by-id', 'One order', 'SELECT id, status, total FROM orders WHERE id = :id');

const orderFields: Field[] = [
  { name: 'id', columnType: 3 },
  { name: 'status', columnType: 253 },
  { name: 'total', columnType: 246 },
];

beforeEach(() => {
  server = newServer();
});

describe('MysqlConnector.do', () => {
  it('runs one of its queries in a transaction, and gives the rows, their count and the first', async () => {
    const query = byId();
    server.reply = () => ({ fields: orderFields, rows: [[1, 'open', '12.50']] });
    const { connector, events } = connectorOf({}, [query]);
    await expect(connector.do({ query, params: { id: 1 } })).resolves.toEqual({
      rows: [{ id: 1, status: 'open', total: 12.5 }],
      rowCount: 1,
      row: { id: 1, status: 'open', total: 12.5 },
      insertId: null,
    });
    expect(server.executed).toEqual([{ sql: 'SELECT id, status, total FROM orders WHERE id = ?', values: [1] }]);
    expect(server.log).toEqual([
      "SET NAMES utf8mb4, time_zone = '+00:00', max_execution_time = 30000",
      'START TRANSACTION',
      'SELECT id, status, total FROM orders WHERE id = ?',
      'COMMIT',
    ]);
    expect(events.named('call.completed')[0]).toMatchObject({ query: 'order-by-id', statements: 1, rowCount: 1 });
  });

  it('gives null for a lookup that finds nothing, and sets up each connection once', async () => {
    const query = byId();
    server.reply = () => ({ fields: orderFields, rows: [] });
    const { connector } = connectorOf({}, [query]);
    await expect(connector.do({ query, params: { id: 9 } })).resolves.toMatchObject({ row: null, rowCount: 0 });
    await connector.do({ query, params: { id: 9 } });
    expect(server.log.filter((sql) => sql.startsWith('SET'))).toHaveLength(1);
  });

  it('sends a value for each use of a name, and lists and objects as JSON', async () => {
    const { connector } = connectorOf();
    await connector.do({ sql: 'SELECT :a = :a, :tags, :doc', params: { a: 1, tags: ['x', 'y'], doc: { k: null } } });
    expect(server.executed[0]?.values).toEqual([1, 1, '["x","y"]', '{"k":null}']);
  });

  it('gives what a write changed, and the id it inserted', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ header: { affectedRows: 1, insertId: 7 } });
    await expect(
      connector.do({ sql: 'INSERT INTO orders (total) VALUES (:total)', params: { total: 5 } }),
    ).resolves.toEqual({ rows: [], rowCount: 1, row: null, insertId: 7 });
    server.reply = () => ({ header: { affectedRows: '3', insertId: 0 } });
    await expect(connector.do({ sql: "UPDATE orders SET status = 'paid'" })).resolves.toMatchObject({
      rowCount: 3,
      insertId: null,
    });
  });

  it('runs several statements in one transaction, gives the last result, and rolls all back when one fails', async () => {
    const { connector } = connectorOf();
    server.reply = (sql) =>
      sql.startsWith('INSERT')
        ? { header: { affectedRows: 1, insertId: 4 } }
        : { fields: orderFields, rows: [[4, 'open', '1.00']] };
    const sql =
      'INSERT INTO orders (total) VALUES (:total);\n SELECT id, status, total FROM orders WHERE id = LAST_INSERT_ID()';
    await expect(connector.do({ sql, params: { total: 1 } })).resolves.toMatchObject({ row: { id: 4 } });

    server.log = [];
    server.reply = (text) =>
      text.startsWith('DELETE FROM customers')
        ? {
            error: serverError(
              1451,
              '23000',
              'Cannot delete or update a parent row: a foreign key constraint fails (`shop`.`orders`, CONSTRAINT `orders_ibfk_1` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`))',
            ),
          }
        : { header: { affectedRows: 1, insertId: 0 } };
    const error = await failure(connector, {
      sql: 'DELETE FROM carts WHERE customer = :id;\n DELETE FROM customers WHERE id = :id',
      params: { id: 1 },
    });
    expect(error).toMatchObject({
      code: 'MYSQL_CONSTRAINT',
      errno: 1451,
      constraint: 'orders_ibfk_1',
      table: 'orders',
    });
    expect(server.log.slice(-1)).toEqual(['ROLLBACK']);
    expect(server.log).not.toContain('COMMIT');
  });

  it('runs a single statement of a read-only connector without a transaction of its own', async () => {
    const { connector } = connectorOf({ readOnly: true });
    await connector.do({ sql: 'SELECT 1' });
    expect(server.log).toEqual([
      "SET NAMES utf8mb4, time_zone = '+00:00', max_execution_time = 30000",
      'SET SESSION TRANSACTION READ ONLY',
      'SELECT 1',
    ]);
  });
});

describe('values', () => {
  it('converts each column by its type', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({
      fields: [
        { name: 'at', columnType: 7 },
        { name: 'local', columnType: 12 },
        { name: 'doc', columnType: 245 },
        { name: 'big', columnType: 8 },
        { name: 'ratio', columnType: 4 },
        { name: 'flags', columnType: 16 },
        { name: 'data', columnType: 252 },
        { name: 'notes', columnType: 252 },
        { name: 'nothing', columnType: 253 },
      ],
      rows: [
        [
          '2026-11-23 10:00:00',
          '2026-11-23 10:00:00.5',
          '[1, {"a": "b"}]',
          '9007199254740991',
          Math.fround(0.1),
          new Uint8Array([3]),
          new Uint8Array([104, 105]),
          'text',
          null,
        ],
      ],
    });
    await expect(connector.do({ sql: 'SELECT * FROM kinds' })).resolves.toMatchObject({
      row: {
        at: '2026-11-23T10:00:00Z',
        local: '2026-11-23T10:00:00.5',
        doc: [1, { a: 'b' }],
        big: 9007199254740991,
        ratio: 0.1,
        flags: 3,
        data: 'aGk=',
        notes: 'text',
        nothing: null,
      },
    });
  });

  it('refuses a number it would round, and rolls back', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({ fields: [{ name: 'b', columnType: 8 }], rows: [['9007199254740993']] });
    const error = await failure(connector, { sql: 'SELECT b FROM kinds' });
    expect(error).toMatchObject({ code: 'MYSQL_UNSAFE_NUMBER', column: 'b' });
    expect(server.log.at(-1)).toBe('ROLLBACK');
  });

  it('refuses two columns of the same name', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({
      fields: [
        { name: 'id', columnType: 3 },
        { name: 'id', columnType: 3 },
      ],
      rows: [[1, 2]],
    });
    await expect(failure(connector, { sql: 'SELECT o.id, c.id FROM o JOIN c' })).resolves.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      message: containing("two columns named 'id'"),
    });
  });

  it('gives at most maxRows rows, and drops the connection rather than read more', async () => {
    const { connector, pool } = connectorOf({ maxRows: 2 });
    server.reply = () => ({ fields: [{ name: 'id', columnType: 3 }], rows: [[1], [2], [3], [4]] });
    await expect(failure(connector, { sql: 'SELECT id FROM orders' })).resolves.toMatchObject({
      code: 'MYSQL_TOO_MANY_ROWS',
    });
    expect(pool.all[0]?.destroyed).toBe(true);
    expect(server.log).not.toContain('COMMIT');
  });
});

describe('requests', () => {
  it('needs exactly the parameters its SQL uses, with values', async () => {
    const query = byId();
    const { connector } = connectorOf({}, [query]);
    await expect(failure(connector, { query })).resolves.toMatchObject({
      code: 'MYSQL_INVALID_REQUEST',
      message: "The request to 'shop' is not valid: its SQL uses :id, which params doesn't give",
    });
    await expect(failure(connector, { query, params: { id: 1, idd: 2 } })).resolves.toMatchObject({
      message: "The request to 'shop' is not valid: params gives idd, which its SQL doesn't use; it uses :id",
    });
    await expect(failure(connector, { sql: 'SELECT 1', params: { x: 1 } })).resolves.toMatchObject({
      message: "The request to 'shop' is not valid: params gives x, which its SQL doesn't use",
    });
    await expect(failure(connector, { query, params: { id: undefined } })).resolves.toMatchObject({
      message: "The request to 'shop' is not valid: params gives no value for id: give null for SQL's NULL",
    });
    await expect(failure(connector, { query, params: [1] })).resolves.toMatchObject({ code: 'MYSQL_INVALID_REQUEST' });
    expect(server.executed).toEqual([]);
  });

  it('takes a query of its own or SQL, and nothing else', async () => {
    const { connector } = connectorOf({}, [byId()]);
    for (const request of [
      undefined,
      {},
      { query: byId(), sql: 'SELECT 1' },
      { query: byId() },
      { sql: '  ' },
      { sql: 'SELECT 1', table: 'orders' },
    ]) {
      await expect(failure(connector, request)).resolves.toMatchObject({ code: 'MYSQL_INVALID_REQUEST' });
    }
  });

  it('refuses SQL it does not run before sending anything, saying where', async () => {
    const { connector } = connectorOf();
    await expect(failure(connector, { sql: 'SELECT 1;\nDROP TABLE orders' })).resolves.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      message:
        'The SQL of the step failed: It is not a statement the connector runs, which is a SELECT, INSERT, UPDATE, DELETE, REPLACE, WITH, VALUES or TABLE, at line 2, column 1 of its SQL',
    });
    await expect(failure(connector, { sql: 'SELECT * FROM t WHERE id = ?' })).resolves.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
    });
    expect(server.executed).toEqual([]);
  });

  it('gives what MySQL finds wrong with SQL, with its line in the SQL', async () => {
    const { connector } = connectorOf();
    server.reply = () => ({
      error: serverError(
        1064,
        '42000',
        "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'FORM orders' at line 3",
      ),
    });
    await expect(failure(connector, { sql: '-- all\nSELECT *\nFORM orders' })).resolves.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      errno: 1064,
      message: matching(/near 'FORM orders', at line 3 of its SQL$/),
    });
    server.reply = () => ({ error: serverError(1054, '42S22', "Unknown column 'nope' in 'field list'") });
    await expect(failure(connector, { sql: 'SELECT nope FROM orders' })).resolves.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      message: "The SQL of the step failed: Unknown column 'nope' in 'field list'",
    });
  });
});

describe('failures', () => {
  it('give the constraint and column, but no value a row or a parameter holds', async () => {
    const { connector, events } = connectorOf();
    server.reply = () => ({
      error: serverError(1062, '23000', "Duplicate entry 'ann@example.com' for key 'customers.email'"),
    });
    const error = await failure(connector, {
      sql: 'INSERT INTO customers (email) VALUES (:email)',
      params: { email: 'ann@example.com' },
    });
    expect(error).toMatchObject({
      code: 'MYSQL_CONSTRAINT',
      errno: 1062,
      sqlState: '23000',
      constraint: 'customers.email',
      message: "The SQL of the step failed: Duplicate entry '…' for key 'customers.email'",
    });
    expect(JSON.stringify(events.emitted)).not.toContain('ann@example.com');

    server.reply = () => ({
      error: serverError(1366, 'HY000', "Incorrect integer value: 'secret-text' for column 'n' at row 1"),
    });
    const value = await failure(connector, { sql: 'INSERT INTO kinds (n) VALUES (:n)', params: { n: 'secret-text' } });
    expect(value).toMatchObject({
      code: 'MYSQL_INVALID_VALUE',
      column: 'n',
      message: "The SQL of the step failed: Incorrect integer value: '…' for column 'n' at row 1",
    });
    expect(JSON.stringify(events.emitted)).not.toContain('secret-text');
  });

  it('give a code for each kind of error MySQL raises', async () => {
    const { connector } = connectorOf();
    for (const [error, code] of [
      [serverError(1142, '42000', "UPDATE command denied to user 'shop'@'%' for table 'orders'"), 'MYSQL_PERMISSION'],
      [serverError(1792, '25006', 'Cannot execute statement in a READ ONLY transaction.'), 'MYSQL_READ_ONLY'],
      [
        serverError(3024, 'HY000', 'Query execution was interrupted, maximum statement execution time exceeded'),
        'MYSQL_TIMEOUT',
      ],
      [serverError(3819, 'HY000', "Check constraint 'orders_chk_1' is violated."), 'MYSQL_CONSTRAINT'],
      [serverError(1406, '22001', "Data too long for column 'name' at row 1"), 'MYSQL_INVALID_VALUE'],
      [serverError(1040, '08004', 'Too many connections'), 'MYSQL_CONNECTION'],
      [serverError(1105, 'HY000', 'Unknown error'), 'MYSQL_ERROR'],
    ] as const) {
      server.reply = () => ({ error });
      await expect(failure(connector, { sql: 'UPDATE orders SET status = 1' })).resolves.toMatchObject({ code });
    }
  });

  it('try a deadlock again, as retryCount says', async () => {
    const deadlock = serverError(1213, '40001', 'Deadlock found when trying to get lock; try restarting transaction');
    let calls = 0;
    server.reply = () => {
      calls += 1;
      return calls === 1 ? { error: deadlock } : { header: { affectedRows: 1, insertId: 0 } };
    };
    const { connector, events } = connectorOf({ retryCount: 2, retryDelay: 1 });
    await expect(connector.do({ sql: "UPDATE stock SET n = n - 1 WHERE item = 'tea'" })).resolves.toMatchObject({
      rowCount: 1,
    });
    expect(events.named('call.retried')).toEqual([expect.objectContaining({ attempt: 1, errno: 1213 })]);

    server.reply = () => ({ error: deadlock });
    const once = connectorOf({ retryCount: 1 });
    await expect(failure(once.connector, { sql: 'UPDATE stock SET n = 0' })).resolves.toMatchObject({
      code: 'MYSQL_CONFLICT',
      message: containing('after 2 attempts'),
    });
  });

  it("try again when the database can't be reached, and then fail", async () => {
    server.connectError = () =>
      Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3306'), { code: 'ECONNREFUSED' });
    const { connector, events } = connectorOf({ retryCount: 2 });
    await expect(failure(connector, { sql: 'SELECT 1' })).resolves.toMatchObject({ code: 'MYSQL_CONNECTION' });
    expect(events.named('call.retried').map(({ attempt }) => attempt)).toEqual([1, 2]);
  });

  it('try again when the connection was lost before the commit, which ended its transaction', async () => {
    let calls = 0;
    server.reply = (): Reply => {
      calls += 1;
      return calls === 1
        ? {
            lost: Object.assign(new Error('Connection lost: The server closed the connection.'), {
              code: 'PROTOCOL_CONNECTION_LOST',
              fatal: true,
            }),
          }
        : { fields: [{ name: 'one', columnType: 3 }], rows: [[1]] };
    };
    const { connector, pool } = connectorOf({ retryCount: 1 });
    await expect(connector.do({ sql: 'SELECT 1 AS one' })).resolves.toMatchObject({ row: { one: 1 } });
    expect(pool.all[0]?.destroyed).toBe(true);
  });

  it("don't try again when the connection was lost while it committed, whose outcome isn't known", async () => {
    server.queryError = (sql) =>
      sql === 'COMMIT' ? Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) : undefined;
    server.reply = () => ({ header: { affectedRows: 1, insertId: 0 } });
    const { connector, events } = connectorOf({ retryCount: 3 });
    await expect(failure(connector, { sql: "UPDATE orders SET status = 'paid'" })).resolves.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message: containing('whether it was is not known'),
    });
    expect(events.named('call.retried')).toEqual([]);
  });

  it('time out, stopping the statement and dropping its connection', async () => {
    server.reply = () => ({ never: true });
    const { connector, pool } = connectorOf({ timeout: 30, retryCount: 2 });
    await expect(failure(connector, { sql: 'SELECT SLEEP(10)' })).resolves.toMatchObject({
      code: 'MYSQL_TIMEOUT',
      message: 'The SQL of the step failed: it took longer than 30 milliseconds',
    });
    expect(server.killed).toEqual([`KILL QUERY ${String(pool.all[0]?.threadId)}`]);
    expect(pool.all[0]?.destroyed).toBe(true);
  });

  it('time out waiting for a free connection, and give one that comes later back', async () => {
    server.hold = true;
    const { connector, pool } = connectorOf({ timeout: 20 });
    await expect(failure(connector, { sql: 'SELECT 1' })).resolves.toMatchObject({
      code: 'MYSQL_TIMEOUT',
      message: 'The SQL of the step failed: no connection could be had within 20 milliseconds',
    });
    const late = pool.create();
    pool.late?.(null, late);
    expect(late.released).toBe(1);
  });
});

describe('connections', () => {
  it('report one that fails while idle, and fail the step of one a step uses, without waiting for its timeout', async () => {
    const { connector, events, pool } = connectorOf({ timeout: 30_000 });
    await connector.do({ sql: 'SELECT 1' });
    pool.all[0]?.emit('error', new Error('Connection lost: The server closed the connection.'));
    expect(events.named('connection.lost')).toEqual([{ error: 'Connection lost: The server closed the connection.' }]);

    server.reply = () => ({ never: true });
    const running = failure(connector, { sql: 'SELECT SLEEP(1)' });
    while (server.executed.length < 2) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    pool.all[0]?.emit('error', new Error('lost while busy'));
    await expect(running).resolves.toMatchObject({
      code: 'MYSQL_CONNECTION',
      message: 'The SQL of the step failed: lost while busy',
    });
    expect(events.named('connection.lost')).toHaveLength(1);
  });

  it('are made with the options the connector reads values with, and no local files', () => {
    const { pool } = connectorOf({ applicationName: 'orders-service', ssl: 'verify', sslCa: 'PEM' });
    expect(pool.options).toMatchObject({
      host: 'db',
      port: 3306,
      user: 'shop',
      database: 'shop',
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
      jsonStrings: true,
      decimalNumbers: false,
      multipleStatements: false,
      flags: ['-LOCAL_FILES'],
      connectionLimit: 10,
      resetOnRelease: false,
      ssl: { rejectUnauthorized: true, ca: 'PEM' },
      connectAttributes: { program_name: 'orders-service' },
    });
    expect(connectorOf({ ssl: 'require' }).pool.options.ssl).toEqual({ rejectUnauthorized: false });
    expect(connectorOf({ ssl: 'disable' }).pool.options.ssl).toBeUndefined();
  });

  it('take a connection string without settings of its own', () => {
    const events = new Events();
    new MysqlConnector('db', 'Db', { connectionString: 'mysql://us%40r:p%3Ass@[::1]:3307/sh%20op' }, [], events);
    expect(pools.at(-1)?.options).toMatchObject({
      host: '::1',
      port: 3307,
      user: 'us@r',
      password: 'p:ss',
      database: 'sh op',
    });
    new MysqlConnector('db', 'Db', { connectionString: 'mysql://localhost' }, [], events);
    expect(pools.at(-1)?.options).toMatchObject({ host: 'localhost', port: 3306 });
  });
});

describe('MysqlConnector.checkQueries', () => {
  it('has MySQL prepare every statement of every query when the service starts, and forget it', async () => {
    const all = new MysqlQuery('all', undefined, 'SELECT 1;\n SELECT 2');
    const { connector, events } = connectorOf({}, [byId(), all]);
    await connector.checkQueries();
    expect(server.prepared).toEqual(['SELECT id, status, total FROM orders WHERE id = ?', 'SELECT 1', 'SELECT 2']);
    expect(server.unprepared).toEqual(server.prepared);
    expect(events.named('queries.checked')[0]).toMatchObject({ count: 2 });
  });

  it('names the query that MySQL refuses', async () => {
    server.prepareError = () => serverError(1146, '42S02', "Table 'shop.orderz' doesn't exist");
    const { connector, pool } = connectorOf({}, [new MysqlQuery('broken', undefined, 'SELECT id FROM orderz')]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      query: 'broken',
      message: "MysqlConnector 'shop': the query 'broken' is not valid: Table 'shop.orderz' doesn't exist",
    });
    expect(pool.ended).toBe(1);
  });

  it('says that the check failed unexpectedly, not that the query is not valid, for an error it has no code for', async () => {
    server.prepareError = () => serverError(1105, 'HY000', 'Unknown error');
    const { connector, pool } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_ERROR',
      query: 'order-by-id',
      message: "MysqlConnector 'shop': the check of the query 'order-by-id' failed unexpectedly: Unknown error",
    });
    expect(pool.ended).toBe(1);
  });

  it("says that the check failed unexpectedly, not that the database can't be reached, when the driver fails", async () => {
    server.prepareError = () => new TypeError('packet.readInt8 is not a function');
    const { connector, pool } = connectorOf({}, [byId()]);
    const error = await connector.checkQueries().then(
      () => undefined,
      (failed: unknown) => failed,
    );
    expect(error).toMatchObject({
      code: 'MYSQL_ERROR',
      query: 'order-by-id',
      message:
        "MysqlConnector 'shop': the check of the query 'order-by-id' failed unexpectedly: packet.readInt8 is not a function",
    });
    expect((error as Error).message).not.toContain('verify = false');
    expect(pool.ended).toBe(1);
  });

  it('says that its queries are not valid when MySQL refuses the SQL that sets up the connection', async () => {
    server.queryError = (sql) =>
      sql.startsWith('SET NAMES')
        ? serverError(1064, '42000', "You have an error in your SQL syntax near 'max_execution_time' at line 1")
        : undefined;
    const { connector } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      query: undefined,
      message: containing("MysqlConnector 'shop': its queries are not valid: You have an error in your SQL syntax"),
    });
  });

  it("says that it can't check a query that the user may not read", async () => {
    server.prepareError = () =>
      serverError(1142, '42000', "SELECT command denied to user 'shop'@'%' for table 'orders'");
    const { connector } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_PERMISSION',
      message:
        "MysqlConnector 'shop' can't check the query 'order-by-id': SELECT command denied to user 'shop'@'%' for table 'orders'",
    });
  });

  it("stops the start when the database can't be reached, saying how to start without it", async () => {
    server.connectError = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const { connector } = connectorOf({}, [byId()]);
    await expect(connector.checkQueries()).rejects.toThrow(
      "MysqlConnector 'shop' can't check its queries, since the database can't be reached: connect ECONNREFUSED. With verify = false, the service starts without checking them",
    );
  });

  it('checks nothing without verify, or without queries', async () => {
    await connectorOf({ verify: false }, [byId()]).connector.checkQueries();
    await connectorOf().connector.checkQueries();
    expect(server.prepared).toEqual([]);
  });
});

describe('the connector', () => {
  it('describes itself and its queries, and closes once', async () => {
    const { connector, pool } = connectorOf();
    expect([connector.getType(), connector.getId(), connector.getDescription(), connector.getConfig()]).toEqual([
      'MysqlConnector',
      'shop',
      'The shop',
      expect.objectContaining(where),
    ]);
    const source = { file: 'shop.tess', importChain: [], line: 8, column: 4 };
    const query = new MysqlQuery('one', 'One', 'SELECT 1', { source });
    expect([query.getId(), query.getDescription(), query.getSource(), byId().getSource()]).toEqual([
      'one',
      'One',
      source,
      undefined,
    ]);
    await connector.close();
    await connector.close();
    expect(pool.ended).toBe(1);
  });

  it('refuses settings that are not valid', () => {
    const events = new Events();
    for (const [config, field] of [
      [{ connectionString: 'mysql://localhost/db', host: 'x' }, 'host'],
      [{}, 'host'],
      [{ connectionString: 'mysql://localhost/db?multipleStatements=true' }, 'connectionString'],
      [{ connectionString: 'postgresql://localhost/db' }, 'connectionString'],
      [{ connectionString: 'not a url' }, 'connectionString'],
      [{ host: 'h', ssl: 'sometimes' }, 'ssl'],
      [{ host: 'h', sslCa: 'pem' }, 'sslCa'],
      [{ host: 'h', timeout: 0 }, 'timeout'],
      [{ host: 'h', retryCount: 1.5 }, 'retryCount'],
      [{ host: 'h', readOnly: 'yes' }, 'readOnly'],
    ] as [ConnectorConfig, string][]) {
      let caught: unknown;
      try {
        new MysqlConnector('db', 'Db', config, [], events);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(MysqlConnectorConfigError);
      expect((caught as InstanceType<typeof MysqlConnectorConfigError>).field).toBe(field);
    }
  });
});

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  // Where the script defines the connector and its query: lines 4 and 9, as
  // an editor counts.
  const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 3, column: 2 };
  const querySource: SourceLocation = { file: 'shop.tess', importChain: [], line: 8, column: 4 };

  function traced(
    telemetry: RecordingTelemetry,
    queries: InstanceType<typeof MysqlQuery>[] = [],
    config: Partial<ConnectorConfig> = {},
    options: { source?: SourceLocation } = { source },
  ): { connector: Connector; pool: FakePool } {
    const connector = new MysqlConnector(
      'shop',
      'The shop',
      { ...where, ...config },
      queries,
      new Events(),
      telemetry.handle('MysqlConnector', 'shop'),
      options,
    );
    const pool = pools.at(-1);
    if (pool === undefined) {
      throw new Error('No pool was created');
    }
    return { connector, pool };
  }

  const sourcedById = () =>
    new MysqlQuery('order-by-id', 'One order', 'SELECT id, status, total FROM orders WHERE id = :id', {
      source: querySource,
    });

  it("runs a query in a span of the connector's, which holds a client span of the query, with its SQL and none of its values", async () => {
    const telemetry = new RecordingTelemetry();
    const query = sourcedById();
    server.reply = () => ({ fields: orderFields, rows: [[1, 'open', '12.50']] });
    const { connector } = traced(telemetry, [query]);
    await telemetry
      .handle('ConnectorStep', 'find')
      .span('ConnectorStep(find)', {}, () => connector.do({ query, params: { id: 7 } }));

    const [step, call, attempt] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(3);
    expect(call).toEqual(
      expect.objectContaining({
        name: 'MysqlConnector(@shop)',
        kind: 'internal',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'MysqlConnector',
          'tessere.component.id': 'shop',
          'tessere.block.type': 'MysqlConnector',
          'tessere.block.id': 'shop',
          'code.file.path': 'shop.tess',
          'code.line.number': 4,
        },
        failure: undefined,
      }),
    );
    expect(attempt).toEqual(
      expect.objectContaining({
        name: 'Query(@order-by-id)',
        kind: 'client',
        parentSpanId: call?.spanId,
        failure: undefined,
      }),
    );
    expect(attempt?.attributes).toEqual({
      'tessere.component.type': 'MysqlConnector',
      'tessere.component.id': 'shop',
      'tessere.block.type': 'Query',
      'tessere.block.id': 'order-by-id',
      'code.file.path': 'shop.tess',
      'code.line.number': 9,
      'db.system.name': 'mysql',
      'db.namespace': 'shop',
      'db.operation.name': 'SELECT',
      'server.address': 'db',
      'server.port': 3306,
      'tessere.query.id': 'order-by-id',
      'db.query.text': 'SELECT id, status, total FROM orders WHERE id = ?',
    });
    expect(telemetry.values('db.client.connection.wait_time').map(({ attributes }) => attributes)).toEqual([
      { 'db.client.connection.pool.name': 'shop' },
    ]);
    expect(telemetry.values('db.client.operation.duration').map(({ attributes }) => attributes)).toEqual([
      {
        'db.system.name': 'mysql',
        'db.namespace': 'shop',
        'db.operation.name': 'SELECT',
        'server.address': 'db',
        'server.port': 3306,
        'tessere.query.id': 'order-by-id',
        'tessere.component.id': 'shop',
      },
    ]);
  });

  it("runs SQL that a step gives in a client span of the connector's for each attempt", async () => {
    const telemetry = new RecordingTelemetry();
    server.reply = () => ({ fields: [{ name: 'n', columnType: 3 }], rows: [[2]] });
    const { connector } = traced(telemetry);
    await telemetry
      .handle('ConnectorStep', 'count')
      .span('ConnectorStep(count)', {}, () => connector.do({ sql: 'SELECT count(*) AS n FROM orders' }));

    const [step, attempt] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(2);
    expect(attempt).toEqual(
      expect.objectContaining({ name: 'MysqlConnector(@shop)', kind: 'client', parentSpanId: step?.spanId }),
    );
    expect(attempt?.attributes).toMatchObject({
      'tessere.block.type': 'MysqlConnector',
      'tessere.block.id': 'shop',
      'code.file.path': 'shop.tess',
      'code.line.number': 4,
      'db.operation.name': 'SELECT',
      'db.namespace': 'shop',
    });
    expect(attempt?.attributes).not.toHaveProperty('tessere.query.id');
  });

  it("gives each attempt of a query a span of its own, inside the call's", async () => {
    const telemetry = new RecordingTelemetry();
    const deadlock = serverError(1213, '40001', 'Deadlock found when trying to get lock; try restarting transaction');
    let calls = 0;
    server.reply = () => {
      calls += 1;
      return calls === 1 ? { error: deadlock } : { fields: orderFields, rows: [[1, 'open', '12.50']] };
    };
    const query = sourcedById();
    const { connector } = traced(telemetry, [query], { retryCount: 1 });

    await expect(connector.do({ query, params: { id: 7 } })).resolves.toMatchObject({ rowCount: 1 });

    const [call, ...attempts] = telemetry.spans;
    expect([call?.name, call?.kind, call?.failure]).toEqual(['MysqlConnector(@shop)', 'internal', undefined]);
    expect(
      attempts.map(({ name, kind, parentSpanId, failure, attributes }) => [
        name,
        kind,
        parentSpanId === call?.spanId,
        failure?.type,
        attributes['db.response.status_code'],
      ]),
    ).toEqual([
      ['Query(@order-by-id)', 'client', true, 'MYSQL_CONFLICT', '1213'],
      ['Query(@order-by-id)', 'client', true, undefined, undefined],
    ]);
  });

  it("fails each attempt's span whose connection can't be had, and the call's", async () => {
    const telemetry = new RecordingTelemetry();
    server.connectError = () =>
      Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3306'), { code: 'ECONNREFUSED' });
    const query = sourcedById();
    const { connector } = traced(telemetry, [query], { retryCount: 1 });

    await expect(connector.do({ query, params: { id: 7 } })).rejects.toMatchObject({ code: 'MYSQL_CONNECTION' });
    await expect(connector.do({ sql: 'SELECT 1' })).rejects.toMatchObject({ code: 'MYSQL_CONNECTION' });

    expect(telemetry.spans.map(({ name, kind, failure }) => [name, kind, failure?.type])).toEqual([
      ['MysqlConnector(@shop)', 'internal', 'MYSQL_CONNECTION'],
      ['Query(@order-by-id)', 'client', 'MYSQL_CONNECTION'],
      ['Query(@order-by-id)', 'client', 'MYSQL_CONNECTION'],
      ['MysqlConnector(@shop)', 'client', 'MYSQL_CONNECTION'],
      ['MysqlConnector(@shop)', 'client', 'MYSQL_CONNECTION'],
    ]);
    expect(telemetry.spans.every(({ endTime }) => endTime !== undefined)).toBe(true);
    // An attempt that had no connection has no duration of an operation.
    expect(telemetry.values('db.client.operation.duration')).toEqual([]);
    expect(telemetry.values('db.client.connection.wait_time')).toHaveLength(4);
  });

  it('starts the span of an attempt before it has a connection, so that the wait for one is inside it', async () => {
    const telemetry = new RecordingTelemetry();
    server.hold = true;
    server.reply = () => ({ fields: [{ name: 'one', columnType: 3 }], rows: [[1]] });
    const { connector, pool } = traced(telemetry);

    const call = connector.do({ sql: 'SELECT 1 AS one' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The attempt waits for a connection, inside its span.
    const [attempt] = telemetry.spans;
    expect([attempt?.name, attempt?.endTime]).toEqual(['MysqlConnector(@shop)', undefined]);
    pool.late?.(null, pool.create());
    await expect(call).resolves.toMatchObject({ row: { one: 1 } });

    expect(attempt?.endTime).toBeDefined();
    const [wait] = telemetry.values('db.client.connection.wait_time').map(({ value }) => value);
    const [duration] = telemetry.values('db.client.operation.duration').map(({ value }) => value);
    expect(wait).toBeGreaterThanOrEqual(40);
    // The operation is measured from when it has its connection.
    expect(duration).toBeLessThan(wait ?? 0);
  });

  it("fails the span of a call of a query that it refuses, which runs nothing and has no query's span", async () => {
    const telemetry = new RecordingTelemetry();
    const query = sourcedById();
    const { connector } = traced(telemetry, [query]);

    await expect(connector.do({ query, params: {} })).rejects.toMatchObject({ code: 'MYSQL_INVALID_REQUEST' });

    expect(server.executed).toEqual([]);
    expect(telemetry.spans.map(({ name, failure }) => [name, failure?.type])).toEqual([
      ['MysqlConnector(@shop)', 'MYSQL_INVALID_REQUEST'],
    ]);
  });

  it("names each span the same way for every call, and a connector's made in code without a place", async () => {
    const telemetry = new RecordingTelemetry();
    const query = byId();
    server.reply = () => ({ fields: orderFields, rows: [[1, 'open', '12.50']] });
    const { connector } = traced(telemetry, [query], {}, {});

    await connector.do({ query, params: { id: 1 } });
    await connector.do({ query, params: { id: 2 } });

    expect(telemetry.spans.map(({ name }) => name)).toEqual([
      'MysqlConnector(@shop)',
      'Query(@order-by-id)',
      'MysqlConnector(@shop)',
      'Query(@order-by-id)',
    ]);
    expect(telemetry.spans.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain('code.line.number');
  });

  it('records no telemetry while it is off', async () => {
    // Handles that are off still record what they are asked for; this covers
    // the wait for a connection too.
    const telemetry = new RecordingTelemetry(false);
    const query = sourcedById();
    server.reply = () => ({ fields: orderFields, rows: [[1, 'open', '12.50']] });
    const { connector } = traced(telemetry, [query]);
    await expect(connector.do({ query, params: { id: 7 } })).resolves.toMatchObject({
      rowCount: 1,
      row: { id: 1, status: 'open', total: 12.5 },
    });
    await expect(connector.do({ sql: 'SELECT id, status, total FROM orders' })).resolves.toMatchObject({
      rowCount: 1,
    });
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it("fails the span of an operation that fails, with the connector's code and MySQL's error number", async () => {
    const telemetry = new RecordingTelemetry();
    server.reply = () => ({ error: serverError(1146, '42S02', "Table 'shop.orderz' doesn't exist") });
    const { connector } = traced(telemetry);
    await expect(connector.do({ sql: 'SELECT id FROM orderz' })).rejects.toBeInstanceOf(MysqlConnectorError);

    const [span] = telemetry.spans;
    expect(span?.name).toBe('MysqlConnector(@shop)');
    expect(span?.failure?.type).toMatch(/^MYSQL_/);
    expect(span?.attributes['db.response.status_code']).toBe('1146');
    expect(telemetry.values('db.client.operation.duration')[0]?.attributes).toMatchObject({
      'error.type': span?.failure?.type,
      'db.response.status_code': '1146',
      'tessere.component.id': 'shop',
    });
  });

  it('names several statements a batch, and reads where the database is from a connection string', async () => {
    const telemetry = new RecordingTelemetry();
    server.reply = () => ({ fields: [{ name: 'n', columnType: 3 }], rows: [[1]] });
    const connector = new MysqlConnector(
      'db',
      'Db',
      { connectionString: 'mysql://shop:secret@[::1]:3307/sh%20op' },
      [],
      new Events(),
      telemetry.handle('MysqlConnector', 'db'),
    );
    await connector.do({ sql: 'SELECT 1;\n SELECT 2' });
    expect(telemetry.spans[0]?.name).toBe('MysqlConnector(@db)');
    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'db.operation.name': 'BATCH',
      'db.operation.batch.size': 2,
      'db.namespace': 'sh op',
      'server.address': '[::1]',
      'server.port': 3307,
    });
    expect(JSON.stringify(telemetry.spans[0]?.attributes)).not.toContain('secret');
  });
});

describe('capture of calls (OBS-014)', () => {
  function captured(telemetry: RecordingTelemetry, queries: InstanceType<typeof MysqlQuery>[] = [], config = {}) {
    return new MysqlConnector(
      'shop',
      'The shop',
      { ...where, ...config },
      queries,
      new Events(),
      telemetry.handle('MysqlConnector', 'shop'),
    );
  }

  const ADD = 'INSERT INTO customers (name, email) VALUES (:name, :email)';
  const duplicate = serverError(1062, '23000', "Duplicate entry 'ann@example.com' for key 'customers.email'");

  it("captures the values of a query's parameters by name on each attempt's span, and no row", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
    const query = byId();
    server.reply = () => ({ fields: orderFields, rows: [[7, 'open', '12.50']] });
    await captured(telemetry, [query]).do({ query, params: { id: 7 } });

    const [call, attempt] = telemetry.spans;
    expect(call?.captured).toEqual([]);
    expect(attempt?.name).toBe('Query(@order-by-id)');
    expect(attempt?.attributes['db.query.parameter.id']).toBe(7);
    expect(attempt?.captured.map(({ kind }) => kind)).toEqual(['calls']);
    expect(JSON.stringify(attempt?.attributes)).not.toContain('open');
    expect(attempt?.attributes).not.toHaveProperty(['tessere.error.causes']);
  });

  it("captures under 'failed' only on an attempt that failed, with the causes of MySQL's error", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    const connector = captured(telemetry);
    server.reply = () => ({ header: { affectedRows: 1, insertId: 3 } });
    await connector.do({ sql: ADD, params: { name: 'Cy', email: 'cy@example.com' } });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    server.reply = () => ({ error: duplicate });
    await expect(connector.do({ sql: ADD, params: { name: 'Ann', email: 'ann@example.com' } })).rejects.toMatchObject({
      code: 'MYSQL_CONSTRAINT',
    });

    const [succeeded, failed] = telemetry.spans;
    expect(succeeded?.attributes).not.toHaveProperty(['db.query.parameter.name']);
    expect(failed?.attributes).toMatchObject({
      'db.query.parameter.name': 'Ann',
      'db.query.parameter.email': 'ann@example.com',
      'tessere.error.causes': ["Duplicate entry 'ann@example.com' for key 'customers.email'"],
    });
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it("captures the causes of a connection that can't be had, and none of the connector's own errors", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    server.connectError = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    await expect(captured(telemetry).do({ sql: 'SELECT 1' })).rejects.toMatchObject({ code: 'MYSQL_CONNECTION' });
    server.connectError = () => undefined;
    server.reply = () => ({
      fields: orderFields,
      rows: [
        [1, 'open', '1'],
        [2, 'open', '2'],
      ],
    });
    await expect(
      captured(telemetry, [], { maxRows: 1 }).do({ sql: 'SELECT id FROM orders WHERE id > :id', params: { id: 0 } }),
    ).rejects.toMatchObject({ code: 'MYSQL_TOO_MANY_ROWS' });

    const [unreachable, tooMany] = telemetry.spans;
    expect(unreachable?.attributes['tessere.error.causes']).toEqual(['connect ECONNREFUSED']);
    expect(tooMany?.attributes).toMatchObject({ 'db.query.parameter.id': 0 });
    expect(tooMany?.attributes).not.toHaveProperty(['tessere.error.causes']);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
    server.reply = () => ({ header: { affectedRows: 1, insertId: 3 } });
    const other = new RecordingTelemetry(true, { capture: ['params', 'results', 'outputs'], when: 'always' });
    await captured(other).do({ sql: ADD, params: { name: 'Cy', email: 'cy@example.com' } });
    expect(other.captureCalls).toBe(0);
    expect(other.spans[0]?.attributes).not.toHaveProperty(['db.query.parameter.name']);

    const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
    await captured(off).do({ sql: ADD, params: { name: 'Di', email: 'di@example.com' } });
    expect(off.captureCalls).toBe(0);
    expect(off.capturesBuilt).toBe(0);
    expect(off.spans).toEqual([]);
  });
});
