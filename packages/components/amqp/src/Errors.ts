import { DomainError } from '@tessere/core';

/** What went wrong with a call to a broker, as a step's error, and a listener's start, give it. */
export type AmqpErrorCode =
  | 'AMQP_INVALID_REQUEST'
  | 'AMQP_NOT_FOUND'
  | 'AMQP_NOT_AUTHORIZED'
  | 'AMQP_AUTHENTICATION'
  | 'AMQP_REJECTED'
  | 'AMQP_RELEASED'
  | 'AMQP_TOO_LARGE'
  | 'AMQP_CONNECTION'
  | 'AMQP_TIMEOUT'
  | 'AMQP_ERROR';

/**
 * A call to a broker that failed, with its code. Its message names the
 * address and what went wrong, never a body, a property or a setting such
 * as a password.
 */
export class AmqpError extends DomainError {
  constructor(
    message: string,
    readonly code: AmqpErrorCode,
    /** AMQP's name for the error, such as `amqp:not-found`, when the broker gave one. */
    readonly condition?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

// The codes of AMQP's error conditions. The rest are AMQP_ERROR.
const CONDITIONS: Readonly<Record<string, AmqpErrorCode>> = {
  'amqp:not-found': 'AMQP_NOT_FOUND',
  'amqp:unauthorized-access': 'AMQP_NOT_AUTHORIZED',
  'amqp:link:message-size-exceeded': 'AMQP_TOO_LARGE',
  'amqp:connection:forced': 'AMQP_CONNECTION',
  'amqp:connection:framing-error': 'AMQP_CONNECTION',
  'amqp:connection:redirect': 'AMQP_CONNECTION',
};

// The codes of Node's errors of sockets and TLS, which come before any of
// AMQP's.
const SOCKET =
  /^(?:E[A-Z]+|ERR_TLS_.*|ERR_SSL_.*|[A-Z_]*CERT[A-Z_]*|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)$/;

// What an error of the client says of itself, read by its shape, since an
// error can come from another realm, such as Jest's, where instanceof fails:
// AMQP's condition and description, or Node's code and message.
function fieldsOf(error: unknown): { condition?: string; code?: string; message: string } {
  if (typeof error === 'string') {
    return { message: error };
  }
  if (typeof error !== 'object' || error === null) {
    return { message: 'it failed without saying why' };
  }
  const { condition, description, code, message } = error as {
    condition?: unknown;
    description?: unknown;
    code?: unknown;
    message?: unknown;
  };
  const text = typeof description === 'string' && description !== '' ? description : message;
  return {
    ...(typeof condition === 'string' ? { condition } : {}),
    ...(typeof code === 'string' ? { code } : {}),
    message: typeof text === 'string' && text !== '' ? text : 'it failed without saying why',
  };
}

/**
 * Turns an error of the client, of the broker or of the socket into an
 * `AmqpError`, with its code and AMQP's condition. The client's messages and
 * the broker's descriptions hold no data, so the message is kept, after what
 * it was about.
 *
 * @param about What failed, such as `AmqpConnector 'events' could not send to '/queues/orders'`.
 */
export function toAmqpError(error: unknown, about: string): AmqpError {
  if (error instanceof AmqpError) {
    return error;
  }
  const { condition, code, message } = fieldsOf(error);
  // rhea's error of a SASL outcome that refuses the client, with its code.
  const outcome = /^Failed to authenticate: (\d+)/.exec(message);
  if (outcome !== null) {
    return new AmqpError(
      `${about}: the broker refused to let it sign in (SASL outcome ${outcome[1] ?? ''})`,
      'AMQP_AUTHENTICATION',
      condition,
      { cause: error },
    );
  }
  const errorCode =
    (condition === undefined ? undefined : CONDITIONS[condition]) ??
    (code !== undefined && SOCKET.test(code) ? 'AMQP_CONNECTION' : 'AMQP_ERROR');
  const detail = code !== undefined && !message.includes(code) ? `${message} (${code})` : message;
  return new AmqpError(`${about}: ${detail}`, errorCode, condition, { cause: error });
}
