// Names of the language itself, always available.
export const LANGUAGE_NAMES: ReadonlySet<string> = new Set(['undefined', 'NaN', 'Infinity']);

function pick(source: object, names: readonly string[]): Readonly<Record<string, unknown>> {
  const copy: Record<string, unknown> = {};
  for (const name of names) {
    copy[name] = (source as Record<string, unknown>)[name];
  }
  return Object.freeze(copy);
}

// The helpers of the language, which every expression has, as copies, so
// that an expression can never change the real objects. `util` holds what a
// distribution mounts on the engine instead (EXJS-010).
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
});

export const BUILTIN_NAMES: readonly string[] = Object.keys(BUILTINS);
export const BUILTIN_VALUES: readonly unknown[] = Object.values(BUILTINS);

export function isBuiltin(name: string): boolean {
  return Object.hasOwn(BUILTINS, name);
}
