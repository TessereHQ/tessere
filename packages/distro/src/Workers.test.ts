import { describe, expect, it } from '@jest/globals';
import { resolveWorkers, workerOf } from './Workers';

describe('resolveWorkers', () => {
  it('runs one worker when no value is given, or an empty one', () => {
    expect(resolveWorkers(undefined, 4, 'TESSERE_WORKERS')).toBe(1);
    expect(resolveWorkers('', 4, 'TESSERE_WORKERS')).toBe(1);
  });

  it('runs as many workers as a whole number says, even more than the CPUs', () => {
    expect(resolveWorkers('1', 4, 'TESSERE_WORKERS')).toBe(1);
    expect(resolveWorkers('3', 4, 'TESSERE_WORKERS')).toBe(3);
    expect(resolveWorkers('16', 4, 'TESSERE_WORKERS')).toBe(16);
  });

  it('runs one worker for each CPU for 0', () => {
    expect(resolveWorkers('0', 4, 'TESSERE_WORKERS')).toBe(4);
    expect(resolveWorkers('0', 1, 'TESSERE_WORKERS')).toBe(1);
  });

  it('runs a share of the CPUs for a percentage, rounded down, and at least one', () => {
    expect(resolveWorkers('50%', 4, 'TESSERE_WORKERS')).toBe(2);
    expect(resolveWorkers('75%', 4, 'TESSERE_WORKERS')).toBe(3);
    expect(resolveWorkers('100%', 4, 'TESSERE_WORKERS')).toBe(4);
    expect(resolveWorkers('50%', 3, 'TESSERE_WORKERS')).toBe(1);
    expect(resolveWorkers('10%', 4, 'TESSERE_WORKERS')).toBe(1);
    expect(resolveWorkers('1%', 1, 'TESSERE_WORKERS')).toBe(1);
  });

  it('counts at least one CPU', () => {
    expect(resolveWorkers('0', 0, 'TESSERE_WORKERS')).toBe(1);
    expect(resolveWorkers('100%', 0, 'TESSERE_WORKERS')).toBe(1);
  });

  it('refuses any other value, naming where it comes from and the values it takes', () => {
    for (const value of ['-1', '1.5', '0%', '150%', '50 %', ' 4', '04', '4x', 'auto', '1e3', '99999999999999999999']) {
      expect(() => resolveWorkers(value, 4, '--workers')).toThrow(
        `--workers is ${JSON.stringify(value)}, which is not a number of workers. It takes a whole number, such as 4; 0, for one worker for each CPU; or a share of the CPUs from 1% to 100%, such as 50%`,
      );
    }
  });
});

describe('workerOf', () => {
  it('gives the worker the primary started a process as', () => {
    expect(workerOf({ TESSERE_WORKER: '2', TESSERE_WORKERS: '4' })).toEqual({ number: 2, count: 4 });
    expect(workerOf({ TESSERE_WORKER: '4', TESSERE_WORKERS: '4' })).toEqual({ number: 4, count: 4 });
  });

  it('gives nothing for a process the primary did not start', () => {
    expect(workerOf({})).toBeUndefined();
    // What an operator sets is not a worker.
    expect(workerOf({ TESSERE_WORKERS: '4' })).toBeUndefined();
    expect(workerOf({ TESSERE_WORKER: '1', TESSERE_WORKERS: '50%' })).toBeUndefined();
    expect(workerOf({ TESSERE_WORKER: '5', TESSERE_WORKERS: '4' })).toBeUndefined();
    expect(workerOf({ TESSERE_WORKER: '0', TESSERE_WORKERS: '4' })).toBeUndefined();
  });
});
