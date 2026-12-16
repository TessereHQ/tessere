import { describe, expect, it } from '@jest/globals';
import { DomainError } from '@tessere/core';
import { KafkaError, refusedLogin, toKafkaError } from './Errors';

// An error as the client raises it: a code of librdkafka's, with its name.
function clientError(type: string, message: string, code = -1): Error {
  return Object.assign(new Error(message), { code, type });
}

describe('toKafkaError', () => {
  it.each([
    ['ERR_UNKNOWN_TOPIC_OR_PART', 'KAFKA_UNKNOWN_TOPIC', 'UNKNOWN_TOPIC_OR_PART'],
    ['ERR__UNKNOWN_TOPIC', 'KAFKA_UNKNOWN_TOPIC', '_UNKNOWN_TOPIC'],
    ['ERR__UNKNOWN_PARTITION', 'KAFKA_UNKNOWN_TOPIC', '_UNKNOWN_PARTITION'],
    ['ERR_TOPIC_AUTHORIZATION_FAILED', 'KAFKA_NOT_AUTHORIZED', 'TOPIC_AUTHORIZATION_FAILED'],
    ['ERR_GROUP_AUTHORIZATION_FAILED', 'KAFKA_NOT_AUTHORIZED', 'GROUP_AUTHORIZATION_FAILED'],
    ['ERR_CLUSTER_AUTHORIZATION_FAILED', 'KAFKA_NOT_AUTHORIZED', 'CLUSTER_AUTHORIZATION_FAILED'],
    ['ERR_TRANSACTIONAL_ID_AUTHORIZATION_FAILED', 'KAFKA_NOT_AUTHORIZED', 'TRANSACTIONAL_ID_AUTHORIZATION_FAILED'],
    ['ERR__AUTHENTICATION', 'KAFKA_AUTHENTICATION', '_AUTHENTICATION'],
    ['ERR_SASL_AUTHENTICATION_FAILED', 'KAFKA_AUTHENTICATION', 'SASL_AUTHENTICATION_FAILED'],
    ['ERR_MSG_SIZE_TOO_LARGE', 'KAFKA_TOO_LARGE', 'MSG_SIZE_TOO_LARGE'],
    ['ERR_RECORD_LIST_TOO_LARGE', 'KAFKA_TOO_LARGE', 'RECORD_LIST_TOO_LARGE'],
    ['ERR__TRANSPORT', 'KAFKA_CONNECTION', '_TRANSPORT'],
    ['ERR__ALL_BROKERS_DOWN', 'KAFKA_CONNECTION', '_ALL_BROKERS_DOWN'],
    ['ERR__RESOLVE', 'KAFKA_CONNECTION', '_RESOLVE'],
    ['ERR__SSL', 'KAFKA_CONNECTION', '_SSL'],
    ['ERR__TIMED_OUT', 'KAFKA_TIMEOUT', '_TIMED_OUT'],
    ['ERR__MSG_TIMED_OUT', 'KAFKA_TIMEOUT', '_MSG_TIMED_OUT'],
    ['ERR_REQUEST_TIMED_OUT', 'KAFKA_TIMEOUT', 'REQUEST_TIMED_OUT'],
    ['ERR_NOT_ENOUGH_REPLICAS', 'KAFKA_ERROR', 'NOT_ENOUGH_REPLICAS'],
  ])('gives %s the code %s, and the name %s', (type, code, name) => {
    const error = toKafkaError(clientError(type, 'Broker: something'), "KafkaConnector 'events' could not send");
    expect(error).toBeInstanceOf(KafkaError);
    expect(error).toBeInstanceOf(DomainError);
    expect(error.code).toBe(code);
    expect(error.kafkaError).toBe(name);
    expect(error.message).toBe("KafkaConnector 'events' could not send: Broker: something");
  });

  it('gives an error without a name of librdkafka KAFKA_ERROR, and keeps it as its cause', () => {
    const cause = new Error('boom');
    const error = toKafkaError(cause, 'It failed');
    expect(error.code).toBe('KAFKA_ERROR');
    expect(error.kafkaError).toBeUndefined();
    expect(error.message).toBe('It failed: boom');
    expect(error.cause).toBe(cause);
  });

  it("reads an error's name from its code, when it gives only the code, as the client's callback API does", () => {
    const error = toKafkaError({ code: 10, message: 'Broker: Message size too large' }, 'It failed');
    expect(error.code).toBe('KAFKA_TOO_LARGE');
    expect(error.kafkaError).toBe('MSG_SIZE_TOO_LARGE');
    expect(toKafkaError({ code: 123_456, message: 'odd' }, 'It failed').kafkaError).toBeUndefined();
  });

  it('reads an error by its shape, as one from another realm is', () => {
    const error = toKafkaError({ type: 'ERR__TRANSPORT', message: 'broker transport failure' }, 'It failed');
    expect(error.code).toBe('KAFKA_CONNECTION');
    expect(error.message).toBe('It failed: broker transport failure');
  });

  it('reads what is not an error as its text', () => {
    expect(toKafkaError('gone', 'It failed').message).toBe('It failed: gone');
    expect(toKafkaError({ type: 3 }, 'It failed').kafkaError).toBeUndefined();
  });

  it('gives back a KafkaError as it is', () => {
    const error = new KafkaError('It failed', 'KAFKA_TIMEOUT');
    expect(toKafkaError(error, 'Something else')).toBe(error);
  });
});

describe('refusedLogin', () => {
  const broker = 'sasl_ssl://kafka-1:9093/bootstrap';
  // librdkafka's lines for a sign-in that failed, as its log gives them.
  it.each([
    [
      `[thrd:${broker}]: ${broker}: SASL authentication error: Authentication failed: Invalid username or password (after 3ms in state AUTH_REQ)`,
      'SASL authentication error: Authentication failed: Invalid username or password',
    ],
    [
      `[thrd:${broker}]: ${broker}: SASL authentication error: SASL SCRAM authentication failed: broker responded with invalid-proof`,
      'SASL authentication error: SASL SCRAM authentication failed: broker responded with invalid-proof',
    ],
    [
      `[thrd:${broker}]: ${broker}: SASL authentication failure: Invalid SCRAM server response`,
      'SASL authentication failure: Invalid SCRAM server response',
    ],
    [
      `${broker}: SASL SCRAM-SHA-512 mechanism handshake failed: Broker: Unsupported SASL mechanism: broker's supported mechanisms: PLAIN`,
      "SASL SCRAM-SHA-512 mechanism handshake failed: Broker: Unsupported SASL mechanism: broker's supported mechanisms: PLAIN",
    ],
    [
      `${broker}: Failed to initialize SASL authentication: SASL mechanism not supported`,
      'Failed to initialize SASL authentication: SASL mechanism not supported',
    ],
  ])('gives KAFKA_AUTHENTICATION for %s', (line, said) => {
    const error = refusedLogin(line, "KafkaConnector 'events' could not connect to Kafka");
    expect(error).toBeInstanceOf(KafkaError);
    expect(error).toMatchObject({
      code: 'KAFKA_AUTHENTICATION',
      kafkaError: '_AUTHENTICATION',
      message: `KafkaConnector 'events' could not connect to Kafka: ${said}`,
    });
  });

  // A sign-in that failed for a reason of the client's own, which it tries
  // again, such as a connection that dropped while it signed in.
  it.each([
    `[thrd:${broker}]: ${broker}: SASL authentication error: SaslAuthenticateRequest failed: Local: Broker transport failure (after 0ms in state DOWN)`,
    `[thrd:${broker}]: ${broker}: SASL authentication error: SaslAuthenticateRequest failed: Local: Timed out (after 30001ms in state AUTH_REQ)`,
    `[thrd:${broker}]: ${broker}: SASL authentication error: SaslAuthenticateResponse parsing failed: Local: Bad message format`,
    `[thrd:${broker}]: ${broker}: SASL PLAIN mechanism handshake failed: Local: Broker transport failure: broker's supported mechanisms: (n/a) (after 0ms in state DOWN)`,
    `[thrd:${broker}]: ${broker}: SASL SCRAM-SHA-256 mechanism handshake failed: Local: Timed out: broker's supported mechanisms: (n/a)`,
    `[thrd:${broker}]: ${broker}: SASL authentication failure: Disconnected: connection reset by peer: check client PLAIN credentials and broker logs`,
  ])("gives nothing for a reason of the client's own: %s", (line) => {
    expect(refusedLogin(line, 'It failed')).toBeUndefined();
  });

  it('gives nothing for any other line', () => {
    const line = `${broker}: Connect to ipv4#10.0.0.1:9093 failed: Connection refused (after 0ms in state CONNECT)`;
    expect(refusedLogin(line, 'It failed')).toBeUndefined();
  });
});
