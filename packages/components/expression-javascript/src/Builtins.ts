import { randomUUID } from 'node:crypto';
import { ExpressionError } from '@tessere/core';
import dayjs from 'dayjs';
import type { ConfigType } from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import { JSONPath } from 'jsonpath-plus';
import lodash from 'lodash';

dayjs.extend(utc);

// Names of the language itself, always available.
export const LANGUAGE_NAMES: ReadonlySet<string> = new Set([
  'undefined',
  'NaN',
  'Infinity',
]);

// Not offered to expressions: these compile strings to code, reach lodash's
// internals, run later, or give a different result on every run, which durable
// workflows cannot replay.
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

function pick(
  source: object,
  names: readonly string[],
): Readonly<Record<string, unknown>> {
  const copy: Record<string, unknown> = {};
  for (const name of names) {
    copy[name] = (source as Record<string, unknown>)[name];
  }
  return Object.freeze(copy);
}

function curatedLodash(): Readonly<Record<string, unknown>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(lodash).filter(([name]) => !OMITTED_FROM_LODASH.has(name)),
    ),
  );
}

function date(value: ConfigType): dayjs.Dayjs {
  if (value === undefined || value === null) {
    throw new ExpressionError(
      'util.date needs a value: the current time would differ on every run',
    );
  }
  return dayjs.utc(value);
}

function jsonpath(json: object, path: string): unknown[] {
  return JSONPath({ path, json, eval: 'safe', wrap: true }) as unknown[];
}

function text(helper: string, value: unknown): string {
  if (typeof value !== 'string') {
    throw new ExpressionError(`${helper} needs a string`);
  }
  return value;
}

const base64 = Object.freeze({
  encode: (value: unknown) =>
    Buffer.from(text('util.base64.encode', value)).toString('base64'),
  decode: (value: unknown) =>
    Buffer.from(text('util.base64.decode', value), 'base64').toString(),
});

// Copies, so that an expression can never change the real objects.
const BUILTINS: Readonly<Record<string, unknown>> = Object.freeze({
  Math: pick(
    Math,
    Object.getOwnPropertyNames(Math).filter((name) => name !== 'random'),
  ),
  JSON: pick(JSON, ['parse', 'stringify']),
  Object: pick(Object, ['keys', 'values', 'entries', 'fromEntries']),
  Array: pick(Array, ['isArray', 'from', 'of']),
  Number: Object.freeze(
    Object.assign((value: unknown) => Number(value), {
      isFinite: Number.isFinite,
      isInteger: Number.isInteger,
      isNaN: Number.isNaN,
      parseFloat: Number.parseFloat,
      parseInt: Number.parseInt,
      MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
      MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
    }),
  ),
  String: Object.freeze(
    Object.assign((value: unknown) => String(value), {
      fromCharCode: String.fromCharCode,
    }),
  ),
  Boolean: Object.freeze((value: unknown) => Boolean(value)),
  parseInt: Number.parseInt,
  parseFloat: Number.parseFloat,
  util: Object.freeze({
    lodash: curatedLodash(),
    jsonpath,
    date,
    base64,
    // Differs on every run, so the engine reports its use: see EXJS-011.
    uuid: () => randomUUID(),
  }),
});

export const BUILTIN_NAMES: readonly string[] = Object.keys(BUILTINS);
export const BUILTIN_VALUES: readonly unknown[] = Object.values(BUILTINS);

export function isBuiltin(name: string): boolean {
  return Object.hasOwn(BUILTINS, name);
}
