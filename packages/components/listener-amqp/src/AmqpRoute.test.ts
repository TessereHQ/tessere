import { describe, expect, it } from '@jest/globals';
import type { IResolver } from '@tessere/core';
import { AmqpRoute } from './AmqpRoute';
import type { AmqpRouteOptions } from './AmqpRoute';
import { AgentCall, WorkflowCall } from './WorkflowCall';

const call = new WorkflowCall('fulfil-order', undefined);
const route = (options: AmqpRouteOptions = {}) =>
  new AmqpRoute('placed', '/queues/orders', { workflow: call, ...options });

describe('AmqpRoute', () => {
  it('reads its address as JSON, and retries what fails, by default', () => {
    const placed = route({ description: 'Orders placed' });
    expect(placed.getId()).toBe('placed');
    expect(placed.address).toBe('/queues/orders');
    expect(placed.getDescription()).toBe('Orders placed');
    expect(placed.format).toBe('json');
    expect(placed.onFailure).toBe('retry');
    expect(placed.getCall()).toBe(call);
  });

  it('takes every message without a condition, and those its condition holds for', async () => {
    expect(route().hasCondition()).toBe(false);
    await expect(route().takes({})).resolves.toBe(true);
    const condition: IResolver = { resolve: (context) => Promise.resolve((context.message as { n: number }).n > 1) };
    const some = route({ condition });
    expect(some.hasCondition()).toBe(true);
    await expect(some.takes({ message: { n: 2 } })).resolves.toBe(true);
    await expect(some.takes({ message: { n: 1 } })).resolves.toBe(false);
  });

  it('runs a failed run again after a delay that doubles, up to the most it may wait, with retry', () => {
    const placed = route({ retryDelay: 1_000, maxRetryDelay: 5_000 });
    expect([1, 2, 3, 4, 10].map((attempt) => placed.delay(attempt))).toEqual([1_000, 2_000, 4_000, 5_000, 5_000]);
    expect(placed.afterFailure(50)).toEqual({ action: 'retry', delay: 5_000 });
    expect(placed.afterRejection()).toBe('reject');
  });

  it('hands a failed message back to the broker at once, with requeue', () => {
    const placed = route({ onFailure: 'requeue' });
    expect(placed.afterFailure(1)).toEqual({ action: 'requeue' });
    expect(placed.afterRejection()).toBe('reject');
  });

  it('starts with requeue and a retry delay, and ignores the delays', () => {
    const placed = route({ onFailure: 'requeue', retryDelay: 500, maxRetryDelay: 5_000 });
    expect(placed.afterFailure(1)).toEqual({ action: 'requeue' });
    expect(placed.afterFailure(7)).toEqual({ action: 'requeue' });
  });

  it.each(['reject', 'skip'] as const)('gives a message up after retryCount retries, with %s', (onFailure) => {
    const placed = route({ onFailure, retryCount: 2, retryDelay: 10 });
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
    expect(new AmqpRoute('returns', '/queues/returns', { agent }).getCall()).toBe(agent);
  });

  it.each<[string, () => AmqpRoute, string]>([
    ['no address', () => new AmqpRoute('placed', '', { workflow: call }), "The route 'placed' has no address"],
    [
      'no call',
      () => new AmqpRoute('placed', '/queues/orders'),
      "The route 'placed' must call exactly one workflow or agent",
    ],
    [
      'two calls',
      () => new AmqpRoute('placed', '/queues/orders', { workflow: call, agent: new AgentCall('a', undefined) }),
      "The route 'placed' must call exactly one workflow or agent",
    ],
    [
      'an unknown format',
      () => route({ format: 'xml' as never }),
      "The route 'placed': format must be one of json, text, base64",
    ],
    [
      'an unknown onFailure',
      () => route({ onFailure: 'dead-letter' as never }),
      "The route 'placed': onFailure must be one of retry, requeue, reject, skip",
    ],
    [
      'a retryCount with retry',
      () => route({ retryCount: 2 }),
      `The route 'placed': retryCount is used only with onFailure = "reject" or "skip": with "retry", a message is run again until it completes`,
    ],
    [
      'a retryCount with requeue',
      () => route({ onFailure: 'requeue', retryCount: 2 }),
      `The route 'placed': retryCount is used only with onFailure = "reject" or "skip": with "requeue", the broker's redelivery decides what comes next`,
    ],
    [
      'a negative delay',
      () => route({ retryDelay: -1 }),
      "The route 'placed': retryDelay must be a whole number, 0 or more",
    ],
  ])('refuses %s', (_case, make, message) => {
    expect(make).toThrow(message);
  });
});
