import { describe, expect, it } from '@jest/globals';
import { Partitions } from './Partitions';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// A queue whose messages wait to be finished by the test.
function queue(concurrency: number, readAhead = 10) {
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const paused: string[] = [];
  const resumed: string[] = [];
  const partitions = new Partitions<string>(
    concurrency,
    readAhead,
    async (partition, message) => {
      started.push(`${partition}:${message}`);
      const gate = deferred();
      gates.set(message, gate.resolve);
      await gate.promise;
      if (message.startsWith('fail')) {
        throw new Error('It reports its own failure');
      }
    },
    (partition) => paused.push(partition),
    (partition) => resumed.push(partition),
  );
  const finish = async (message: string): Promise<void> => {
    gates.get(message)?.();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { partitions, started, finish, paused, resumed };
}

describe('Partitions', () => {
  it('runs the messages of a partition one at a time, in order, and partitions side by side', async () => {
    const { partitions, started, finish } = queue(5);
    partitions.add('a', '1');
    partitions.add('a', '2');
    partitions.add('b', '3');
    expect(started).toEqual(['a:1', 'b:3']);
    expect(partitions.runningPartitions()).toEqual(['a', 'b']);
    expect(partitions.size).toBe(1);
    await finish('1');
    expect(started).toEqual(['a:1', 'b:3', 'a:2']);
    await finish('2');
    await finish('3');
    await partitions.settled();
    expect(partitions.runningPartitions()).toEqual([]);
  });

  it('runs at most concurrency messages at once, across the partitions', async () => {
    const { partitions, started, finish } = queue(2);
    partitions.add('a', '1');
    partitions.add('b', '2');
    partitions.add('c', '3');
    expect(started).toEqual(['a:1', 'b:2']);
    await finish('1');
    expect(started).toEqual(['a:1', 'b:2', 'c:3']);
  });

  it('goes on after a message that fails', async () => {
    const { partitions, started, finish } = queue(1);
    partitions.add('a', 'fail-1');
    partitions.add('a', '2');
    await finish('fail-1');
    expect(started).toEqual(['a:fail-1', 'a:2']);
  });

  it('tells when a partition has too many messages waiting, and when it has room again', async () => {
    const { partitions, finish, paused, resumed } = queue(1, 4);
    for (const message of ['1', '2', '3', '4', '5']) {
      partitions.add('a', message);
    }
    expect(paused).toEqual(['a']);
    await finish('1');
    expect(resumed).toEqual([]);
    await finish('2');
    expect(resumed).toEqual(['a']);
  });

  it('drops the messages waiting for a partition, and waits for the one running', async () => {
    const { partitions, started, finish, resumed } = queue(1, 2);
    partitions.add('a', '1');
    partitions.add('a', '2');
    partitions.add('a', '3');
    partitions.add('b', '4');
    expect(partitions.drop('a')).toBe(2);
    expect(partitions.drop('c')).toBe(0);
    let settled = false;
    const done = partitions.settledFor('a').then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    await finish('1');
    await done;
    expect(started).toEqual(['a:1', 'b:4']);
    expect(resumed).toEqual([]);
  });

  it('clears every message waiting', () => {
    const { partitions } = queue(1);
    partitions.add('a', '1');
    partitions.add('a', '2');
    partitions.add('b', '3');
    expect(partitions.clear()).toBe(2);
    expect(partitions.size).toBe(0);
  });
});
