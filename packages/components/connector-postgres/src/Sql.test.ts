import { describe, expect, it } from '@jest/globals';
import { PostgresQueryError } from './Errors';
import { PostgresQuery } from './PostgresQuery';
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
  it('writes each named parameter as $n, a name used twice as one', () => {
    expect(statements('SELECT * FROM orders WHERE id = :id OR parent = :id AND status = :status')).toEqual([
      { text: 'SELECT * FROM orders WHERE id = $1 OR parent = $1 AND status = $2', names: ['id', 'status'] },
    ]);
  });

  it('keeps casts, and parameters before them', () => {
    expect(statements('SELECT :id::bigint, total::text FROM t')).toEqual([
      { text: 'SELECT $1::bigint, total::text FROM t', names: ['id'] },
    ]);
  });

  it('finds no parameter in strings, quoted names, dollar quotes and comments', () => {
    const source = [
      "SELECT ':a', E'it\\'s :b', 'it''s :c', \"col:d\", $$ :e $$, $fn$ :f; $fn$",
      '-- :g',
      '/* :h /* nested :i */ :j */ FROM t WHERE x = :k',
    ].join('\n');
    const [statement] = parseSql(source).statements;
    expect(statement?.names).toEqual(['k']);
    expect(statement?.text).toContain("E'it\\'s :b'");
  });

  it("doesn't take a colon after a word, as in an array's slice, for a parameter", () => {
    expect(statements('SELECT tags[1:n], tags[lo:hi] FROM t WHERE (:x)')).toEqual([
      { text: 'SELECT tags[1:n], tags[lo:hi] FROM t WHERE ($1)', names: ['x'] },
    ]);
  });

  it('splits statements, numbering the parameters of each, and drops empty ones', () => {
    const sql = parseSql(
      'DELETE FROM items WHERE cart = :cart;;\n DELETE FROM carts WHERE id = :cart AND owner = :owner;\n -- done\n',
    );
    expect(sql.statements.map(({ text, names }) => ({ text, names }))).toEqual([
      { text: 'DELETE FROM items WHERE cart = $1', names: ['cart'] },
      { text: 'DELETE FROM carts WHERE id = $1 AND owner = $2', names: ['cart', 'owner'] },
    ]);
    expect(sql.names).toEqual(['cart', 'owner']);
  });

  it('knows where the first word of a statement is, after comments', () => {
    const [statement] = parseSql('  -- note\n  /* more */ CREATE TABLE t (a int)').statements;
    expect(statement?.text.slice(statement.start)).toBe('CREATE TABLE t (a int)');
  });

  it('knows where each character was, for errors', () => {
    const source = 'SELECT a\nFROM t\nWHERE b = :name AND nope = 1';
    const [statement] = parseSql(source).statements;
    if (statement === undefined) {
      throw new Error('Expected a statement');
    }
    const at = statement.text.indexOf('nope');
    expect(lineAndColumn(source, originOf(statement, at))).toEqual({ line: 3, column: 21 });
    expect(source[originOf(statement, statement.text.indexOf('$1'))]).toBe(':');
  });

  it('refuses positional parameters, saying how to write them', () => {
    expect(failure('SELECT * FROM t WHERE id = $1').message).toBe('It uses $1: write each parameter by name, as :id');
    expect(statements('SELECT a$1 FROM t')).toEqual([{ text: 'SELECT a$1 FROM t', names: [] }]);
  });

  it('refuses a text without a statement, and what is not closed', () => {
    expect(failure(' ; -- nothing').message).toBe('It holds no statement');
    expect(failure("SELECT 'open").message).toBe('A string is not closed');
    expect(failure('SELECT "open').message).toBe('A quoted name is not closed');
    expect(failure('SELECT $x$ open').message).toBe('A string quoted with $x$ is not closed');
    const comment = failure('SELECT 1 /* open /* */');
    expect([comment.message, comment.index]).toEqual(['A comment is not closed', 9]);
  });
});

describe('PostgresQuery', () => {
  it('reads its SQL when it is built', () => {
    const query = new PostgresQuery('order', 'One order', 'SELECT * FROM orders WHERE id = :id');
    expect([query.getId(), query.getDescription(), query.sql.names]).toEqual(['order', 'One order', ['id']]);
  });

  it('names itself, and where in its SQL, when the SQL cannot be read', () => {
    let error: unknown;
    try {
      new PostgresQuery('order', undefined, 'SELECT *\nFROM orders WHERE id = $1');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PostgresQueryError);
    expect(error).toMatchObject({
      message:
        "The query 'order' can't be read: It uses $1: write each parameter by name, as :id, at line 2, column 24 of its SQL",
      id: 'order',
      line: 2,
      column: 24,
    });
  });
});
