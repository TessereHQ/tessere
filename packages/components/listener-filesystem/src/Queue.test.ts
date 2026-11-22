import { describe, expect, it } from '@jest/globals';
import { Queue } from './Queue';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Lets the promises that are settled run what follows them.
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

// A queue whose tasks wait until they are let go, and that records when each
// starts and ends.
function queueOf(concurrency: number) {
  const log: string[] = [];
  const gates = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  const queue = new Queue<string>(concurrency, async (key, task) => {
    log.push(`start ${key}:${task}`);
    const gate = deferred();
    gates.set(task, gate);
    await gate.promise;
    log.push(`end ${key}:${task}`);
  });
  const finish = async (task: string) => {
    gates.get(task)?.resolve();
    await flush();
  };
  return { queue, log, finish };
}

describe('Queue', () => {
  it('runs at most its concurrency at once, in the order the tasks came', async () => {
    const { queue, log, finish } = queueOf(2);
    queue.add('a', 'a1');
    queue.add('b', 'b1');
    queue.add('c', 'c1');
    expect(log).toEqual(['start a:a1', 'start b:b1']);
    expect([queue.size, queue.runningKeys()]).toEqual([1, ['a', 'b']]);
    await finish('b1');
    expect(log).toEqual(['start a:a1', 'start b:b1', 'end b:b1', 'start c:c1']);
    await finish('a1');
    await finish('c1');
    expect(queue.runningKeys()).toEqual([]);
  });

  it('runs the tasks of one key one after another', async () => {
    const { queue, log, finish } = queueOf(4);
    queue.add('a', 'a1');
    queue.add('a', 'a2');
    queue.add('b', 'b1');
    expect(log).toEqual(['start a:a1', 'start b:b1']);
    await finish('a1');
    expect(log.slice(2)).toEqual(['end a:a1', 'start a:a2']);
    await finish('a2');
    await finish('b1');
  });

  it('lets a waiting task absorb the next of its key', async () => {
    const { queue, log, finish } = queueOf(1);
    const absorb = (waiting: string, next: string) =>
      waiting.startsWith('change') && next.startsWith('change') ? next : undefined;
    queue.add('a', 'create', absorb);
    queue.add('a', 'change1', absorb);
    queue.add('a', 'change2', absorb);
    queue.add('a', 'delete', absorb);
    expect(queue.size).toBe(2);
    await finish('create');
    await finish('change2');
    await finish('delete');
    expect(log.filter((line) => line.startsWith('start'))).toEqual([
      'start a:create',
      'start a:change2',
      'start a:delete',
    ]);
  });

  it('drops what is waiting, and settles once what runs has finished', async () => {
    const { queue, finish } = queueOf(1);
    queue.add('a', 'a1');
    queue.add('b', 'b1');
    queue.add('c', 'c1');
    expect(queue.clear()).toBe(2);
    let settled = false;
    const done = queue.settled().then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    await finish('a1');
    await done;
    expect([settled, queue.size, queue.runningKeys()]).toEqual([true, 0, []]);
  });

  it('goes on after a task that fails', async () => {
    const ran: string[] = [];
    const queue = new Queue<string>(1, (_, task) => {
      ran.push(task);
      return task === 'bad' ? Promise.reject(new Error('broken')) : Promise.resolve();
    });
    queue.add('a', 'bad');
    queue.add('a', 'good');
    await flush();
    await queue.settled();
    expect(ran).toEqual(['bad', 'good']);
  });
});
