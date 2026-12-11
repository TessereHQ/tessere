import { describe, expect, it } from '@jest/globals';
import { resolver } from './Resolver';

describe('resolver', () => {
  it('gives what the function gives for the context', async () => {
    const greeting = resolver((context) => `Hello, ${String(context.name)}!`);
    await expect(greeting.resolve({ name: 'Ada' })).resolves.toBe('Hello, Ada!');
  });

  it('gives what an async function resolves with', async () => {
    const later = resolver((context) => Promise.resolve(context.value));
    await expect(later.resolve({ value: 42 })).resolves.toBe(42);
  });

  it('rejects with what the function throws, rather than throwing', async () => {
    const failing = resolver(() => {
      throw new Error('no value');
    });
    // A throw from resolve itself would fail the test before expect sees it.
    await expect(failing.resolve({})).rejects.toThrow('no value');
  });

  it('has no origin, since it evaluates no expression of a script', () => {
    expect(resolver(() => undefined).origin).toBeUndefined();
  });
});
