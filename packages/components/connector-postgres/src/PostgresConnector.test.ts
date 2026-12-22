import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput, SourceLocation } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import pg from 'pg';
import { PostgresConnectorConfigError, PostgresConnectorError } from './Errors';
import { PostgresConnector } from './PostgresConnector';
import type { PostgresConnectorConfig, PostgresConnectorRequest } from './PostgresConnector';
import { PostgresQuery } from './PostgresQuery';

// The tests run against Postgres itself: PGlite, in a process of its own
// (test/pglite-server.mjs), or the database TESSERE_TEST_PG_URL names, whose
// tables these tests replace.

const script = fileURLToPath(new URL('../test/pglite-server.mjs', import.meta.url));
const url = process.env.TESSERE_TEST_PG_URL;

type Server = { port: number; process: ChildProcess };

async function startServer(): Promise<Server> {
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.stdout.once('data', (data: Buffer) => {
      resolve((JSON.parse(String(data).split('\n')[0] ?? '{}') as { port: number }).port);
    });
  });
  return { port, process: child };
}

async function stopServer(server: Server, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (server.process.exitCode !== null || server.process.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    server.process.once('exit', () => {
      resolve();
    });
    server.process.kill(signal);
  });
}

// A port nothing listens on.
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  return typeof address === 'object' && address !== null ? address.port : 1;
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }

  named(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

let server: Server | undefined;
let where: PostgresConnectorConfig;
let admin: pg.Pool;
const connectors: PostgresConnector[] = [];

function whereOf(port: number): PostgresConnectorConfig {
  return { host: '127.0.0.1', port, user: 'postgres', database: 'postgres' };
}

beforeAll(async () => {
  if (url === undefined) {
    server = await startServer();
    where = whereOf(server.port);
  } else {
    where = { connectionString: url };
  }
  admin = new pg.Pool(
    server === undefined
      ? { connectionString: url, max: 1 }
      : { host: '127.0.0.1', port: server.port, user: 'postgres', database: 'postgres', max: 1 },
  );
  await admin.query(`
    DROP TABLE IF EXISTS orders, customers, kinds, subscribers;
    DROP SEQUENCE IF EXISTS flaky_calls;
    CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL, email text UNIQUE);
    CREATE TABLE orders (
      id serial PRIMARY KEY,
      customer_id int REFERENCES customers (id),
      status text NOT NULL DEFAULT 'open',
      total numeric(12, 2),
      created_at timestamptz NOT NULL DEFAULT '2026-11-23 10:00:00+00',
      tags jsonb
    );
    CREATE TABLE subscribers (id serial PRIMARY KEY, email text NOT NULL UNIQUE);
    CREATE TABLE kinds (
      i int, b bigint, n numeric, f float8, ok boolean, d date, t timestamp, tz timestamptz,
      j jsonb, data bytea, u uuid, ints int[], words text[]
    );
    CREATE SEQUENCE flaky_calls;
    CREATE OR REPLACE FUNCTION flaky() RETURNS int LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('flaky_calls') = 1 THEN
        RAISE EXCEPTION 'could not serialize access' USING ERRCODE = 'serialization_failure';
      END IF;
      RETURN 1;
    END $$;
  `);
}, 60_000);

afterAll(async () => {
  await admin.end();
  if (server !== undefined) {
    await stopServer(server);
  }
});

// PGlite serves every connection from one session, so a setting one
// connector's connections make, such as a read-only connector's, is undone
// before each test.
beforeEach(async () => {
  await admin.query('SET default_transaction_read_only = off');
  await admin.query(`
    TRUNCATE orders, customers, kinds, subscribers RESTART IDENTITY CASCADE;
    INSERT INTO customers (name, email) VALUES ('Ann', 'ann@example.com'), ('Bob', 'bob@example.com');
    INSERT INTO orders (customer_id, status, total, tags) VALUES (1, 'open', 12.50, '["gift"]'), (1, 'paid', 30, null), (2, 'open', 7.25, null);
  `);
});

afterEach(async () => {
  await Promise.all(connectors.splice(0).map((connector) => connector.close()));
});

function connectorOf(config: Partial<PostgresConnectorConfig> = {}, queries: PostgresQuery[] = []) {
  const events = new Events();
  const connector = new PostgresConnector('shop', 'The shop', { ...where, ...config }, queries, events);
  connectors.push(connector);
  return { connector, events };
}

// What a request fails with: the error, which must be the connector's.
async function failure(connector: PostgresConnector, request: unknown): Promise<PostgresConnectorError> {
  try {
    await connector.do(request as PostgresConnectorRequest);
  } catch (error) {
    if (error instanceof PostgresConnectorError) {
      return error;
    }
    throw error;
  }
  throw new Error('The request did not fail');
}

async function count(table: string, where = 'true'): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`);
  return Number(rows[0]?.n);
}

const byId = () => new PostgresQuery('order-by-id', 'One order', 'SELECT id, status, total FROM orders WHERE id = :id');

describe('PostgresConnector.do', () => {
  it('runs one of its queries, and gives the rows, their count and the first, or null', async () => {
    const query = byId();
    const { connector, events } = connectorOf({}, [query]);
    await expect(connector.do({ query, params: { id: 1 } })).resolves.toEqual({
      rows: [{ id: 1, status: 'open', total: 12.5 }],
      rowCount: 1,
      row: { id: 1, status: 'open', total: 12.5 },
    });
    await expect(connector.do({ query, params: { id: 99 } })).resolves.toEqual({ rows: [], rowCount: 0, row: null });
    expect(events.named('call.completed')[0]).toMatchObject({ query: 'order-by-id', statements: 1, rowCount: 1 });
  });

  it('runs the SQL of a step, with a parameter used twice, and casts', async () => {
    const { connector, events } = connectorOf();
    const sql = 'SELECT count(*) AS n FROM orders WHERE customer_id = :customer OR id = :customer::int + 100';
    await expect(connector.do({ sql, params: { customer: 1 } })).resolves.toMatchObject({ row: { n: 2 } });
    expect(events.named('call.completed')[0]).toMatchObject({ sql, statements: 1 });
  });

  it('writes, and gives back what RETURNING returns, or the rows a write changed', async () => {
    const { connector } = connectorOf();
    await expect(
      connector.do({
        sql: 'INSERT INTO orders (customer_id, total) VALUES (:customer, :total) RETURNING id, status, created_at',
        params: { customer: 2, total: 99.99 },
      }),
    ).resolves.toEqual({
      rows: [{ id: 4, status: 'open', created_at: '2026-11-23T10:00:00Z' }],
      rowCount: 1,
      row: { id: 4, status: 'open', created_at: '2026-11-23T10:00:00Z' },
    });
    await expect(
      connector.do({ sql: "UPDATE orders SET status = 'paid' WHERE status = :status", params: { status: 'open' } }),
    ).resolves.toEqual({ rows: [], rowCount: 3, row: null });
  });

  it('runs several statements in one transaction, and gives the last result', async () => {
    const { connector } = connectorOf();
    const sql =
      'DELETE FROM orders WHERE customer_id = :customer;\n DELETE FROM customers WHERE id = :customer RETURNING name';
    await expect(connector.do({ sql, params: { customer: 2 } })).resolves.toMatchObject({ row: { name: 'Bob' } });
    expect([await count('orders'), await count('customers')]).toEqual([2, 1]);

    // The second fails, so the first is undone too.
    const failing =
      'DELETE FROM orders WHERE customer_id = :customer;\n INSERT INTO orders (customer_id) VALUES (:missing)';
    const error = await failure(connector, { sql: failing, params: { customer: 1, missing: 999 } });
    expect(error.code).toBe('PG_CONSTRAINT');
    expect(await count('orders')).toBe(2);
  });

  it('answers rather than fails for an insert that may clash, with ON CONFLICT', async () => {
    const { connector } = connectorOf();
    const sql = 'INSERT INTO subscribers (email) VALUES (:email) ON CONFLICT (email) DO NOTHING RETURNING id';
    await expect(connector.do({ sql, params: { email: 'a@example.com' } })).resolves.toMatchObject({ row: { id: 1 } });
    await expect(connector.do({ sql, params: { email: 'a@example.com' } })).resolves.toMatchObject({ row: null });
  });
});

describe('values', () => {
  it('gives each type as JSON data, and sends JSON, lists and nulls', async () => {
    const { connector } = connectorOf();
    await connector.do({
      sql: `INSERT INTO kinds VALUES (:i, :b, :n, :f, :ok, :d, :t, :tz, :j, decode(:hex, 'hex'), :u, :ints, :words)`,
      params: {
        i: 7,
        b: '9007199254740991',
        n: '12.50',
        f: 1.5,
        ok: true,
        d: '2026-11-23',
        t: '2026-11-23T10:00:00.123',
        tz: '2026-11-23T11:00:00+01:00',
        j: [1, { a: 'b' }],
        hex: '68656c6c6f',
        u: '6f1d0c2e-0000-4000-8000-000000000000',
        ints: [1, 2, 3],
        words: ['a', 'b c'],
      },
    });
    await connector.do({ sql: 'INSERT INTO kinds (i, j) VALUES (:i, :j)', params: { i: null, j: null } });
    const { rows } = await connector.do({ sql: 'SELECT * FROM kinds ORDER BY i NULLS LAST' });
    expect(rows[0]).toEqual({
      i: 7,
      b: 9007199254740991,
      n: 12.5,
      f: 1.5,
      ok: true,
      d: '2026-11-23',
      t: '2026-11-23T10:00:00.123',
      tz: '2026-11-23T10:00:00Z',
      j: [1, { a: 'b' }],
      data: 'aGVsbG8=',
      u: '6f1d0c2e-0000-4000-8000-000000000000',
      ints: [1, 2, 3],
      words: ['a', 'b c'],
    });
    expect(rows[1]).toMatchObject({ i: null, j: null });
  });

  it('takes a list for an array, as in = ANY(:ids)', async () => {
    const { connector } = connectorOf();
    const { rows } = await connector.do({
      sql: 'SELECT id FROM orders WHERE id = ANY(:ids) ORDER BY id',
      params: { ids: [1, 3] },
    });
    expect(rows).toEqual([{ id: 1 }, { id: 3 }]);
  });

  it('refuses a number it would round, and rolls back the write that gave it', async () => {
    const { connector } = connectorOf();
    const error = await failure(connector, {
      sql: 'INSERT INTO kinds (b) VALUES (9007199254740993) RETURNING b',
    });
    expect(error).toMatchObject({ code: 'PG_UNSAFE_NUMBER', column: 'b' });
    expect(error.message).toContain('cast it to text in the SQL, as b::text');
    expect(await count('kinds')).toBe(0);
    await expect(connector.do({ sql: 'SELECT 9007199254740993::bigint::text AS b' })).resolves.toMatchObject({
      row: { b: '9007199254740993' },
    });
  });

  it('refuses two columns of the same name', async () => {
    const { connector } = connectorOf();
    const error = await failure(connector, {
      sql: 'SELECT o.id, c.id FROM orders o JOIN customers c ON c.id = o.customer_id',
    });
    expect(error.code).toBe('PG_INVALID_QUERY');
    expect(error.message).toContain("two columns named 'id'");
  });

  it('gives at most maxRows rows, and fails, undoing a write, rather than load more', async () => {
    const { connector } = connectorOf({ maxRows: 2 });
    await expect(connector.do({ sql: 'SELECT id FROM orders WHERE id < 3' })).resolves.toMatchObject({ rowCount: 2 });
    const error = await failure(connector, { sql: "UPDATE orders SET status = 'x' RETURNING id" });
    expect(error.code).toBe('PG_TOO_MANY_ROWS');
    expect(await count('orders', "status = 'x'")).toBe(0);
  });
});

describe('requests', () => {
  it('needs exactly the parameters its SQL uses, with values', async () => {
    const query = byId();
    const { connector } = connectorOf({}, [query]);
    await expect(failure(connector, { query })).resolves.toMatchObject({
      code: 'PG_INVALID_REQUEST',
      message: "The request to 'shop' is not valid: its SQL uses :id, which params doesn't give",
    });
    await expect(failure(connector, { query, params: { id: 1, idd: 2 } })).resolves.toMatchObject({
      message: "The request to 'shop' is not valid: params gives idd, which its SQL doesn't use; it uses :id",
    });
    await expect(failure(connector, { query, params: { id: undefined } })).resolves.toMatchObject({
      message: "The request to 'shop' is not valid: params gives no value for id: give null for SQL's NULL",
    });
    await expect(failure(connector, { query, params: [1] })).resolves.toMatchObject({ code: 'PG_INVALID_REQUEST' });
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
      await expect(failure(connector, request)).resolves.toMatchObject({ code: 'PG_INVALID_REQUEST' });
    }
  });

  it('refuses SQL that names a parameter by position, or that Postgres refuses, saying where', async () => {
    const { connector } = connectorOf();
    await expect(failure(connector, { sql: 'SELECT * FROM orders WHERE id = $1' })).resolves.toMatchObject({
      code: 'PG_INVALID_QUERY',
      message:
        'The SQL of the step failed: It uses $1: write each parameter by name, as :id, at line 1, column 33 of its SQL',
    });
    await expect(failure(connector, { sql: 'SELECT id,\n  nope\nFROM orders' })).resolves.toMatchObject({
      code: 'PG_INVALID_QUERY',
      sqlState: '42703',
      message: 'The SQL of the step failed: column "nope" does not exist, at line 2, column 3 of its SQL',
    });
    await expect(failure(connector, { sql: '-- make one\nCREATE TABLE more (a int)' })).resolves.toMatchObject({
      code: 'PG_INVALID_QUERY',
      message:
        'The SQL of the step failed: it is not a statement the connector runs, which is a SELECT, INSERT, UPDATE, DELETE, MERGE or VALUES, at line 2, column 1 of its SQL',
    });
    await expect(failure(connector, { sql: 'BEGIN' })).resolves.toMatchObject({ code: 'PG_INVALID_QUERY' });
  });
});

describe('failures', () => {
  it('give the constraint, but no value of a row', async () => {
    const { connector, events } = connectorOf();
    const error = await failure(connector, {
      sql: 'INSERT INTO customers (name, email) VALUES (:name, :email)',
      params: { name: 'Ann', email: 'ann@example.com' },
    });
    expect(error).toMatchObject({
      code: 'PG_CONSTRAINT',
      sqlState: '23505',
      constraint: 'customers_email_key',
      table: 'customers',
    });
    expect(JSON.stringify([error.message, events.emitted])).not.toContain('ann@example.com');
    expect(events.named('call.failed')[0]).toMatchObject({ code: 'PG_CONSTRAINT', sqlState: '23505' });
  });

  it("give a value that doesn't fit its type without the value", async () => {
    const { connector, events } = connectorOf();
    const error = await failure(connector, { sql: 'SELECT :n::int AS n', params: { n: 'secret-text' } });
    expect(error).toMatchObject({ code: 'PG_INVALID_VALUE', sqlState: '22P02' });
    expect(error.message).toBe('The SQL of the step failed: invalid input syntax for type integer: "…"');
    expect(JSON.stringify(events.emitted)).not.toContain('secret-text');
  });

  it('refuses every write of a read-only connector', async () => {
    const { connector } = connectorOf({ readOnly: true });
    await expect(connector.do({ sql: 'SELECT count(*) AS n FROM orders' })).resolves.toMatchObject({ row: { n: 3 } });
    await expect(failure(connector, { sql: "UPDATE orders SET status = 'x'" })).resolves.toMatchObject({
      code: 'PG_READ_ONLY',
      sqlState: '25006',
    });
    await expect(failure(connector, { sql: "SELECT 1 AS a;\n UPDATE orders SET status = 'x'" })).resolves.toMatchObject(
      { code: 'PG_READ_ONLY' },
    );
  });

  it('time out, and leave the connector usable', async () => {
    const { connector, events } = connectorOf({ timeout: 300 });
    const error = await failure(connector, { sql: 'SELECT pg_sleep(1)' });
    expect(error).toMatchObject({
      code: 'PG_TIMEOUT',
      message: 'The SQL of the step failed: it took longer than 300 milliseconds',
    });
    expect(events.named('call.failed')[0]).toMatchObject({ code: 'PG_TIMEOUT' });
    // PGlite runs one statement at a time, so the next waits for the sleep.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await expect(connector.do({ sql: 'SELECT 1 AS one' })).resolves.toMatchObject({ row: { one: 1 } });
  }, 20_000);

  it('try a conflict Postgres rolled back again, as retryCount says', async () => {
    await admin.query("SELECT setval('flaky_calls', 1, false)");
    const once = connectorOf({ retryCount: 0 });
    await expect(failure(once.connector, { sql: 'SELECT flaky() AS ok' })).resolves.toMatchObject({
      code: 'PG_CONFLICT',
      sqlState: '40001',
    });

    await admin.query("SELECT setval('flaky_calls', 1, false)");
    const { connector, events } = connectorOf({ retryCount: 2, retryDelay: 10 });
    await expect(connector.do({ sql: 'SELECT flaky() AS ok' })).resolves.toMatchObject({ row: { ok: 1 } });
    expect(events.named('call.retried')).toEqual([
      expect.objectContaining({ attempt: 1, sqlState: '40001', sql: 'SELECT flaky() AS ok' }),
    ]);
  });

  it("try again when the database can't be reached, and then fail", async () => {
    const { connector, events } = connectorOf({ ...whereOf(await closedPort()), retryCount: 2 });
    const error = await failure(connector, { sql: 'SELECT 1' });
    expect(error.code).toBe('PG_CONNECTION');
    expect(events.named('call.retried').map(({ attempt }) => attempt)).toEqual([1, 2]);
  });

  it('give PG_CONNECTION for a server that refuses SSL', async () => {
    const { connector } = connectorOf({ ssl: 'require' });
    await expect(failure(connector, { sql: 'SELECT 1' })).resolves.toMatchObject({ code: 'PG_CONNECTION' });
  });
});

describe('a connection that is lost', () => {
  let own: Server | undefined;

  beforeEach(async () => {
    own = await startServer();
  }, 60_000);

  afterEach(async () => {
    if (own !== undefined) {
      await stopServer(own, 'SIGKILL');
    }
  });

  function ownServer(): Server {
    if (own === undefined) {
      throw new Error('The server did not start');
    }
    return own;
  }

  it('while it is idle is reported, and does not end the process', async () => {
    const { connector, events } = connectorOf(whereOf(ownServer().port));
    await connector.do({ sql: 'SELECT 1' });
    await stopServer(ownServer(), 'SIGKILL');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(events.named('connection.lost').length).toBeGreaterThan(0);
  }, 20_000);

  it('while it runs is tried again, since its transaction ended with it', async () => {
    const { connector, events } = connectorOf({ ...whereOf(ownServer().port), retryCount: 1 });
    const run = failure(connector, { sql: 'SELECT pg_sleep(5)' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await stopServer(ownServer(), 'SIGKILL');
    await expect(run).resolves.toMatchObject({ code: 'PG_CONNECTION' });
    expect(events.named('call.retried')).toHaveLength(1);
  }, 20_000);
});

describe('PostgresConnector.checkQueries', () => {
  it('has Postgres check every query when the service starts', async () => {
    const { connector, events } = connectorOf({}, [
      byId(),
      new PostgresQuery('all', undefined, 'SELECT 1;\n SELECT 2'),
    ]);
    await connector.checkQueries();
    expect(events.named('queries.checked')[0]).toMatchObject({ count: 2 });
  });

  it('names the query that Postgres refuses, and where in its SQL', async () => {
    const broken = new PostgresQuery('broken', undefined, 'SELECT id\nFROM orderz');
    const { connector } = connectorOf({}, [byId(), broken]);
    const error = await connector.checkQueries().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(PostgresConnectorError);
    expect(error).toMatchObject({
      code: 'PG_INVALID_QUERY',
      query: 'broken',
      message:
        "PostgresConnector 'shop': the query 'broken' is not valid: relation \"orderz\" does not exist, at line 2, column 6 of its SQL",
    });
  });

  it("stops the start when the database can't be reached, saying how to start without it", async () => {
    const { connector } = connectorOf(whereOf(await closedPort()), [byId()]);
    await expect(connector.checkQueries()).rejects.toThrow(
      /^PostgresConnector 'shop' can't check its queries, since the database can't be reached: .*With verify = false, the service starts without checking them$/,
    );
  });

  it('checks nothing without verify, or without queries', async () => {
    const { connector, events } = connectorOf({ ...whereOf(await closedPort()), verify: false }, [byId()]);
    await connector.checkQueries();
    await connectorOf().connector.checkQueries();
    expect(events.emitted).toEqual([]);
  });
});

describe('the connector', () => {
  it('describes itself, and its queries', () => {
    const { connector } = connectorOf();
    expect([connector.getType(), connector.getId(), connector.getDescription(), connector.getConfig()]).toEqual([
      'PostgresConnector',
      'shop',
      'The shop',
      expect.objectContaining(where),
    ]);
    const source = { file: 'shop.tess', importChain: [], line: 8, column: 4 };
    const query = new PostgresQuery('one', 'One', 'SELECT 1', { source });
    expect([query.getId(), query.getDescription(), query.getSource(), byId().getSource()]).toEqual([
      'one',
      'One',
      source,
      undefined,
    ]);
  });

  it('refuses settings that are not valid', () => {
    const events = new Events();
    const make = (config: PostgresConnectorConfig) => () => new PostgresConnector('db', 'Db', config, [], events);
    for (const [config, field] of [
      [{ connectionString: 'postgresql://localhost/db', host: 'x' }, 'host'],
      [{}, 'host'],
      [{ host: 'h', ssl: 'sometimes' }, 'ssl'],
      [{ host: 'h', sslCa: 'pem' }, 'sslCa'],
      [{ connectionString: 'postgresql://localhost/db?sslmode=require', ssl: 'verify' }, 'ssl'],
      [{ host: 'h', timeout: 0 }, 'timeout'],
      [{ host: 'h', retryCount: 1.5 }, 'retryCount'],
      [{ host: 'h', port: 'five' }, 'port'],
      [{ host: 'h', readOnly: 'yes' }, 'readOnly'],
    ] as [PostgresConnectorConfig, string][]) {
      let caught: unknown;
      try {
        make(config)();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(PostgresConnectorConfigError);
      expect((caught as PostgresConnectorConfigError).field).toBe(field);
    }
  });

  it('takes a connection string, its sslmode, and every kind of ssl', async () => {
    const events = new Events();
    for (const config of [
      { connectionString: 'postgresql://localhost/db?sslmode=disable' },
      { host: 'h', ssl: 'verify', sslCa: '-----BEGIN CERTIFICATE-----' },
      { host: 'h', ssl: 'disable' },
    ] as PostgresConnectorConfig[]) {
      await new PostgresConnector('db', 'Db', config, [], events).close();
    }
  });

  it('closes once, and runs nothing after', async () => {
    const { connector } = connectorOf();
    await connector.close();
    await connector.close();
    await expect(failure(connector, { sql: 'SELECT 1' })).resolves.toMatchObject({ code: 'PG_CONNECTION' });
  });
});

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  // Where the script defines the connector and its query: lines 4 and 9, as
  // an editor counts.
  const source: SourceLocation = { file: 'shop.tess', importChain: [], line: 3, column: 2 };
  const querySource: SourceLocation = { file: 'shop.tess', importChain: [], line: 8, column: 4 };

  function traced(
    telemetry: RecordingTelemetry,
    queries: PostgresQuery[] = [],
    config: Partial<PostgresConnectorConfig> = {},
    options: { source?: SourceLocation } = { source },
  ): PostgresConnector {
    const connector = new PostgresConnector(
      'shop',
      'The shop',
      { ...where, ...config },
      queries,
      new Events(),
      telemetry.handle('PostgresConnector', 'shop'),
      options,
    );
    connectors.push(connector);
    return connector;
  }

  const sourcedById = () =>
    new PostgresQuery('order-by-id', 'One order', 'SELECT id, status, total FROM orders WHERE id = :id', {
      source: querySource,
    });

  it("runs a query in a span of the connector's, which holds a client span of the query, with its SQL and none of its values", async () => {
    const telemetry = new RecordingTelemetry();
    const query = sourcedById();
    const connector = traced(telemetry, [query]);
    await telemetry
      .handle('ConnectorStep', 'find')
      .span('ConnectorStep(find)', {}, () => connector.do({ query, params: { id: 1 } }));

    const [step, call, attempt] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(3);
    expect(call).toEqual(
      expect.objectContaining({
        name: 'PostgresConnector(@shop)',
        kind: 'internal',
        parentSpanId: step?.spanId,
        attributes: {
          'tessere.component.type': 'PostgresConnector',
          'tessere.component.id': 'shop',
          'tessere.block.type': 'PostgresConnector',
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
    expect(attempt?.attributes).toMatchObject({
      'tessere.component.type': 'PostgresConnector',
      'tessere.component.id': 'shop',
      'tessere.block.type': 'Query',
      'tessere.block.id': 'order-by-id',
      'code.file.path': 'shop.tess',
      'code.line.number': 9,
      'db.system.name': 'postgresql',
      'db.operation.name': 'SELECT',
      'db.query.text': 'SELECT id, status, total FROM orders WHERE id = $1',
      'server.port': expect.any(Number) as unknown,
      'tessere.query.id': 'order-by-id',
    });
    expect(JSON.stringify(attempt?.attributes)).not.toContain('"1"');
  });

  it("runs SQL that a step gives in a client span of the connector's for each attempt, and several statements a batch", async () => {
    const telemetry = new RecordingTelemetry();
    const connector = traced(telemetry);
    await telemetry.handle('ConnectorStep', 'count').span('ConnectorStep(count)', {}, () =>
      connector.do({
        sql: 'SELECT count(*) AS n FROM orders WHERE customer_id = :customer',
        params: { customer: 1 },
      }),
    );
    await connector.do({ sql: 'SELECT 1;\n SELECT 2' });

    const [step, single, batch] = telemetry.spans;
    expect(telemetry.spans).toHaveLength(3);
    expect(single).toEqual(
      expect.objectContaining({ name: 'PostgresConnector(@shop)', kind: 'client', parentSpanId: step?.spanId }),
    );
    expect(single?.attributes).toMatchObject({
      'tessere.block.type': 'PostgresConnector',
      'tessere.block.id': 'shop',
      'code.file.path': 'shop.tess',
      'code.line.number': 4,
      'db.operation.name': 'SELECT',
    });
    expect(single?.attributes).not.toHaveProperty('tessere.query.id');
    expect(batch).toEqual(expect.objectContaining({ name: 'PostgresConnector(@shop)', kind: 'client' }));
    expect(batch?.attributes).toMatchObject({ 'db.operation.name': 'BATCH', 'db.operation.batch.size': 2 });
  });

  it("gives each attempt of a query a span of its own, inside the call's", async () => {
    await admin.query("SELECT setval('flaky_calls', 1, false)");
    const telemetry = new RecordingTelemetry();
    const query = new PostgresQuery('flaky', undefined, 'SELECT flaky() AS ok', { source: querySource });
    const connector = traced(telemetry, [query], { retryCount: 1 });

    await expect(connector.do({ query })).resolves.toMatchObject({ row: { ok: 1 } });

    const [call, ...attempts] = telemetry.spans;
    expect([call?.name, call?.kind, call?.failure]).toEqual(['PostgresConnector(@shop)', 'internal', undefined]);
    expect(
      attempts.map(({ name, kind, parentSpanId, failure, attributes }) => [
        name,
        kind,
        parentSpanId === call?.spanId,
        failure?.type,
        attributes['db.response.status_code'],
      ]),
    ).toEqual([
      ['Query(@flaky)', 'client', true, 'PG_CONFLICT', '40001'],
      ['Query(@flaky)', 'client', true, undefined, undefined],
    ]);
  });

  it("fails each attempt's span whose connection can't be had, and the call's", async () => {
    const telemetry = new RecordingTelemetry();
    const query = sourcedById();
    const unreachable = { ...whereOf(await closedPort()), retryCount: 1 };
    const connector = traced(telemetry, [query], unreachable);

    await expect(connector.do({ query, params: { id: 1 } })).rejects.toMatchObject({ code: 'PG_CONNECTION' });
    await expect(connector.do({ sql: 'SELECT 1' })).rejects.toMatchObject({ code: 'PG_CONNECTION' });

    expect(telemetry.spans.map(({ name, kind, failure }) => [name, kind, failure?.type])).toEqual([
      ['PostgresConnector(@shop)', 'internal', 'PG_CONNECTION'],
      ['Query(@order-by-id)', 'client', 'PG_CONNECTION'],
      ['Query(@order-by-id)', 'client', 'PG_CONNECTION'],
      ['PostgresConnector(@shop)', 'client', 'PG_CONNECTION'],
      ['PostgresConnector(@shop)', 'client', 'PG_CONNECTION'],
    ]);
    expect(telemetry.spans.every(({ endTime }) => endTime !== undefined)).toBe(true);
    // An attempt that had no connection has no duration of an operation.
    expect(telemetry.values('db.client.operation.duration')).toEqual([]);
    expect(telemetry.values('db.client.connection.wait_time')).toHaveLength(4);
  });

  it('starts the span of an attempt before it has a connection, so that the wait for one is inside it', async () => {
    const telemetry = new RecordingTelemetry();
    const connector = traced(telemetry, [], { poolSize: 1 });

    await Promise.all([connector.do({ sql: 'SELECT pg_sleep(0.3)' }), connector.do({ sql: 'SELECT 1' })]);

    const [first, second] = telemetry.spans;
    // The second attempt waited for the one connection, which the first
    // held, inside its span.
    expect(second?.startTime).toBeLessThan(first?.endTime ?? 0);
    expect((second?.endTime ?? 0) - (second?.startTime ?? 0)).toBeGreaterThanOrEqual(200);
    const waits = telemetry.values('db.client.connection.wait_time').map(({ value }) => value);
    expect(Math.max(...waits)).toBeGreaterThanOrEqual(200);
    // The operation is measured from when it has its connection.
    const durations = telemetry.values('db.client.operation.duration').map(({ value }) => value);
    expect(Math.min(...durations)).toBeLessThan(200);
  });

  it("fails the span of a call of a query that it refuses, which runs nothing and has no query's span", async () => {
    const telemetry = new RecordingTelemetry();
    const query = sourcedById();
    const connector = traced(telemetry, [query]);

    await expect(connector.do({ query, params: {} })).rejects.toMatchObject({ code: 'PG_INVALID_REQUEST' });

    expect(telemetry.spans.map(({ name, failure }) => [name, failure?.type])).toEqual([
      ['PostgresConnector(@shop)', 'PG_INVALID_REQUEST'],
    ]);
  });

  it("fails the span of an operation that fails, with the connector's code and Postgres's SQLSTATE", async () => {
    const telemetry = new RecordingTelemetry();
    const connector = traced(telemetry);
    await expect(connector.do({ sql: 'SELECT id FROM orderz' })).rejects.toBeInstanceOf(PostgresConnectorError);
    const [span] = telemetry.spans;
    expect(span?.name).toBe('PostgresConnector(@shop)');
    expect(span?.failure?.type).toMatch(/^PG_/);
    expect(span?.attributes['db.response.status_code']).toBe('42P01');
    expect(telemetry.values('db.client.operation.duration')[0]?.attributes).toMatchObject({
      'error.type': span?.failure?.type,
      'db.response.status_code': '42P01',
      'tessere.component.id': 'shop',
    });
  });

  it("names each span the same way for every call, and a connector's made in code without a place", async () => {
    const telemetry = new RecordingTelemetry();
    const query = byId();
    const connector = traced(telemetry, [query], {}, {});

    await connector.do({ query, params: { id: 1 } });
    await connector.do({ query, params: { id: 2 } });

    expect(telemetry.spans.map(({ name }) => name)).toEqual([
      'PostgresConnector(@shop)',
      'Query(@order-by-id)',
      'PostgresConnector(@shop)',
      'Query(@order-by-id)',
    ]);
    expect(telemetry.spans.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain('code.line.number');
  });

  it('records the durations of operations and of the waits for a connection, and observes the pool', async () => {
    const telemetry = new RecordingTelemetry();
    const query = byId();
    const connector = traced(telemetry, [query]);
    await connector.do({ query, params: { id: 1 } });

    expect(telemetry.values('db.client.operation.duration').map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ 'db.operation.name': 'SELECT', 'tessere.query.id': 'order-by-id' }),
    ]);
    expect(telemetry.values('db.client.operation.duration')[0]?.attributes).not.toHaveProperty('tessere.block.type');
    expect(telemetry.values('db.client.connection.wait_time').map(({ attributes }) => attributes)).toEqual([
      { 'db.client.connection.pool.name': 'shop' },
    ]);
    telemetry.collect();
    expect(telemetry.values('db.client.connection.count').map(({ value, attributes }) => [value, attributes])).toEqual([
      [1, { 'db.client.connection.pool.name': 'shop', 'db.client.connection.state': 'idle' }],
      [0, { 'db.client.connection.pool.name': 'shop', 'db.client.connection.state': 'used' }],
    ]);
    expect(telemetry.values('db.client.connection.pending_requests').map(({ value }) => value)).toEqual([0]);
  });

  it('records no telemetry while it is off', async () => {
    // Handles that are off still record what they are asked for; this covers
    // the wait for a connection and the pool's observers too.
    const telemetry = new RecordingTelemetry(false);
    const query = sourcedById();
    const connector = traced(telemetry, [query]);
    await expect(connector.do({ query, params: { id: 1 } })).resolves.toMatchObject({
      rowCount: 1,
      row: { id: 1, status: 'open', total: 12.5 },
    });
    await expect(connector.do({ sql: 'SELECT 1 AS one' })).resolves.toMatchObject({ row: { one: 1 } });
    telemetry.collect();
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });
});

describe('capture of calls (OBS-014)', () => {
  function captured(telemetry: RecordingTelemetry, queries: PostgresQuery[] = [], config = {}): PostgresConnector {
    const connector = new PostgresConnector(
      'shop',
      'The shop',
      { ...where, ...config },
      queries,
      new Events(),
      telemetry.handle('PostgresConnector', 'shop'),
    );
    connectors.push(connector);
    return connector;
  }

  const ADD = 'INSERT INTO customers (name, email) VALUES (:name, :email)';

  it("captures the values of a query's parameters by name on each attempt's span, and no row", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'], when: 'always' });
    const query = byId();
    await captured(telemetry, [query]).do({ query, params: { id: 1 } });
    await captured(telemetry).do({ sql: ADD, params: { name: 'Cy', email: null } });

    const [call, attempt, own] = telemetry.spans;
    expect(call?.captured).toEqual([]);
    expect(attempt?.name).toBe('Query(@order-by-id)');
    expect(attempt?.attributes['db.query.parameter.id']).toBe(1);
    expect(attempt?.captured.map(({ kind }) => kind)).toEqual(['calls']);
    expect(own?.attributes).toMatchObject({ 'db.query.parameter.name': 'Cy', 'db.query.parameter.email': 'null' });
    expect(JSON.stringify(attempt?.attributes)).not.toContain('open');
    expect(Object.keys(own?.attributes ?? {})).not.toContain('tessere.error.causes');
  });

  it("captures under 'failed' only on an attempt that failed, with the causes of Postgres's error", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    const connector = captured(telemetry);
    await connector.do({ sql: ADD, params: { name: 'Cy', email: 'cy@example.com' } });
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    await expect(connector.do({ sql: ADD, params: { name: 'Ann', email: 'ann@example.com' } })).rejects.toMatchObject({
      code: 'PG_CONSTRAINT',
    });

    const [succeeded, failed] = telemetry.spans;
    expect(Object.keys(succeeded?.attributes ?? {}).filter((name) => name.startsWith('db.query.parameter'))).toEqual(
      [],
    );
    expect(failed?.attributes).toMatchObject({
      'db.query.parameter.name': 'Ann',
      'db.query.parameter.email': 'ann@example.com',
      'tessere.error.causes': [expect.stringMatching(/duplicate key/)],
    });
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it("captures the causes of a connection that can't be had, and none of the connector's own errors", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['calls'] });
    await expect(
      captured(telemetry, [], whereOf(await closedPort())).do({ sql: 'SELECT 1', params: {} }),
    ).rejects.toMatchObject({ code: 'PG_CONNECTION' });
    await expect(
      captured(telemetry, [], { maxRows: 1 }).do({ sql: 'SELECT id FROM orders WHERE id > :id', params: { id: 0 } }),
    ).rejects.toMatchObject({ code: 'PG_TOO_MANY_ROWS' });

    const [unreachable, tooMany] = telemetry.spans;
    expect(unreachable?.attributes['tessere.error.causes']).toEqual(
      expect.arrayContaining([expect.stringMatching(/ECONNREFUSED/)]),
    );
    expect(tooMany?.attributes).toMatchObject({ 'db.query.parameter.id': 0 });
    expect(tooMany?.attributes).not.toHaveProperty(['tessere.error.causes']);
  });

  it('keeps and builds nothing while calls are not captured, or telemetry is off', async () => {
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
