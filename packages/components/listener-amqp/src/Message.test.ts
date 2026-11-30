import { describe, expect, it } from '@jest/globals';
import type { ConsumedMessage } from '@tessere/amqp';
import { injectedMessage, readMessage } from './Message';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const consumed = (fields: Partial<ConsumedMessage> = {}): ConsumedMessage => ({
  address: '/queues/orders',
  body: { kind: 'data', bytes: bytes('{"orderId":"o-1"}') },
  messageId: 'm-1',
  correlationId: 'c-1',
  subject: 'OrderPlaced',
  replyTo: null,
  to: null,
  contentType: 'application/json',
  creationTime: Date.UTC(2026, 10, 30, 9, 30),
  properties: { type: 'order' },
  annotations: {},
  durable: true,
  priority: 4,
  deliveryCount: 0,
  size: 17,
  ...fields,
});

describe('readMessage', () => {
  it('gives a message as a run reads it, with its body in its format', () => {
    expect(readMessage(consumed(), 'json')).toEqual({
      value: {
        address: '/queues/orders',
        value: { orderId: 'o-1' },
        messageId: 'm-1',
        correlationId: 'c-1',
        subject: 'OrderPlaced',
        replyTo: null,
        to: null,
        contentType: 'application/json',
        properties: { type: 'order' },
        annotations: {},
        durable: true,
        priority: 4,
        deliveryCount: 0,
        creationTime: '2026-11-30T09:30:00.000Z',
      },
    });
    expect(readMessage(consumed({ creationTime: null }), 'text').value).toMatchObject({
      value: '{"orderId":"o-1"}',
      creationTime: null,
    });
  });

  it("says why a body can't be read, which is then null", () => {
    expect(readMessage(consumed({ body: { kind: 'data', bytes: bytes('not json') } }), 'json')).toMatchObject({
      value: { value: null },
      problem: 'its body is not JSON, as json reads it',
    });
  });
});

describe('injectedMessage', () => {
  const addresses = ['/queues/orders'];
  const what = "AmqpListener 'shop'";

  it('gives a value as JSON, or a text as it is, with defaults for what a test leaves out', () => {
    const { message, attempt } = injectedMessage(
      { address: '/queues/orders', value: { orderId: 'o-1' } },
      addresses,
      what,
      5,
    );
    expect(attempt).toBe(1);
    expect(message).toEqual({
      address: '/queues/orders',
      body: { kind: 'data', bytes: bytes('{"orderId":"o-1"}') },
      messageId: null,
      correlationId: null,
      subject: null,
      replyTo: null,
      to: null,
      contentType: null,
      creationTime: 5,
      properties: {},
      annotations: {},
      durable: true,
      priority: 4,
      deliveryCount: 0,
      size: 17,
    });
    expect(injectedMessage({ address: '/queues/orders', value: 'not json' }, addresses, what).message.body).toEqual({
      kind: 'data',
      bytes: bytes('not json'),
    });
  });

  it('gives bytes, the fields of a message, and which attempt it is', () => {
    const { message, attempt } = injectedMessage(
      {
        address: '/queues/orders',
        bytes: 'AAH+/w==',
        contentType: 'application/octet-stream',
        messageId: 'm-7',
        correlationId: 'c-7',
        subject: 'Photo',
        replyTo: '/queues/replies',
        to: '/queues/orders',
        properties: { n: 1 },
        annotations: { 'x-routing-key': 'photo' },
        durable: false,
        priority: 9,
        deliveryCount: 2,
        creationTime: '2026-11-30T09:30:00Z',
        attempt: 3,
      },
      addresses,
      what,
    );
    expect(attempt).toBe(3);
    expect(message).toMatchObject({
      body: { kind: 'data', bytes: new Uint8Array([0, 1, 254, 255]) },
      messageId: 'm-7',
      subject: 'Photo',
      properties: { n: 1 },
      annotations: { 'x-routing-key': 'photo' },
      durable: false,
      priority: 9,
      deliveryCount: 2,
      creationTime: Date.UTC(2026, 10, 30, 9, 30),
    });
    expect(injectedMessage({ address: '/queues/orders' }, addresses, what).message.body).toEqual({ kind: 'none' });
  });

  it.each([
    [
      { address: '/queues/ordrs' },
      "AmqpListener 'shop' has no route for the address '/queues/ordrs'. Its addresses: /queues/orders",
    ],
    [{}, "AmqpListener 'shop' has no route for the address undefined. Its addresses: /queues/orders"],
    [
      { address: '/queues/orders', value: 1, bytes: 'AA==' },
      'A message to send an AMQP listener gives value or bytes, not both',
    ],
    [{ address: '/queues/orders', bytes: '!' }, 'bytes must be bytes in Base64'],
    [{ address: '/queues/orders', subject: 7 }, 'subject must be a text'],
    [{ address: '/queues/orders', properties: [] }, 'properties must be an object'],
    [{ address: '/queues/orders', durable: 'yes' }, 'durable must be true or false'],
    [{ address: '/queues/orders', attempt: 0 }, 'attempt must be a whole number, 1 or more'],
    [{ address: '/queues/orders', creationTime: 'soon' }, 'creationTime must be a time in ISO 8601, not "soon"'],
    [{ address: '/queues/orders', creationTime: 5 }, 'creationTime must be a time in ISO 8601, not 5'],
  ])('refuses %j', (event, message) => {
    expect(() => injectedMessage(event, addresses, what)).toThrow(message);
  });
});
