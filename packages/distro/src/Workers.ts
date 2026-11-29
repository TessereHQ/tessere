import type { Worker } from '@tessere/runtime';

// How many workers `tessere run` runs a service on, and which worker a
// process is. A worker is a process on the same machine that runs the whole
// service; the process `tessere run` started is then their primary, which
// shares the listeners' ports between them.

/** The environment variable that says how many workers `tessere run` runs. */
export const WORKERS_VARIABLE = 'TESSERE_WORKERS';

/**
 * The environment variable that gives each worker its number, from 1, which
 * the primary sets, with `TESSERE_WORKERS` set to the count.
 */
export const WORKER_VARIABLE = 'TESSERE_WORKER';

/**
 * How many workers a value of `TESSERE_WORKERS`, or of `--workers`, asks
 * for, on a machine with `cpus` CPUs: one if there is no value, or it is
 * empty; a whole number above 0 is that many, and 0 is one for each CPU; a
 * percentage from 1% to 100% is that share of the CPUs, rounded down, and at
 * least one.
 *
 * @param source Where the value comes from, such as `TESSERE_WORKERS`, which
 *   the error names.
 * @throws Error naming the source and the values it takes, for any other
 *   value, such as `-1`, `1.5`, `0%`, `150%` or `auto`.
 */
export function resolveWorkers(value: string | undefined, cpus: number, source: string): number {
  const available = Math.max(1, Math.floor(cpus));
  if (value === undefined || value === '') {
    return 1;
  }
  if (/^(0|[1-9]\d*)$/.test(value)) {
    const count = Number(value);
    if (Number.isSafeInteger(count)) {
      return count === 0 ? available : count;
    }
  }
  const share = /^([1-9]\d*)%$/.exec(value)?.[1];
  if (share !== undefined && Number(share) <= 100) {
    return Math.max(1, Math.floor((available * Number(share)) / 100));
  }
  throw new Error(
    `${source} is ${JSON.stringify(value)}, which is not a number of workers. It takes a whole number, such as 4; 0, for one worker for each CPU; or a share of the CPUs from 1% to 100%, such as 50%`,
  );
}

/**
 * The worker a process is, as the primary of `tessere run` gives it in its
 * environment: `TESSERE_WORKER`, its number, and `TESSERE_WORKERS`, the
 * count. Undefined for a process the primary didn't start.
 */
export function workerOf(env: Readonly<Record<string, string | undefined>>): Worker | undefined {
  const positive = (value: string | undefined) =>
    value !== undefined && /^[1-9]\d*$/.test(value) ? Number(value) : undefined;
  const number = positive(env[WORKER_VARIABLE]);
  const count = positive(env[WORKERS_VARIABLE]);
  return number !== undefined && count !== undefined && number <= count ? { number, count } : undefined;
}
