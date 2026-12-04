import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Run, stepsTo, Thread } from './Threads';
import type { Frame } from './Threads';

function frames(): { route: Frame; workflow: Frame; call: Frame; other: Frame } {
  const thread = new Thread(1, 'GET /greet', undefined, new Run());
  const route: Frame = { name: 'Route(greet)', source: undefined, parent: undefined, thread, reached: undefined };
  const workflow: Frame = { name: 'Workflow(greet)', source: undefined, parent: route, thread, reached: undefined };
  const call: Frame = { name: 'HttpConnector(hello)', source: undefined, parent: workflow, thread, reached: undefined };
  const other: Frame = { name: 'Workflow(other)', source: undefined, parent: route, thread, reached: undefined };
  return { route, workflow, call, other };
}

describe('stepping', () => {
  const { route, workflow, call, other } = frames();

  it('into: pauses at the next point, in whatever frame', () => {
    expect([route, workflow, call, other].every((frame) => stepsTo({ mode: 'into', from: workflow }, frame))).toBe(
      true,
    );
  });

  it('over: pauses at a point of the frame it was at, or of one that holds it', () => {
    const over = { mode: 'over' as const, from: workflow };
    expect([workflow, route, call, other].map((frame) => stepsTo(over, frame))).toEqual([true, true, false, false]);
  });

  it('out: pauses at a point of a frame that holds the one it was at', () => {
    const out = { mode: 'out' as const, from: workflow };
    expect([workflow, route, call, other].map((frame) => stepsTo(out, frame))).toEqual([false, true, false, false]);
    expect(stepsTo({ mode: 'out', from: route }, route)).toBe(false);
  });

  it('pauses at the next point when it knows no frame', () => {
    expect(stepsTo({ mode: 'over', from: undefined }, call)).toBe(true);
  });
});

describe('timeouts of an execution (DBG-016)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("don't count the time a thread of the execution is paused", () => {
    const run = new Run();
    const signal = run.timeout(100);
    jest.advanceTimersByTime(60);
    run.pause();
    run.pause();
    jest.advanceTimersByTime(1000);
    run.resume();
    jest.advanceTimersByTime(1000);
    expect(signal.aborted).toBe(false);
    run.resume();
    jest.advanceTimersByTime(39);
    expect(signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect((signal.reason as DOMException).name).toBe('TimeoutError');
  });

  it('start counting once the execution goes on, for one given while it is paused', () => {
    const run = new Run();
    run.pause();
    const signal = run.timeout(10);
    jest.advanceTimersByTime(100);
    expect(signal.aborted).toBe(false);
    run.resume();
    jest.advanceTimersByTime(10);
    expect(signal.aborted).toBe(true);
    // One that has aborted doesn't count again.
    run.pause();
    run.resume();
  });

  it('count on, to the end, once the execution has ended', () => {
    const run = new Run();
    const signal = run.timeout(10);
    run.pause();
    run.end();
    jest.advanceTimersByTime(10);
    expect(signal.aborted).toBe(true);
  });
});
