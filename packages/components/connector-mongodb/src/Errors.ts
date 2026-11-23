import { DomainError } from '@tessere/core';

/** What went wrong with an operation of a MongoDB connector. */
export type MongodbErrorCode =
  | 'MONGODB_INVALID_REQUEST'
  | 'MONGODB_INVALID_QUERY'
  | 'MONGODB_INVALID_VALUE'
  | 'MONGODB_CONSTRAINT'
  | 'MONGODB_READ_ONLY'
  | 'MONGODB_PERMISSION'
  | 'MONGODB_CONNECTION'
  | 'MONGODB_TIMEOUT'
  | 'MONGODB_TOO_MANY_DOCUMENTS'
  | 'MONGODB_UNSAFE_NUMBER'
  | 'MONGODB_ERROR';

/** What MongoDB said of an error it raised, without what can hold data. */
export type MongodbErrorFields = {
  /** MongoDB's number for the error, such as 11000. */
  readonly serverCode?: number | undefined;
  /** MongoDB's name for it, such as `DuplicateKey`. */
  readonly codeName?: string | undefined;
  /** The unique index that refused a document. */
  readonly index?: string | undefined;
  /** The fields of that index, without their values. */
  readonly keys?: readonly string[] | undefined;
  /** The field that holds a value the connector can't give, such as `total`. */
  readonly field?: string | undefined;
};

/**
 * An operation that failed, with its code. Neither its message nor its fields
 * hold the value of a parameter or a document.
 */
export class MongodbConnectorError extends DomainError {
  readonly serverCode: number | undefined;
  readonly codeName: string | undefined;
  readonly index: string | undefined;
  readonly keys: readonly string[] | undefined;
  readonly field: string | undefined;

  constructor(
    message: string,
    readonly code: MongodbErrorCode,
    /** The connector's id. */
    readonly id: string,
    /** The id of the query the operation ran, or undefined for an operation of a step's own. */
    readonly query: string | undefined,
    fields: MongodbErrorFields = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.serverCode = fields.serverCode;
    this.codeName = fields.codeName;
    this.index = fields.index;
    this.keys = fields.keys;
    this.field = fields.field;
  }
}

/** A setting of the connector's `Config` that is not valid. */
export class MongodbConnectorConfigError extends DomainError {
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

/** A query that can't be read, such as a parameter where a name must be. */
export class MongodbQueryError extends DomainError {
  constructor(
    message: string,
    /** The query's id. */
    readonly id: string,
    /** Where in the query, such as `filter.$or[0].status`. */
    readonly path: string,
  ) {
    super(message);
  }
}

// What an operation found wrong, before the connector names itself and the
// operation: its code, what is wrong as the end of a sentence, and the fields
// of MongoDB's own error, if it raised it.
export class Problem extends Error {
  constructor(
    readonly code: MongodbErrorCode,
    message: string,
    readonly fields: MongodbErrorFields = {},
  ) {
    super(message);
  }
}
