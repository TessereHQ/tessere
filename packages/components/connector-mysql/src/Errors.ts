import { DomainError } from '@tessere/core';

/** What went wrong with an operation of a MySQL connector. */
export type MysqlErrorCode =
  | 'MYSQL_INVALID_REQUEST'
  | 'MYSQL_INVALID_QUERY'
  | 'MYSQL_INVALID_VALUE'
  | 'MYSQL_CONSTRAINT'
  | 'MYSQL_CONFLICT'
  | 'MYSQL_READ_ONLY'
  | 'MYSQL_PERMISSION'
  | 'MYSQL_CONNECTION'
  | 'MYSQL_TIMEOUT'
  | 'MYSQL_TOO_MANY_ROWS'
  | 'MYSQL_UNSAFE_NUMBER'
  | 'MYSQL_ERROR';

/** What MySQL said of an error it raised, without what can hold data. */
export type MysqlErrorFields = {
  /** MySQL's number for the error, such as 1062. */
  readonly errno?: number | undefined;
  /** Its SQLSTATE, such as `23000`. */
  readonly sqlState?: string | undefined;
  readonly constraint?: string | undefined;
  readonly table?: string | undefined;
  readonly column?: string | undefined;
};

/**
 * An operation that failed, with its code. Neither its message nor its fields
 * hold the value of a parameter or a row.
 */
export class MysqlConnectorError extends DomainError {
  readonly errno: number | undefined;
  readonly sqlState: string | undefined;
  readonly constraint: string | undefined;
  readonly table: string | undefined;
  readonly column: string | undefined;

  constructor(
    message: string,
    readonly code: MysqlErrorCode,
    /** The connector's id. */
    readonly id: string,
    /** The id of the query the operation ran, or undefined for SQL in a step. */
    readonly query: string | undefined,
    fields: MysqlErrorFields = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.errno = fields.errno;
    this.sqlState = fields.sqlState;
    this.constraint = fields.constraint;
    this.table = fields.table;
    this.column = fields.column;
  }
}

/** A setting of the connector's `Config` that is not valid. */
export class MysqlConnectorConfigError extends DomainError {
  constructor(
    message: string,
    readonly id: string,
    readonly field: string,
    readonly value: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** A query whose SQL can't be read, or isn't a statement the connector runs. */
export class MysqlQueryError extends DomainError {
  constructor(
    message: string,
    /** The query's id. */
    readonly id: string,
    /** Where in its SQL, from 1. */
    readonly line: number,
    readonly column: number,
  ) {
    super(message);
  }
}

// What an operation found wrong, before the connector names itself and the
// operation: its code, what is wrong as the end of a sentence, and whether
// the connection must be dropped, as for a result that is still arriving.
export class Problem extends Error {
  constructor(
    readonly code: MysqlErrorCode,
    message: string,
    readonly fields: MysqlErrorFields = {},
    readonly drop = false,
  ) {
    super(message);
  }
}
