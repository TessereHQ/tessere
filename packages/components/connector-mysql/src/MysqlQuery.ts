import type { SourceLocation } from '@tessere/core';
import { MysqlQueryError } from './Errors';
import { lineAndColumn, parseSql, SqlError } from './Sql';
import type { Sql } from './Sql';

/** What a `MysqlQuery` may be made without. */
export type MysqlQueryOptions = {
  /** Where the script defines the query, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * A statement, or several, that a MySQL connector runs when a step names it:
 * the script type `MysqlConnector/Query`. Its SQL is fixed when the script is
 * written, and read when the query is built, so that an error in it names its
 * place in the script.
 */
export class MysqlQuery {
  /** The SQL, read into its statements and parameters. */
  readonly sql: Sql;

  /**
   * @throws MysqlQueryError if the SQL holds no statement, or one the
   *   connector doesn't run, uses a positional `?`, or has a string, quoted
   *   name or comment that is not closed.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    sql: string,
    private readonly options: MysqlQueryOptions = {},
  ) {
    try {
      this.sql = parseSql(sql);
    } catch (error) {
      if (!(error instanceof SqlError)) {
        throw error;
      }
      const { line, column } = lineAndColumn(sql, error.index);
      throw new MysqlQueryError(
        `The query '${id}' can't be read: ${error.message}, at line ${line}, column ${column} of its SQL`,
        id,
        line,
        column,
      );
    }
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }
}
