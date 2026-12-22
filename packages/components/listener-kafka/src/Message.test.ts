import { describe, expect, it } from '@jest/globals';
import type { ConsumedMessage } from '@tessere/kafka';
import { injectedMessage, readMessage } from './Message';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const message = (fields: Partial<ConsumedMessage> = {}): ConsumedMessage => ({
  topic: 'shop.orders',
  partition: 1,
  offset: 41,
  key: bytes('o-1'),
  value: bytes('{"orderId":"o-1"}'),
  headers: { type: 'OrderPlaced' },
  timestamp: Date.UTC(2026, 10, 30, 9, 30),
  ...fields,
});

describe('readMessage', () => {
  it('reads a message as expressions read it, in its formats', () => {
    expect(readMessage(message(), 'json', 'text')).toEqual({
      value: {
        topic: 'shop.orders',
        partition: 1,
        offset: 41,
        key: 'o-1',
        value: { orderId: 'o-1' },
        headers: { type: 'OrderPlaced' },
        timestamp: '2026-11-30T09:30:00.000Z',
      },
    });
    expect(readMessage(message({ key: null, value: bytes('x') }), 'text', 'json').value).toMatchObject({
      key: null,
      value: 'x',
    });
  });

  it("says why it can't read a message's key or value, and gives them as null", () => {
    expect(readMessage(message({ key: new Uint8Array([0xff]), value: bytes('not an order') }), 'json', 'text')).toEqual(
      {
        value: expect.objectContaining({ key: null, value: null }) as unknown,
        problem: "its key can't be read as text: it is not UTF-8 text; its value can't be read as json: it is not JSON",
        unread: ['key', 'value'],
      },
    );
  });
});

describe('injectedMessage', () => {
  const topics = ['shop.orders', 'shop.returns'];

  it('sends a text as its UTF-8 bytes, and anything else as its JSON', () => {
    const { message: sent, attempt } = injectedMessage(
      {
        topic: 'shop.orders',
        key: 'o-1',
        value: { orderId: 'o-1' },
        headers: { type: 'OrderPlaced', tag: ['a', 'b'] },
        partition: 2,
        offset: 7,
        timestamp: '2026-11-30T09:30:00Z',
      },
      topics,
      "KafkaListener 'shop'",
    );
    expect(sent).toEqual({
      topic: 'shop.orders',
      partition: 2,
      offset: 7,
      key: bytes('o-1'),
      value: bytes('{"orderId":"o-1"}'),
      headers: { type: 'OrderPlaced', tag: ['a', 'b'] },
      timestamp: Date.UTC(2026, 10, 30, 9, 30),
    });
    expect(attempt).toBe(1);
    expect(injectedMessage({ topic: 'shop.orders', value: 'not an order' }, topics, 'x').message.value).toEqual(
      bytes('not an order'),
    );
  });

  it('gives a message of nothing but a topic, at partition 0 and offset 0, now', () => {
    expect(injectedMessage({ topic: 'shop.returns', attempt: 4 }, topics, 'x', 1_000)).toEqual({
      message: {
        topic: 'shop.returns',
        partition: 0,
        offset: 0,
        key: null,
        value: null,
        headers: {},
        timestamp: 1_000,
      },
      attempt: 4,
    });
  });

  it('takes the bytes of a key and a value in Base64', () => {
    const { message: sent } = injectedMessage({ topic: 'shop.orders', keyBytes: 'AAE=', bytes: '/w==' }, topics, 'x');
    expect(sent.key).toEqual(new Uint8Array([0, 1]));
    expect(sent.value).toEqual(new Uint8Array([255]));
  });

  it.each<[string, unknown, string]>([
    [
      'a topic no route reads',
      { topic: 'shop.ordrs' },
      "KafkaListener 'shop' has no route for the topic 'shop.ordrs'. Its topics: shop.orders, shop.returns",
    ],
    [
      'no topic',
      {},
      "KafkaListener 'shop' has no route for the topic undefined. Its topics: shop.orders, shop.returns",
    ],
    [
      'a key and keyBytes',
      { topic: 'shop.orders', key: 'a', keyBytes: 'AA==' },
      'A message to send a Kafka listener gives key or keyBytes, not both',
    ],
    [
      'a value and bytes',
      { topic: 'shop.orders', value: 'a', bytes: 'AA==' },
      'A message to send a Kafka listener gives value or bytes, not both',
    ],
    ['bytes that are not Base64', { topic: 'shop.orders', bytes: '!' }, 'bytes must be bytes in Base64'],
    ['a partition below 0', { topic: 'shop.orders', partition: -1 }, 'partition must be a whole number, 0 or more'],
    ['an attempt of 0', { topic: 'shop.orders', attempt: 0 }, 'attempt must be a whole number, 1 or more'],
    [
      'a timestamp that is no time',
      { topic: 'shop.orders', timestamp: 'soon' },
      'timestamp must be a time in ISO 8601, not "soon"',
    ],
  ])('refuses %s', (_case, event, error) => {
    expect(() => injectedMessage(event, topics, "KafkaListener 'shop'")).toThrow(error);
  });
});
