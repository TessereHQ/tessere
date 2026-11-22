import { DomainError } from '@tessere/core';

/** What went wrong with an operation of a Postgres connector. */
export type PostgresErrorCode =
  | 'PG_INVALID_REQUEST'
  | 'PG_INVALID_QUERY'
  | 'PG_INVALID_VALUE'
  | 'PG_CONSTRAINT'
  | 'PG_CONFLICT'
  | 'PG_READ_ONLY'
  | 'PG_PERMISSION'
  | 'PG_CONNECTION'
  | 'PG_TIMEOUT'
  | 'PG_TOO_MANY_ROWS'
  | 'PG_UNSAFE_NUMBER'
  | 'PG_ERROR';

/** What Postgres said of an error it raised, without what can hold data. */
export type PostgresErrorFields = {
  /** Postgres's code for the error, such as `23505`. */
  readonly sqlState?: string | undefined;
  readonly constraint?: string | undefined;
  readonly table?: string | undefined;
  readonly column?: string | undefined;
};

/**
 * An operation that failed, with its code. Neither its message nor its fields
 * hold the value of a parameter or a row.
 */
export class PostgresConnectorError extends DomainError {
  readonly sqlState: string | undefined;
  readonly constraint: string | undefined;
  readonly table: string | undefined;
  readonly column: string | undefined;

  constructor(
    message: string,
    readonly code: PostgresErrorCode,
    /** The connector's id. */
    readonly id: string,
    /** The id of the query the operation ran, or undefined for SQL in a step. */
    readonly query: string | undefined,
    fields: PostgresErrorFields = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.sqlState = fields.sqlState;
    this.constraint = fields.constraint;
    this.table = fields.table;
    this.column = fields.column;
  }
}

/** A setting of the connector's `Config` that is not valid. */
export class PostgresConnectorConfigError extends DomainError {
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

/** A query whose SQL can't be read, such as one with a string that is not closed. */
export class PostgresQueryError extends DomainError {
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
// operation: its code, and what is wrong as the end of a sentence.
export class Problem extends Error {
  constructor(
    readonly code: PostgresErrorCode,
    message: string,
    readonly fields: PostgresErrorFields = {},
  ) {
    super(message);
  }
}
