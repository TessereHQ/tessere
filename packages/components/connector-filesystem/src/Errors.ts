import { DomainError } from '@tessere/core';

/** What went wrong with an operation of a filesystem connector. */
export type FilesystemErrorCode =
  | 'FS_INVALID_REQUEST'
  | 'FS_OUTSIDE_ROOT'
  | 'FS_READ_ONLY'
  | 'FS_NOT_FOUND'
  | 'FS_EXISTS'
  | 'FS_NOT_A_FILE'
  | 'FS_NOT_A_DIRECTORY'
  | 'FS_NOT_EMPTY'
  | 'FS_TOO_LARGE'
  | 'FS_INVALID_CONTENT'
  | 'FS_TIMEOUT'
  | 'FS_IO';

/**
 * An operation that failed, with its code. Its message and `path` name the
 * path relative to the root, never where the root is on the host.
 */
export class FilesystemConnectorError extends DomainError {
  constructor(
    message: string,
    public readonly code: FilesystemErrorCode,
    /** The connector's id. */
    public readonly id: string,
    public readonly operation: string | undefined,
    /** The path the operation was given, relative to the root. */
    public readonly path: string | undefined,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** A setting of the connector's `Config` that is not valid. */
export class FilesystemConnectorConfigError extends DomainError {
  constructor(
    message: string,
    public readonly id: string,
    public readonly field: string,
    public readonly value: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

// What an operation found wrong, before the connector names itself and the
// operation: its code, and what is wrong as the end of a sentence, such as
// "it does not exist".
export class Problem extends Error {
  constructor(
    readonly code: FilesystemErrorCode,
    message: string,
  ) {
    super(message);
  }
}
