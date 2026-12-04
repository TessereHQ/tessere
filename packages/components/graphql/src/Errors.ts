import { DomainError } from '@tessere/core';

/**
 * What went wrong, as a step's error, or a component's start, gives it: a
 * schema that can't be read; a query of the connector's that can't be
 * parsed, or doesn't match the schema; a request the connector can't send;
 * a response it can't read as GraphQL's; or a call that got no response.
 */
export type GraphqlErrorCode =
  | 'GRAPHQL_INVALID_SCHEMA'
  | 'GRAPHQL_INVALID_QUERY'
  | 'GRAPHQL_INVALID_REQUEST'
  | 'GRAPHQL_INVALID_RESPONSE'
  | 'GRAPHQL_CALL_FAILED';

/** What a `GraphqlError` may be made with, besides its message and code. */
export type GraphqlErrorOptions = ErrorOptions & {
  /** Each thing that is wrong, such as each problem of a document. Undefined for none. */
  readonly problems?: readonly string[] | undefined;
};

/**
 * A failure of the GraphQL components, with its code. Its message names what
 * went wrong, never a variable's value or a header's.
 */
export class GraphqlError extends DomainError {
  /** Each thing that is wrong, when the message sums up several. Empty otherwise. */
  readonly problems: readonly string[];

  constructor(
    message: string,
    readonly code: GraphqlErrorCode,
    options: GraphqlErrorOptions = {},
  ) {
    const { problems, ...rest } = options;
    super(message, rest);
    this.problems = problems ?? [];
  }
}
