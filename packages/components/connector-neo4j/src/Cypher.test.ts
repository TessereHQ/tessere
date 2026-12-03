import { describe, expect, it } from '@jest/globals';
import { CypherError, lineAndColumn, parseCypher } from './Cypher';

function refusal(source: string): CypherError {
  try {
    parseCypher(source);
  } catch (error) {
    if (error instanceof CypherError) {
      return error;
    }
    throw error;
  }
  throw new Error(`parseCypher accepted ${source}`);
}

describe('parseCypher', () => {
  it('finds the parameters in the order they first appear, each once', () => {
    const cypher = parseCypher(
      'MATCH (c:Customer {id: $id})-[:BOUGHT]->(p) WHERE p.price < $max AND c.id = $id RETURN p',
    );
    expect(cypher.names).toEqual(['id', 'max']);
    expect(cypher.operation).toBe('MATCH');
  });

  it('finds no parameter in strings, names in backticks and comments', () => {
    const cypher = parseCypher(
      [
        'MATCH (n:`$label`) // $comment',
        "WHERE n.text = '$a \\' $b' AND n.other = \"$c\" /* $d */",
        'RETURN n.`odd``$name` AS x, $real AS y',
      ].join('\n'),
    );
    expect(cypher.names).toEqual(['real']);
  });

  it('sends the query trimmed, without a last ;, and says where it starts', () => {
    const cypher = parseCypher('\n  RETURN $x AS x ;  // done\n');
    expect(cypher.text).toBe('RETURN $x AS x');
    expect(cypher.offset).toBe(3);
    expect(cypher.source).toBe('\n  RETURN $x AS x ;  // done\n');
  });

  it('names the operation by the first word of the code, after comments, or QUERY', () => {
    expect(parseCypher('// first\ncreate (n) return n').operation).toBe('CREATE');
    expect(parseCypher('(n)').operation).toBe('QUERY');
    expect(() => parseCypher("'only a string'")).toThrow('It holds no query');
  });

  it('takes a $ that starts nothing, such as in a string comparison', () => {
    expect(parseCypher('RETURN 1 AS $').names).toEqual([]);
  });

  it.each([
    ['MATCH (n) WHERE n.id = $0 RETURN n', 'It uses $0: write each parameter by name, as $id', 23],
    ['MATCH (n:$($label)) RETURN n', 'It takes a label or relationship type from a value', 9],
    ['MATCH (n:$any($labels)) RETURN n', 'It takes labels or relationship types from a value, with $any(...)', 9],
    ['MATCH ()-[r:$ALL ($types)]->() RETURN r', 'with $ALL(...)', 12],
    ['RETURN $`odd name`', 'It names a parameter in backticks', 7],
    ["LOAD CSV FROM 'file:///x.csv' AS row RETURN row", 'It uses LOAD CSV', 0],
    ['MATCH (n) CALL { WITH n DETACH DELETE n } IN TRANSACTIONS', 'IN TRANSACTIONS', 42],
    ['MATCH (n) CALL { WITH n DELETE n } IN 3 CONCURRENT TRANSACTIONS OF 10 ROWS', 'IN TRANSACTIONS', 35],
    ['RETURN 1; RETURN 2', 'It holds more than one query', 8],
    ['RETURN 1;;', 'It holds more than one query', 8],
    ["RETURN 'open", 'A string is not closed', 7],
    ['RETURN "open', 'A string is not closed', 7],
    ['RETURN n.`open', 'A name in backticks is not closed', 9],
    ['RETURN 1 /* open', 'A comment is not closed', 9],
    ['   ', 'It holds no query', 0],
    ['// only a comment\n;', 'It holds no query', 0],
  ])('refuses %j', (source, message, index) => {
    const error = refusal(source);
    expect(error.message).toContain(message);
    expect(error.index).toBe(index);
  });

  it('takes LOAD CSV and IN TRANSACTIONS where they are text', () => {
    expect(parseCypher("RETURN 'LOAD CSV' AS a, `IN TRANSACTIONS` AS b // LOAD CSV").names).toEqual([]);
  });
});

describe('lineAndColumn', () => {
  it('counts from 1', () => {
    expect(lineAndColumn('a\nbc\nd', 0)).toEqual({ line: 1, column: 1 });
    expect(lineAndColumn('a\nbc\nd', 3)).toEqual({ line: 2, column: 2 });
    expect(lineAndColumn('a\nbc\nd', 5)).toEqual({ line: 3, column: 1 });
  });
});
