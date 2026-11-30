import { describe, expect, it } from '@jest/globals';
import type { IResolver } from '@tessere/core';
import { KafkaRoute } from './KafkaRoute';
import type { KafkaRouteOptions } from './KafkaRoute';
import { AgentCall, WorkflowCall } from './WorkflowCall';

const call = new WorkflowCall('fulfil-order', undefined);
const route = (options: KafkaRouteOptions = {}) =>
  new KafkaRoute('placed', 'shop.orders', { workflow: call, ...options });

describe('KafkaRoute', () => {
  it('reads its topic as JSON with keys as text, and retries what fails, by default', () => {
    const placed = route({ description: 'Orders placed' });
    expect(placed.getId()).toBe('placed');
    expect(placed.topic).toBe('shop.orders');
    expect(placed.getDescription()).toBe('Orders placed');
    expect(placed.format).toBe('json');
    expect(placed.keyFormat).toBe('text');
    expect(placed.onFailure).toBe('retry');
    expect(placed.getCall()).toBe(call);
    expect(placed.getDeadLetter()).toBeUndefined();
    expect(placed.hasCondition()).toBe(false);
  });

  it('takes every message without a condition, and those its condition holds for', async () => {
    await expect(route().takes({})).resolves.toBe(true);
    const condition: IResolver = { resolve: (context) => Promise.resolve((context.message as { n: number }).n > 1) };
    const some = route({ condition });
    expect(some.hasCondition()).toBe(true);
    await expect(some.takes({ message: { n: 2 } })).resolves.toBe(true);
    await expect(some.takes({ message: { n: 1 } })).resolves.toBe(false);
  });

  it('retries a run that failed after a delay that doubles, up to the most it may wait', () => {
    const placed = route({ retryDelay: 1_000, maxRetryDelay: 5_000 });
    expect([1, 2, 3, 4, 10].map((attempt) => placed.delay(attempt))).toEqual([1_000, 2_000, 4_000, 5_000, 5_000]);
    expect(placed.afterFailure(50)).toEqual({ action: 'retry', delay: 5_000 });
  });

  it('stops its partition at a message it rejects, with retry', () => {
    expect(route().afterRejection()).toBe('stop');
  });

  it.each(['skip', 'dead-letter'] as const)('gives a message up after retryCount retries, with %s', (onFailure) => {
    const placed = route({
      onFailure,
      retryCount: 2,
      retryDelay: 10,
      ...(onFailure === 'dead-letter' ? { deadLetter: 'dead' } : {}),
    });
    expect(placed.afterFailure(1)).toEqual({ action: 'retry', delay: 10 });
    expect(placed.afterFailure(2)).toEqual({ action: 'retry', delay: 20 });
    expect(placed.afterFailure(3)).toEqual({ action: onFailure });
    expect(placed.afterRejection()).toBe(onFailure);
  });

  it('retries three times by default before it gives a message up', () => {
    const placed = route({ onFailure: 'skip' });
    expect(placed.afterFailure(3)).toEqual({ action: 'retry', delay: 4_000 });
    expect(placed.afterFailure(4)).toEqual({ action: 'skip' });
  });

  it('calls an agent', () => {
    const agent = new AgentCall('returns-clerk', undefined);
    expect(new KafkaRoute('returns', 'shop.returns', { agent }).getCall()).toBe(agent);
  });

  it.each<[string, () => KafkaRoute, string]>([
    ['no topic', () => new KafkaRoute('placed', '', { workflow: call }), "The route 'placed' has no topic"],
    [
      'no call',
      () => new KafkaRoute('placed', 'shop.orders'),
      "The route 'placed' must call exactly one workflow or agent",
    ],
    [
      'two calls',
      () => new KafkaRoute('placed', 'shop.orders', { workflow: call, agent: new AgentCall('a', undefined) }),
      "The route 'placed' must call exactly one workflow or agent",
    ],
    [
      'an unknown format',
      () => route({ format: 'xml' as never }),
      "The route 'placed': format must be one of json, text, base64",
    ],
    [
      'an unknown keyFormat',
      () => route({ keyFormat: 'avro' as never }),
      "The route 'placed': keyFormat must be one of json, text, base64",
    ],
    [
      'an unknown onFailure',
      () => route({ onFailure: 'ignore' as never }),
      "The route 'placed': onFailure must be one of retry, skip, dead-letter",
    ],
    [
      'dead-letter without deadLetter',
      () => route({ onFailure: 'dead-letter' }),
      'The route \'placed\': onFailure = "dead-letter" needs deadLetter, the topic to send a message to',
    ],
    [
      'deadLetter without dead-letter',
      () => route({ deadLetter: 'dead' }),
      'The route \'placed\': deadLetter is used only with onFailure = "dead-letter"',
    ],
    [
      'retryCount with retry',
      () => route({ retryCount: 2 }),
      'The route \'placed\': retryCount is used only with onFailure = "skip" or "dead-letter"',
    ],
    [
      'a retryDelay below 0',
      () => route({ retryDelay: -1 }),
      "The route 'placed': retryDelay must be a whole number, 0 or more",
    ],
    [
      'a maxRetryDelay that is no whole number',
      () => route({ maxRetryDelay: 1.5 }),
      "The route 'placed': maxRetryDelay must be a whole number, 0 or more",
    ],
    [
      'a retryCount below 0',
      () => route({ onFailure: 'skip', retryCount: -1 }),
      "The route 'placed': retryCount must be a whole number, 0 or more",
    ],
  ])('refuses %s', (_case, make, message) => {
    expect(make).toThrow(message);
  });
});
