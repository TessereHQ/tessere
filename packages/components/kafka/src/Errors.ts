import { DomainError } from '@tessere/core';
import { loadClient } from './Client';

/** What went wrong with a call to Kafka, as a step's error, and a listener's event, give it. */
export type KafkaErrorCode =
  | 'KAFKA_INVALID_REQUEST'
  | 'KAFKA_UNKNOWN_TOPIC'
  | 'KAFKA_NOT_AUTHORIZED'
  | 'KAFKA_AUTHENTICATION'
  | 'KAFKA_TOO_LARGE'
  | 'KAFKA_CONNECTION'
  | 'KAFKA_TIMEOUT'
  | 'KAFKA_ERROR';

/**
 * A call to Kafka that failed, with its code. Its message names the topic and
 * what went wrong, never a key, a value, a header or a setting such as a
 * password.
 */
export class KafkaError extends DomainError {
  constructor(
    message: string,
    readonly code: KafkaErrorCode,
    /**
     * librdkafka's name for the error, without its prefix: Kafka's own, such
     * as `UNKNOWN_TOPIC_OR_PART`, or, with a leading underscore, one the
     * client raised itself, such as `_MSG_TIMED_OUT`.
     */
    readonly kafkaError?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

// The codes of librdkafka's errors, by its names for them. The rest are
// KAFKA_ERROR.
const CODES: Readonly<Record<string, KafkaErrorCode>> = {
  ERR_UNKNOWN_TOPIC_OR_PART: 'KAFKA_UNKNOWN_TOPIC',
  ERR__UNKNOWN_TOPIC: 'KAFKA_UNKNOWN_TOPIC',
  ERR__UNKNOWN_PARTITION: 'KAFKA_UNKNOWN_TOPIC',
  ERR_TOPIC_AUTHORIZATION_FAILED: 'KAFKA_NOT_AUTHORIZED',
  ERR_GROUP_AUTHORIZATION_FAILED: 'KAFKA_NOT_AUTHORIZED',
  ERR_CLUSTER_AUTHORIZATION_FAILED: 'KAFKA_NOT_AUTHORIZED',
  ERR_TRANSACTIONAL_ID_AUTHORIZATION_FAILED: 'KAFKA_NOT_AUTHORIZED',
  ERR__AUTHENTICATION: 'KAFKA_AUTHENTICATION',
  ERR_SASL_AUTHENTICATION_FAILED: 'KAFKA_AUTHENTICATION',
  ERR_MSG_SIZE_TOO_LARGE: 'KAFKA_TOO_LARGE',
  ERR_RECORD_LIST_TOO_LARGE: 'KAFKA_TOO_LARGE',
  ERR__TRANSPORT: 'KAFKA_CONNECTION',
  ERR__ALL_BROKERS_DOWN: 'KAFKA_CONNECTION',
  ERR__RESOLVE: 'KAFKA_CONNECTION',
  ERR__SSL: 'KAFKA_CONNECTION',
  ERR__TIMED_OUT: 'KAFKA_TIMEOUT',
  ERR__MSG_TIMED_OUT: 'KAFKA_TIMEOUT',
  ERR_REQUEST_TIMED_OUT: 'KAFKA_TIMEOUT',
};

let names: Map<number, string> | undefined;

// librdkafka's name for one of its codes, from the client's own table. An
// error of the client's callback API gives only the code.
function nameOf(code: number): string | undefined {
  try {
    names ??= new Map(Object.entries(loadClient().CODES.ERRORS).map(([name, value]) => [value, name]));
  } catch {
    return undefined;
  }
  return names.get(code);
}

// What an error of the client says of itself. Read by shape, since an error
// can come from another realm, such as Jest's, where instanceof fails.
function fieldsOf(error: unknown): { type?: string; message: string } {
  if (typeof error !== 'object' || error === null) {
    return { message: String(error) };
  }
  const { type, code, message } = error as { type?: unknown; code?: unknown; message?: unknown };
  const name = typeof type === 'string' ? type : typeof code === 'number' ? nameOf(code) : undefined;
  return {
    ...(name === undefined ? {} : { type: name }),
    message: typeof message === 'string' ? message : 'it failed without saying why',
  };
}

/**
 * Turns an error of the client into a `KafkaError`, with its code and
 * librdkafka's name for it. The client's messages hold no data, so the
 * message is kept, after what it was about.
 *
 * @param about What failed, such as `KafkaConnector 'events' could not send to the topic 'orders'`.
 */
export function toKafkaError(error: unknown, about: string): KafkaError {
  if (error instanceof KafkaError) {
    return error;
  }
  const { type, message } = fieldsOf(error);
  const code = (type === undefined ? undefined : CODES[type]) ?? 'KAFKA_ERROR';
  const kafkaError = type?.replace(/^ERR_/, '');
  return new KafkaError(`${about}: ${message}`, code, kafkaError, { cause: error });
}

// librdkafka's texts for a sign-in that failed: Kafka refused the user and
// password, or the mechanism, or the client could not start it. The client
// gives no code for these while it connects, only a line of its log, so the
// text is all there is to go on. The same texts also tell of a sign-in that
// failed for a reason of the client's own, such as a connection that dropped
// or a request that timed out, which the client tries again and may still
// win; those are left out: a request that failed or an answer it could not
// read, a handshake whose reason is local (librdkafka's `Local: ...`), and,
// with a broker before Kafka 1.0, a connection that closed.
const REFUSED_LOGIN = new RegExp(
  `(?:${[
    'SASL authentication error: (?!SaslAuthenticateRequest failed:|SaslAuthenticateResponse parsing failed:)',
    'SASL authentication failure: (?!Disconnected)',
    'SASL \\S+ mechanism handshake failed: (?!Local:)',
    'Failed to initialize SASL authentication:',
  ].join('|')}).*`,
);
// What librdkafka adds at the end: how long the broker's state lasted.
const STATE_SUFFIX = / \(after \d+ms in state \w+\)$/;

/**
 * A `KafkaError` with `KAFKA_AUTHENTICATION`, if a line of the client's log
 * says that the client could not sign in, or undefined. The message gives
 * what the client says from there on, after what it was about.
 *
 * @param about What failed, such as `KafkaConnector 'events' could not connect to Kafka`.
 */
export function refusedLogin(line: string, about: string): KafkaError | undefined {
  const said = REFUSED_LOGIN.exec(line)?.[0];
  if (said === undefined) {
    return undefined;
  }
  return new KafkaError(`${about}: ${said.replace(STATE_SUFFIX, '')}`, 'KAFKA_AUTHENTICATION', '_AUTHENTICATION');
}
