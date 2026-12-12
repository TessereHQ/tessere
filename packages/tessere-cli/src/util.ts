// The helpers that the CLI Distribution's services.yaml mounts on its
// JavaScript engine, which expressions find on util (CORE-051, RT-020): the
// Standard Distribution's, so that a script's expressions find the same on
// both. They are the distribution's own, as a custom distribution's
// ./lib/util.js is, and so are the libraries they are built on, so they are a
// copy of @tessere/tessere's src/util.ts rather than an import of it, which
// would install the Standard Distribution's listeners too.
import { randomUUID } from 'node:crypto';
import dayjs from 'dayjs';
import type { ConfigType, Dayjs } from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import { JSONPath } from 'jsonpath-plus';
import _ from 'lodash';

dayjs.extend(utc);

// Left out of lodash: these compile strings to code, reach lodash's
// internals, run later, or give a different result on every run, which a
// durable workflow can't replay (RT-021).
const OMITTED_FROM_LODASH: ReadonlySet<string> = new Set([
  'template',
  'templateSettings',
  'runInContext',
  'mixin',
  'noConflict',
  'chain',
  'random',
  'shuffle',
  'sample',
  'sampleSize',
  'now',
  'uniqueId',
  'debounce',
  'throttle',
  'delay',
  'defer',
]);

/**
 * `util.lodash`: lodash 4, as an object of its functions, without those
 * that compile text to code, reach its internals, run later or give a
 * different value on each run (RT-021).
 */
export const lodash: Readonly<Record<string, unknown>> = Object.freeze(
  Object.fromEntries(Object.entries(_).filter(([name]) => !OMITTED_FROM_LODASH.has(name))),
);

/**
 * `util.jsonpath`: the values that a JSONPath query matches in data, as a
 * list. A filter, such as `[?(@.age > 18)]`, is evaluated safely, never as
 * code (RT-022).
 */
export function jsonpath(json: object, path: string): unknown[] {
  return JSONPath({ path, json, eval: 'safe', wrap: true }) as unknown[];
}

/**
 * `util.date`: a Day.js date in UTC. It needs a value, since the current
 * time would differ on every run (RT-023).
 */
export function date(value: ConfigType): Dayjs {
  if (value === undefined || value === null) {
    throw new Error('util.date needs a value: the current time would differ on every run');
  }
  return dayjs.utc(value);
}

function text(helper: string, value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`util.${helper} needs a string`);
  }
  return value;
}

/** `util.base64`: Base64 for strings (RT-024). */
export const base64 = Object.freeze({
  encode: (value: unknown): string => Buffer.from(text('base64.encode', value)).toString('base64'),
  decode: (value: unknown): string => Buffer.from(text('base64.decode', value), 'base64').toString(),
});

/**
 * `util.uuid`: a random UUID, version 4. It differs on every run, so
 * services.yaml mounts it with `varies: true` (RT-025).
 */
export function uuid(): string {
  return randomUUID();
}
