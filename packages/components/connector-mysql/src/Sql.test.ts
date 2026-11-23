import { describe, expect, it } from '@jest/globals';
import { MysqlQueryError } from './Errors';
import { MysqlQuery } from './MysqlQuery';
import { lineAndColumn, originOf, parseSql, SqlError } from './Sql';

function statements(source: string): { text: string; names: readonly string[] }[] {
  return parseSql(source).statements.map(({ text, names }) => ({ text, names }));
}

function failure(source: string): SqlError {
  try {
    parseSql(source);
  } catch (error) {
    if (error instanceof SqlError) {
      return error;
    }
    throw error;
  }
  throw new Error('The SQL was read');
}

describe('parseSql', () => {
  it('writes each named parameter as ?, giving a name used twice twice', () => {
    expect(statements('SELECT * FROM orders WHERE id = :id OR parent = :id AND status = :status')).toEqual([
      { text: 'SELECT * FROM orders WHERE id = ? OR parent = ? AND status = ?', names: ['id', 'id', 'status'] },
    ]);
  });

  it('finds no parameter in strings, quoted names and comments', () => {
    const source = [
      "SELECT ':a', 'it\\'s :b', 'it''s :c', \":d\", `col:e`",
      '# :f',
      '-- :g',
      '/* :h */ /*+ BKA(t) */ FROM t WHERE x = :k AND y := 1',
    ].join('\n');
    const [statement] = parseSql(source).statements;
    expect(statement?.names).toEqual(['k']);
    expect(statement?.text).toContain("'it\\'s :b'");
  });

  it('reads -- as a comment only before a space, as MySQL does', () => {
    expect(statements('SELECT 1--:x\n')).toEqual([{ text: 'SELECT 1--?', names: ['x'] }]);
    expect(statements('SELECT 1 -- :x')).toEqual([{ text: 'SELECT 1 -- :x', names: [] }]);
  });

  it("doesn't take a colon after a word for a parameter", () => {
    expect(statements('SELECT a:b FROM t WHERE (:x)')).toEqual([{ text: 'SELECT a:b FROM t WHERE (?)', names: ['x'] }]);
  });

  it('splits statements, and drops empty ones', () => {
    const sql = parseSql(
      'INSERT INTO orders (customer_id) VALUES (:customer);;\n SELECT * FROM orders WHERE id = LAST_INSERT_ID();\n -- done\n',
    );
    expect(sql.statements.map(({ text, names }) => ({ text, names }))).toEqual([
      { text: 'INSERT INTO orders (customer_id) VALUES (?)', names: ['customer'] },
      { text: 'SELECT * FROM orders WHERE id = LAST_INSERT_ID()', names: [] },
    ]);
    expect(sql.names).toEqual(['customer']);
  });

  it('takes statements that read and write rows, in any case, and in parentheses', () => {
    for (const source of [
      'select 1',
      '(SELECT 1) UNION (SELECT 2)',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'INSERT INTO t VALUES (1)',
      'REPLACE INTO t VALUES (1)',
      'UPDATE t SET a = 1',
      'DELETE FROM t',
      'VALUES ROW(1)',
      'TABLE t',
      '/* why */ SELECT 1',
    ]) {
      expect(() => parseSql(source)).not.toThrow();
    }
  });

  it('refuses every other statement, which MySQL could commit on its own, saying where', () => {
    const error = failure('SELECT 1;\n  DROP TABLE orders');
    expect(error.message).toBe(
      'It is not a statement the connector runs, which is a SELECT, INSERT, UPDATE, DELETE, REPLACE, WITH, VALUES or TABLE',
    );
    expect(lineAndColumn('SELECT 1;\n  DROP TABLE orders', error.index)).toEqual({ line: 2, column: 3 });
    for (const source of ['START TRANSACTION', 'SET @a = 1', 'CALL p()', 'LOAD DATA INFILE "x" INTO TABLE t']) {
      expect(() => parseSql(source)).toThrow(SqlError);
    }
  });

  it("refuses a statement that writes a file on the database's host", () => {
    expect(failure("SELECT * FROM t INTO OUTFILE '/tmp/t'").message).toBe(
      "It writes a file on the database's host, with INTO OUTFILE",
    );
    expect(failure("SELECT * FROM t INTO\n DUMPFILE '/tmp/t'").message).toContain('INTO DUMPFILE');
    expect(() => parseSql("SELECT 'INTO OUTFILE' FROM t")).not.toThrow();
  });

  it('knows where each character was, for errors', () => {
    const source = 'SELECT a\nFROM t\nWHERE b = :name AND nope = 1';
    const [statement] = parseSql(source).statements;
    if (statement === undefined) {
      throw new Error('Expected a statement');
    }
    expect(lineAndColumn(source, originOf(statement, statement.text.indexOf('nope')))).toEqual({ line: 3, column: 21 });
    expect(source[originOf(statement, statement.text.indexOf('?'))]).toBe(':');
  });

  it('refuses positional parameters, comments MySQL runs, and what is not closed', () => {
    expect(failure('SELECT * FROM t WHERE id = ?').message).toBe('It uses ?: write each parameter by name, as :id');
    expect(failure('SELECT /*!80000 1, */ 2').message).toBe(
      'It has a comment MySQL runs, /*! ... */: write its SQL as SQL',
    );
    expect(failure(' ; # nothing').message).toBe('It holds no statement');
    expect(failure(':x').message).toBe('It has a parameter, but no statement');
    expect(failure("SELECT 'open").message).toBe('A string is not closed');
    expect(failure('SELECT `open').message).toBe('A quoted name is not closed');
    expect(failure('SELECT 1 /* open').message).toBe('A comment is not closed');
  });
});

describe('MysqlQuery', () => {
  it('reads its SQL when it is built', () => {
    const query = new MysqlQuery('order', 'One order', 'SELECT * FROM orders WHERE id = :id');
    expect([query.getId(), query.getDescription(), query.sql.names]).toEqual(['order', 'One order', ['id']]);
  });

  it('names itself, and where in its SQL, when the SQL cannot be read', () => {
    let error: unknown;
    try {
      new MysqlQuery('order', undefined, 'SELECT *\nFROM orders WHERE id = ?');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(MysqlQueryError);
    expect(error).toMatchObject({
      message:
        "The query 'order' can't be read: It uses ?: write each parameter by name, as :id, at line 2, column 24 of its SQL",
      id: 'order',
      line: 2,
      column: 24,
    });
  });
});
