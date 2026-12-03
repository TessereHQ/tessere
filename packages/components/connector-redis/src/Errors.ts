import { DomainError } from '@tessere/core';

/** What went wrong with a command of a Redis connector. */
export type RedisErrorCode =
  | 'REDIS_INVALID_REQUEST'
  | 'REDIS_INVALID_VALUE'
  | 'REDIS_READ_ONLY'
  | 'REDIS_WRONG_TYPE'
  | 'REDIS_PERMISSION'
  | 'REDIS_CONNECTION'
  | 'REDIS_TIMEOUT'
  | 'REDIS_TOO_MANY_ITEMS'
  | 'REDIS_ERROR';

/**
 * A command that failed, or a connection that couldn't be made, with its
 * code. Neither its message nor its fields hold a key, a field or a value.
 */
export class RedisConnectorError extends DomainError {
  constructor(
    message: string,
    readonly code: RedisErrorCode,
    /** The connector's id. */
    readonly id: string,
    /** The command, such as `HGETALL`, or undefined for a connection made when the service starts. */
    readonly command: string | undefined,
    /** The first word of Redis's error, such as `WRONGTYPE`, if Redis refused it. */
    readonly redisError: string | undefined,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** A setting of the connector's `Config` that is not valid. */
export class RedisConnectorConfigError extends DomainError {
  constructor(
    message: string,
    readonly id: string,
    readonly field: string,
    /** The setting's value, or `(url)` and the like for one that can hold a secret. */
    readonly value: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

// What a command found wrong before Redis answered, or in its answer, before
// the connector names itself and the command: its code, and what is wrong as
// the end of a sentence.
export class Problem extends Error {
  constructor(
    readonly code: RedisErrorCode,
    message: string,
  ) {
    super(message);
  }
}
