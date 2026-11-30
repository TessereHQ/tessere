import { describe, expect, it } from '@jest/globals';
import { Work } from './Work';

describe('Work', () => {
  it('runs tasks in the order they came, at most concurrency at once', async () => {
    const started: number[] = [];
    const finish: (() => void)[] = [];
    const work = new Work<number>(2, (item) => {
      started.push(item);
      return new Promise<void>((resolve) => finish.push(resolve));
    });
    for (const item of [1, 2, 3]) {
      work.add(item);
    }
    expect([started, work.active, work.size]).toEqual([[1, 2], 2, 1]);
    finish.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual([1, 2, 3]);
    const settled = work.settled();
    for (const done of finish.splice(0)) {
      done();
    }
    await settled;
    expect(work.active).toBe(0);
  });

  it('drops the tasks waiting, and gives them, and goes on after a task that throws', async () => {
    const done: number[] = [];
    const work = new Work<number>(1, async (item) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (item === 1) {
        throw new Error('broken');
      }
      done.push(item);
    });
    work.add(1);
    work.add(2);
    work.add(3);
    expect(work.clear()).toEqual([2, 3]);
    work.add(4);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await work.settled();
    expect(done).toEqual([4]);
  });
});
