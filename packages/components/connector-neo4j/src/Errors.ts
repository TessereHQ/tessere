import { DomainError } from '@tessere/core';

/** What went wrong with an operation of a Neo4j connector. */
export type Neo4jErrorCode =
  | 'NEO4J_INVALID_REQUEST'
  | 'NEO4J_INVALID_QUERY'
  | 'NEO4J_INVALID_VALUE'
  | 'NEO4J_CONSTRAINT'
  | 'NEO4J_CONFLICT'
  | 'NEO4J_READ_ONLY'
  | 'NEO4J_PERMISSION'
  | 'NEO4J_CONNECTION'
  | 'NEO4J_TIMEOUT'
  | 'NEO4J_TOO_MANY_ROWS'
  | 'NEO4J_UNSAFE_NUMBER'
  | 'NEO4J_ERROR';

/** What Neo4j said of an error it raised, without what can hold data. */
export type Neo4jErrorFields = {
  /** Neo4j's code for the error, such as `Neo.ClientError.Schema.ConstraintValidationFailed`. */
  readonly neo4jCode?: string | undefined;
  /** Its GQL status, such as `22N69`, from servers that give one. */
  readonly gqlStatus?: string | undefined;
  /** The column of a value that can't be given, for `NEO4J_UNSAFE_NUMBER` and `NEO4J_INVALID_VALUE`. */
  readonly column?: string | undefined;
};

/**
 * An operation that failed, with its code. Neither its message nor its fields
 * hold the value of a parameter or a record.
 */
export class Neo4jConnectorError extends DomainError {
  readonly neo4jCode: string | undefined;
  readonly gqlStatus: string | undefined;
  readonly column: string | undefined;

  constructor(
    message: string,
    readonly code: Neo4jErrorCode,
    /** The connector's id. */
    readonly id: string,
    /** The id of the query the operation ran, or undefined for Cypher in a step. */
    readonly query: string | undefined,
    fields: Neo4jErrorFields = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.neo4jCode = fields.neo4jCode;
    this.gqlStatus = fields.gqlStatus;
    this.column = fields.column;
  }
}

/** A setting of the connector's `Config` that is not valid. */
export class Neo4jConnectorConfigError extends DomainError {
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

/** A query whose Cypher can't be read, or that the connector doesn't run. */
export class Neo4jQueryError extends DomainError {
  constructor(
    message: string,
    /** The query's id. */
    readonly id: string,
    /** Where in its Cypher, from 1. */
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
    readonly code: Neo4jErrorCode,
    message: string,
    readonly fields: Neo4jErrorFields = {},
  ) {
    super(message);
  }
}
