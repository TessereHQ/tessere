import { describe, expect, it } from '@jest/globals';
import { AmqpError, toAmqpError } from './Errors';

const about = "AmqpConnector 'events' could not send to '/queues/orders'";

describe('toAmqpError', () => {
  it.each([
    ['amqp:not-found', 'AMQP_NOT_FOUND'],
    ['amqp:unauthorized-access', 'AMQP_NOT_AUTHORIZED'],
    ['amqp:link:message-size-exceeded', 'AMQP_TOO_LARGE'],
    ['amqp:connection:forced', 'AMQP_CONNECTION'],
    ['amqp:internal-error', 'AMQP_ERROR'],
  ])('gives the code of %s, with the description', (condition, code) => {
    const error = toAmqpError({ condition, description: 'no queue orders' }, about);
    expect(error).toEqual(new AmqpError(`${about}: no queue orders`, code as never, condition));
  });

  it("names a broker's refusal to let a user sign in", () => {
    const error = toAmqpError(
      Object.assign(new Error('Failed to authenticate: 1'), { condition: 'amqp:unauthorized-access' }),
      about,
    );
    expect([error.code, error.message]).toEqual([
      'AMQP_AUTHENTICATION',
      `${about}: the broker refused to let it sign in (SASL outcome 1)`,
    ]);
  });

  it("gives a socket's and TLS's errors as connection errors, with their codes", () => {
    expect(
      toAmqpError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }), about),
    ).toMatchObject({ code: 'AMQP_CONNECTION', message: `${about}: connect ECONNREFUSED 127.0.0.1:1` });
    expect(
      toAmqpError(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), about),
    ).toMatchObject({
      code: 'AMQP_CONNECTION',
      message: `${about}: self-signed certificate (DEPTH_ZERO_SELF_SIGNED_CERT)`,
    });
  });

  it('keeps an AmqpError, and reads a text or nothing', () => {
    const error = new AmqpError('timed out', 'AMQP_TIMEOUT');
    expect(toAmqpError(error, about)).toBe(error);
    expect(toAmqpError('the connection was closed', about).message).toBe(`${about}: the connection was closed`);
    expect(toAmqpError(undefined, about).message).toBe(`${about}: it failed without saying why`);
    expect(toAmqpError({ condition: 'amqp:not-found' }, about).message).toBe(`${about}: it failed without saying why`);
  });
});
