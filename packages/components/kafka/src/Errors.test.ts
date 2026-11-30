import { describe, expect, it } from '@jest/globals';
import { DomainError } from '@tessere/core';
import { KafkaError, toKafkaError } from './Errors';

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
