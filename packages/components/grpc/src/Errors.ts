import { DomainError } from '@tessere/core';
import type { MetadataValues } from './Metadata';
import type { StatusName } from './Status';
import { statusName } from './Status';

/**
 * What went wrong with a call, as a step's error, and a listener's start,
 * give it: `GRPC_` and the status the call ended with, such as
 * `GRPC_NOT_FOUND`, or one of the codes of what went wrong before or after
 * the call.
 */
export type GrpcErrorCode =
  'GRPC_INVALID_REQUEST' | 'GRPC_INVALID_RESPONSE' | 'GRPC_INVALID_PROTO' | `GRPC_${Exclude<StatusName, 'OK'>}`;

/** What a `GrpcError` may be made with, besides its message, code and status. */
export type GrpcErrorOptions = ErrorOptions & {
  /** The status's message, as the server gave it, for a call that ended with a status. */
  readonly details?: string | undefined;
  /** The headers and trailers of a call that ended with a status, together. */
  readonly metadata?: MetadataValues | undefined;
};

/**
 * A call that failed, or a `.proto` that can't be read, with its code. Its
 * message names what went wrong, never a message's values or metadata. A
 * call that ended with a status has the status's message and the call's
 * metadata too, as grpc-js's errors do, for an owner that takes the status
 * as the server's answer.
 */
export class GrpcError extends DomainError {
  /** The status's message, as the server gave it, for a call that ended with a status. */
  readonly details: string | undefined;
  /** The headers and trailers of a call that ended with a status, together. */
  readonly metadata: MetadataValues | undefined;

  constructor(
    message: string,
    readonly code: GrpcErrorCode,
    /** The status the call ended with, when it ended with one. */
    readonly status?: StatusName,
    options?: GrpcErrorOptions,
  ) {
    super(message, options);
    this.details = options?.details;
    this.metadata = options?.metadata;
  }
}

/**
 * A value that doesn't fit where it goes, such as a field of a message or a
 * metadata value, with every problem, each naming where it is.
 */
export class ValueError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join('; '));
  }
}

/**
 * The status of an error grpc-js gives for a call, read by its shape, since
 * an error can come from another realm, such as Jest's, where instanceof
 * fails: its `code`, a status's number, and `details`, the server's message.
 * Undefined for an error that isn't one of a call.
 */
export function statusOf(error: unknown): { status: StatusName; details: string } | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const { code, details } = error as { code?: unknown; details?: unknown };
  if (typeof code !== 'number' || !Number.isInteger(code)) {
    return undefined;
  }
  return { status: statusName(code), details: typeof details === 'string' ? details : '' };
}
