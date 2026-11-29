import { availableParallelism, hostname, totalmem } from 'node:os';
import type { IProcessValues, Schema, SchemaProperty } from '@tessere/core';

// Each value it can give: its schema, and how it is read when the service
// starts.
type Source = { schema: Schema; read: () => unknown };

// The bytes the process may use: the limit of its control group, such as a
// container's, when there is one below the machine's memory, and otherwise
// the machine's memory. Without a limit, Node reports a huge number, or 0
// where it can't tell.
function memory(): number {
  const total = totalmem();
  const limit = process.constrainedMemory();
  return limit > 0 && limit < total ? limit : total;
}

// A whole number above 0, written as JSON writes it.
function positive(value: string | undefined): number | undefined {
  return value !== undefined && /^[1-9]\d*$/.test(value) ? Number(value) : undefined;
}

// Which worker of how many runs the service: what the primary of `tessere
// run` gives each worker in TESSERE_WORKER and TESSERE_WORKERS, and worker 1
// of 1 for a process it didn't start, such as a service that runs on one, or
// one wired up in TypeScript.
function worker(): { number: number; count: number } {
  const number = positive(process.env.TESSERE_WORKER);
  const count = positive(process.env.TESSERE_WORKERS);
  return number !== undefined && count !== undefined && number <= count ? { number, count } : { number: 1, count: 1 };
}

const SOURCES: Readonly<Record<string, Source>> = {
  pid: {
    schema: { type: 'integer', description: 'The id of the process.' },
    read: () => process.pid,
  },
  arch: {
    schema: { type: 'string', description: "The CPU architecture Node.js was built for, such as 'x64' or 'arm64'." },
    read: () => process.arch,
  },
  platform: {
    schema: { type: 'string', description: "The operating system, such as 'linux' or 'darwin'." },
    read: () => process.platform,
  },
  cpus: {
    schema: { type: 'integer', description: 'How many CPUs the process may use.' },
    read: () => availableParallelism(),
  },
  memory: {
    schema: {
      type: 'integer',
      description: "The bytes of memory the process may use: its container's limit, if it has one, else the machine's.",
    },
    read: memory,
  },
  hostname: {
    schema: { type: 'string', description: "The machine's host name, which is the pod's name in Kubernetes." },
    read: () => hostname(),
  },
  worker: {
    schema: {
      type: 'integer',
      description: 'The number of the worker that runs the service, from 1, of a service that runs on several.',
    },
    read: () => worker().number,
  },
  workers: {
    schema: { type: 'integer', description: 'How many workers run the service: 1 unless TESSERE_WORKERS says more.' },
    read: () => worker().count,
  },
};

/** The names of the values `ProcessValues` can give, in the order it gives them. */
export const PROCESS_VALUE_NAMES: readonly string[] = Object.keys(SOURCES);

/**
 * The values a script's `Config` reads as `process` in the Standard
 * Distribution (CORE-045, RT-018): `pid`, `arch`, `platform`, `cpus`,
 * `memory`, `hostname`, `worker` and `workers`. A distribution can give a
 * subset of them, by naming them.
 */
export class ProcessValues implements IProcessValues {
  readonly schema: Schema;
  private readonly sources: readonly [string, Source][];

  /**
   * Gives the values `names` lists, in the order of `PROCESS_VALUE_NAMES`,
   * or all of them when `names` is undefined. Throws an error naming each
   * name that is not one of them, so that a service definition that asks for
   * one fails when it is loaded.
   */
  constructor(names?: readonly string[]) {
    const chosen = [...new Set(names ?? PROCESS_VALUE_NAMES)];
    const unknown = chosen.filter((name) => !Object.hasOwn(SOURCES, name));
    if (unknown.length > 0) {
      throw new Error(
        `ProcessValues has no value ${unknown.map((name) => `'${name}'`).join(', ')}. It has: ${PROCESS_VALUE_NAMES.join(', ')}`,
      );
    }
    this.sources = Object.entries(SOURCES).filter(([name]) => chosen.includes(name));
    const properties: SchemaProperty[] = this.sources.map(([name, { schema }]) => ({ name, schema, required: true }));
    this.schema = { type: 'object', properties };
  }

  getValues(): Readonly<Record<string, unknown>> {
    return Object.fromEntries(this.sources.map(([name, { read }]) => [name, read()]));
  }
}
