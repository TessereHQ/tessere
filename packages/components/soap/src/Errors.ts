import { DomainError } from '@tessere/core';

/**
 * What went wrong, as a step's error, and a listener's start, give it: a
 * request that can't be made, a response that can't be read, a WSDL that
 * can't be read, or a call that got no answer.
 */
export type SoapErrorCode =
  | 'SOAP_INVALID_REQUEST'
  | 'SOAP_INVALID_RESPONSE'
  | 'SOAP_INVALID_WSDL'
  | 'SOAP_UNAVAILABLE'
  | 'SOAP_TIMEOUT'
  | 'SOAP_CANCELLED'
  | 'SOAP_UNKNOWN';

/** What a `SoapError` may be made with, besides its message and code. */
export type SoapErrorOptions = ErrorOptions & {
  /** What didn't fit, each naming where it is, never a value. */
  readonly problems?: readonly string[] | undefined;
};

/**
 * A call that failed, or a WSDL that can't be read, with its code. Its
 * message names what went wrong, never a message's values or headers.
 */
export class SoapError extends DomainError {
  /** What didn't fit, each naming where it is. */
  readonly problems: readonly string[];

  constructor(
    message: string,
    readonly code: SoapErrorCode,
    options?: SoapErrorOptions,
  ) {
    super(message, options);
    this.problems = options?.problems ?? [];
  }
}

/** Why a text isn't XML that the package reads. */
export type XmlErrorReason = 'syntax' | 'doctype' | 'instruction' | 'depth' | 'size' | 'encoding';

/** A text that isn't XML the package reads: not well-formed, or refused, with why. */
export class XmlError extends Error {
  constructor(
    message: string,
    readonly reason: XmlErrorReason,
  ) {
    super(message);
  }
}
