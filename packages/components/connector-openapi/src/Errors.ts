import { DomainError } from '@tessere/core';
import type { CheckError } from '@tessere/openapi';

/**
 * What went wrong with a call of an OpenAPI connector.
 *
 * - `OPENAPI_INVALID_REQUEST`: the request doesn't match its operation in the
 *   document, or doesn't say which operation it is. Nothing was sent.
 * - `OPENAPI_UNKNOWN_OPERATION`: the document has no such operation.
 * - `OPENAPI_UNSUPPORTED_OPERATION`: the connector can't call the operation,
 *   such as one whose body it can't send, or with a schema that can't be
 *   compiled.
 * - `OPENAPI_CALL_FAILED`: the request was sent, and got no answer.
 */
export type OpenApiErrorCode =
  'OPENAPI_INVALID_REQUEST' | 'OPENAPI_UNKNOWN_OPERATION' | 'OPENAPI_UNSUPPORTED_OPERATION' | 'OPENAPI_CALL_FAILED';

/** What an error says beside its code. */
export type OpenApiErrorFields = {
  /** What is wrong with a request that doesn't match the document, one entry for each value. */
  readonly errors?: readonly CheckError[] | undefined;
  /** How many times a call that failed was tried. */
  readonly attempts?: number | undefined;
};

/**
 * A call that failed, with its code. Neither its message nor its errors hold
 * a value of the request.
 */
export class OpenApiConnectorError extends DomainError {
  readonly errors: readonly CheckError[];
  readonly attempts: number;

  constructor(
    message: string,
    readonly code: OpenApiErrorCode,
    /** The connector's id. */
    readonly id: string,
    /** The operation, as the request names it: its operationId, or its method and path. Undefined for a request that names none. */
    readonly operation: string | undefined,
    fields: OpenApiErrorFields = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.errors = fields.errors ?? [];
    this.attempts = fields.attempts ?? 0;
  }
}

/** A document the connector can't call the operations of, with every reason. */
export class OpenApiConnectorConfigError extends DomainError {
  constructor(
    message: string,
    /** The connector's id. */
    readonly id: string,
    readonly problems: readonly string[],
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

// What is wrong with a request, before the connector names itself: its code,
// and what is wrong as a sentence.
export class Problem extends Error {
  constructor(
    readonly code: OpenApiErrorCode,
    message: string,
  ) {
    super(message);
  }
}
