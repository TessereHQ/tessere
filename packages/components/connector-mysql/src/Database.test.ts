import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import mysql from 'mysql2/promise';
import { MysqlConnectorError } from './Errors';
import { MysqlConnector } from './MysqlConnector';
import type { MysqlConnectorConfig, MysqlConnectorRequest } from './MysqlConnector';
import { MysqlQuery } from './MysqlQuery';

// The connector against MySQL itself, 8.0 or later: the database
// TESSERE_TEST_MYSQL_URL names, as mysql://user:password@host:3306/database,
// whose tables tessere_customers, tessere_orders and tessere_kinds these
// tests replace. Without it, they are skipped: MySQL has no server that runs
// inside the tests, as Postgres has PGlite. The database of
// examples/hello-mysql serves, with the user that owns it:
//   TESSERE_TEST_MYSQL_URL=mysql://shop:hello@127.0.0.1:3306/shop npm test connector-mysql

const url = process.env.TESSERE_TEST_MYSQL_URL;
const suite = url === undefined ? describe.skip : describe;

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
  }
}

suite('MysqlConnector against MySQL', () => {
  let admin: mysql.Connection;
  const connectors: MysqlConnector[] = [];

  beforeAll(async () => {
    admin = await mysql.createConnection({ uri: url ?? '', multipleStatements: true, timezone: 'Z' });
    await admin.query(`
      SET time_zone = '+00:00';
      DROP TABLE IF EXISTS tessere_orders, tessere_customers, tessere_kinds;
      CREATE TABLE tessere_customers (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(200) NOT NULL UNIQUE
      );
      CREATE TABLE tessere_orders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        customer_id INT NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'open',
        total DECIMAL(12, 2) NOT NULL,
        created_at TIMESTAMP(3) NOT NULL DEFAULT '2026-11-23 10:00:00.000',
        CONSTRAINT tessere_orders_customer FOREIGN KEY (customer_id) REFERENCES tessere_customers (id)
      );
      CREATE TABLE tessere_kinds (
        i INT, b BIGINT, n DECIMAL(30, 10), f FLOAT, d DATE, t DATETIME(3), tz TIMESTAMP(3) NULL,
        j JSON, data VARBINARY(10), bits BIT(8), notes TEXT
      );
    `);
  }, 30_000);

  afterAll(async () => {
    await admin.query('DROP TABLE IF EXISTS tessere_orders, tessere_customers, tessere_kinds');
    await admin.end();
  });

  beforeEach(async () => {
    await admin.query(`
      SET FOREIGN_KEY_CHECKS = 0;
      TRUNCATE tessere_orders;
      TRUNCATE tessere_customers;
      TRUNCATE tessere_kinds;
      SET FOREIGN_KEY_CHECKS = 1;
      INSERT INTO tessere_customers (name, email) VALUES ('Ann', 'ann@example.com'), ('Bob', 'bob@example.com');
      INSERT INTO tessere_orders (customer_id, status, total) VALUES (1, 'open', 12.50), (1, 'paid', 30), (2, 'open', 7.25);
    `);
  });

  afterEach(async () => {
    await Promise.all(connectors.splice(0).map((connector) => connector.close()));
  });

  function connectorOf(config: Partial<MysqlConnectorConfig> = {}, queries: MysqlQuery[] = []) {
    const events = new Events();
    const connector = new MysqlConnector(
      'shop',
      'The shop',
      { connectionString: url ?? '', ...config },
      queries,
      events,
    );
    connectors.push(connector);
    return { connector, events };
  }

  async function failure(connector: MysqlConnector, request: MysqlConnectorRequest): Promise<MysqlConnectorError> {
    try {
      await connector.do(request);
    } catch (error) {
      if (error instanceof MysqlConnectorError) {
        return error;
      }
      throw error;
    }
    throw new Error('The request did not fail');
  }

  async function count(table: string, where = 'TRUE'): Promise<number> {
    const [rows] = await admin.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`);
    return Number((rows as { n: number }[])[0]?.n);
  }

  it('runs one of its queries, and gives its rows as JSON data', async () => {
    const query = new MysqlQuery(
      'order-by-id',
      undefined,
      'SELECT id, status, total, created_at FROM tessere_orders WHERE id = :id',
    );
    const { connector } = connectorOf({}, [query]);
    await connector.checkQueries();
    await expect(connector.do({ query, params: { id: 1 } })).resolves.toEqual({
      rows: [{ id: 1, status: 'open', total: 12.5, created_at: '2026-11-23T10:00:00.000Z' }],
      rowCount: 1,
      row: { id: 1, status: 'open', total: 12.5, created_at: '2026-11-23T10:00:00.000Z' },
      insertId: null,
    });
    await expect(connector.do({ query, params: { id: 99 } })).resolves.toMatchObject({ row: null });
  });

  it('gives the id an insert made, and reads it back in the same transaction', async () => {
    const { connector } = connectorOf();
    await expect(
      connector.do({
        sql: 'INSERT INTO tessere_orders (customer_id, total) VALUES (:customer, :total)',
        params: { customer: 2, total: 9.99 },
      }),
    ).resolves.toMatchObject({ rowCount: 1, insertId: 4 });
    const sql =
      'INSERT INTO tessere_orders (customer_id, total) VALUES (:customer, :total);\n SELECT id, total FROM tessere_orders WHERE id = LAST_INSERT_ID()';
    await expect(connector.do({ sql, params: { customer: 1, total: 1 } })).resolves.toMatchObject({
      row: { id: 5, total: 1 },
    });
  });

  it('rolls back every statement of a text when one fails', async () => {
    const { connector } = connectorOf();
    const error = await failure(connector, {
      sql: 'DELETE FROM tessere_orders WHERE customer_id = :customer;\n INSERT INTO tessere_orders (customer_id, total) VALUES (:missing, 1)',
      params: { customer: 1, missing: 999 },
    });
    expect(error).toMatchObject({ code: 'MYSQL_CONSTRAINT', errno: 1452, constraint: 'tessere_orders_customer' });
    expect(await count('tessere_orders')).toBe(3);
  });

  it('converts each type, and refuses a number it would round', async () => {
    const { connector } = connectorOf();
    await connector.do({
      sql: "INSERT INTO tessere_kinds VALUES (:i, :b, :n, :f, :d, :t, :tz, :j, UNHEX(:hex), b'101', :notes)",
      params: {
        i: 7,
        b: '9007199254740991',
        n: '12.50',
        f: 0.1,
        d: '2026-11-23',
        t: '2026-11-23 10:00:00.123',
        tz: '2026-11-23 10:00:00.123',
        j: [1, { a: 'b' }],
        hex: '6869',
        notes: 'text',
      },
    });
    await expect(connector.do({ sql: 'SELECT * FROM tessere_kinds' })).resolves.toMatchObject({
      row: {
        i: 7,
        b: 9007199254740991,
        n: 12.5,
        f: 0.1,
        d: '2026-11-23',
        t: '2026-11-23T10:00:00.123',
        tz: '2026-11-23T10:00:00.123Z',
        j: [1, { a: 'b' }],
        data: 'aGk=',
        bits: 5,
        notes: 'text',
      },
    });
    await expect(failure(connector, { sql: 'SELECT 9007199254740993 AS b' })).resolves.toMatchObject({
      code: 'MYSQL_UNSAFE_NUMBER',
    });
    await expect(
      connector.do({
        sql: 'SELECT id FROM tessere_orders WHERE id MEMBER OF (CAST(:ids AS JSON)) ORDER BY id',
        params: { ids: [1, 3] },
      }),
    ).resolves.toMatchObject({
      rows: [{ id: 1 }, { id: 3 }],
    });
  });

  it('gives a constraint and a type error without the values', async () => {
    const { connector, events } = connectorOf();
    await expect(
      failure(connector, {
        sql: 'INSERT INTO tessere_customers (name, email) VALUES (:name, :email)',
        params: { name: 'Ann', email: 'ann@example.com' },
      }),
    ).resolves.toMatchObject({ code: 'MYSQL_CONSTRAINT', errno: 1062 });
    await expect(
      failure(connector, { sql: 'INSERT INTO tessere_kinds (i) VALUES (:i)', params: { i: 'secret-text' } }),
    ).resolves.toMatchObject({ code: 'MYSQL_INVALID_VALUE' });
    expect(JSON.stringify(events.emitted)).not.toMatch(/ann@example\.com|secret-text/);
  });

  it('refuses every write of a read-only connector, and more than maxRows rows', async () => {
    const reader = connectorOf({ readOnly: true });
    await expect(reader.connector.do({ sql: 'SELECT COUNT(*) AS n FROM tessere_orders' })).resolves.toMatchObject({
      row: { n: 3 },
    });
    await expect(failure(reader.connector, { sql: "UPDATE tessere_orders SET status = 'x'" })).resolves.toMatchObject({
      code: 'MYSQL_READ_ONLY',
    });
    const few = connectorOf({ maxRows: 2 });
    await expect(failure(few.connector, { sql: 'SELECT id FROM tessere_orders' })).resolves.toMatchObject({
      code: 'MYSQL_TOO_MANY_ROWS',
    });
  });

  it('names a query that MySQL refuses when the service starts', async () => {
    const { connector } = connectorOf({}, [new MysqlQuery('broken', undefined, 'SELECT id FROM tessere_orderz')]);
    await expect(connector.checkQueries()).rejects.toMatchObject({
      code: 'MYSQL_INVALID_QUERY',
      query: 'broken',
      errno: 1146,
    });
  });

  it('stops a write that takes too long, which changes nothing', async () => {
    const { connector } = connectorOf({ timeout: 300 });
    await expect(
      failure(connector, { sql: "UPDATE tessere_orders SET status = IF(SLEEP(2) = 0, 'slept', 'woken')" }),
    ).resolves.toMatchObject({ code: 'MYSQL_TIMEOUT' });
    expect(await count('tessere_orders', "status IN ('slept', 'woken')")).toBe(0);
    await expect(connector.do({ sql: 'SELECT 1 AS one' })).resolves.toMatchObject({ row: { one: 1 } });
  }, 20_000);
});
