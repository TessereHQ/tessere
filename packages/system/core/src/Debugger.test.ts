import { describe, expect, it } from '@jest/globals';
import { BREAKPOINT_KINDS, debugName, isDebuggerProvider, NOOP_DEBUGGER } from './Debugger';

describe('isDebuggerProvider', () => {
  const provider = {
    forComponent: () => NOOP_DEBUGGER,
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  };

  it('accepts a value with the three methods', () => {
    expect(isDebuggerProvider(provider)).toBe(true);
  });

  it.each([
    ['without stop', { ...provider, stop: undefined }],
    ['a debugger handle', NOOP_DEBUGGER],
    ['null', null],
    ['a string', 'debugger'],
  ])('refuses %s', (_what, value) => {
    expect(isDebuggerProvider(value)).toBe(false);
  });
});

describe('NOOP_DEBUGGER', () => {
  it('is not enabled', () => {
    expect(NOOP_DEBUGGER.enabled).toBe(false);
  });

  it('runs the function of a frame, and gives what it gives', async () => {
    await expect(NOOP_DEBUGGER.frame({ name: 'Workflow(greet)' }, () => Promise.resolve(42))).resolves.toBe(42);
  });

  it('throws on what the function of a frame throws', async () => {
    const failure = new Error('no');
    await expect(NOOP_DEBUGGER.frame({ name: 'Workflow(greet)' }, () => Promise.reject(failure))).rejects.toBe(failure);
  });

  it('resolves a point at once', async () => {
    await expect(NOOP_DEBUGGER.point({ name: 'step', values: { params: {} } })).resolves.toBeUndefined();
  });

  it('gives a timeout that aborts after its milliseconds', async () => {
    const signal = NOOP_DEBUGGER.timeout(5);
    expect(signal.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).name).toBe('TimeoutError');
  });

  it('cannot be changed', () => {
    expect(Object.isFrozen(NOOP_DEBUGGER)).toBe(true);
  });
});

describe('debugName', () => {
  it.each([
    ['a type with an id', 'Route', 'greet', 'Route(greet)'],
    ['a type without one', 'Handler', undefined, 'Handler'],
    ['a type with an empty id', 'Handler', '', 'Handler'],
  ])('names %s', (_what, type, id, name) => {
    expect(debugName(type, id)).toBe(name);
  });

  it.each([
    ['with its @, reached through a reference', 'HttpConnector', 'shop', true, 'HttpConnector(@shop)'],
    ['without the @, reached otherwise', 'HttpConnector', 'shop', false, 'HttpConnector(shop)'],
    ['without the @, unless the reference is given', 'HttpConnector', 'shop', undefined, 'HttpConnector(shop)'],
    ['by its type alone, without an id, even through a reference', 'Handler', undefined, true, 'Handler'],
    ['by its type alone, with an empty id, even through a reference', 'Handler', '', true, 'Handler'],
  ])('names a definition %s', (_what, type, id, reference, name) => {
    expect(debugName(type, id, { reference })).toBe(name);
  });
});

describe('BREAKPOINT_KINDS', () => {
  it('holds the kinds with points that breakpoints pause at', () => {
    expect([...BREAKPOINT_KINDS].sort()).toEqual(
      ['agent', 'call', 'command', 'mock', 'responder', 'route', 'step', 'test', 'workflow'].sort(),
    );
  });

  it('cannot be changed', () => {
    expect(Object.isFrozen(BREAKPOINT_KINDS)).toBe(true);
  });
});
