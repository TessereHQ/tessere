/** One way a value differs from what a test expected of it, at a path, such as `result.cost`. */
export type Difference = {
  readonly path: string;
  readonly message: string;
};

/**
 * Whether a value is plain data's object: one written with `{}`, not an
 * instance of a class. Its prototype is the `Object.prototype` of any realm,
 * whose own prototype is null, so that an object a copy made elsewhere, such
 * as in another context, counts too.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

const SHOWN = 120;

/**
 * The id of an instance that has a `getId()` giving a string, such as a
 * `GraphqlQuery`, or undefined for one that has none, or whose `getId()` throws.
 */
function idOf(value: object): string | undefined {
  try {
    const { getId } = value as { getId?: unknown };
    const id: unknown = typeof getId === 'function' ? getId.call(value) : undefined;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A value as a report shows it: as JSON, shortened if long. An instance of a
 * class is shown by its class, and by its id if it has one, as `the
 * GraphqlQuery 'product'`, so that two instances that differ show which each is.
 */
export function show(value: unknown): string {
  if (value === undefined) {
    return 'undefined';
  }
  if (typeof value === 'function') {
    return 'a function';
  }
  if (typeof value === 'symbol' || typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'object' && value !== null && !isPlainObject(value) && !Array.isArray(value)) {
    const id = idOf(value);
    return id === undefined ? `a ${value.constructor.name}` : `the ${value.constructor.name} '${id}'`;
  }
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    // A circular structure.
    text = 'a value that cannot be shown';
  }
  return text.length > SHOWN ? `${text.slice(0, SHOWN - 1)}…` : text;
}

/** A path with one more key, as an expression reads it: `result.cost`, or `headers["content-type"]`. */
export function keyPath(path: string, key: string): string {
  const step = /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
  return path === '' ? step.replace(/^\./, '') : `${path}${step}`;
}

function same(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b));
}

/**
 * How a value differs from an example of it: an object checks only the keys
 * it gives; a list must have as many entries, each checked in turn the same
 * way; any other value must be equal, as must an instance of a class, such as
 * the query a request refers to, which is the same instance.
 */
export function differences(expected: unknown, actual: unknown, path: string): Difference[] {
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) {
      return [{ path, message: `expected an object, got ${show(actual)}` }];
    }
    return Object.entries(expected).flatMap(([key, value]) => differences(value, actual[key], keyPath(path, key)));
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      return [{ path, message: `expected a list, got ${show(actual)}` }];
    }
    if (actual.length !== expected.length) {
      const entries = expected.length === 1 ? 'entry' : 'entries';
      return [{ path, message: `expected ${expected.length} ${entries}, got ${actual.length}: ${show(actual)}` }];
    }
    return expected.flatMap((value, index) => differences(value, actual[index], `${path}[${index}]`));
  }
  return same(expected, actual) ? [] : [{ path, message: `expected ${show(expected)}, got ${show(actual)}` }];
}

/** Whether a value matches an example of it (`differences`). */
export function isLike(expected: unknown, actual: unknown): boolean {
  return differences(expected, actual, '').length === 0;
}

/**
 * Whether two values are equal entirely: objects with the same keys, each
 * with an equal value, and lists with the same entries, in order. A key
 * whose value is undefined counts as left out (SCH-007).
 */
export function isEqual(a: unknown, b: unknown): boolean {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = (value: Record<string, unknown>) => Object.keys(value).filter((key) => value[key] !== undefined);
    const left = keys(a);
    const right = keys(b);
    return left.length === right.length && left.every((key) => Object.hasOwn(b, key) && isEqual(a[key], b[key]));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => isEqual(value, b[index]));
  }
  return same(a, b);
}

/**
 * A value as plain data, as an expectation compares it: what JSON keeps of
 * it, or undefined for what it can't hold.
 */
export function plainData(value: unknown): unknown {
  if (value === undefined) {
    return undefined;
  }
  // A function gives no JSON at all, which JSON.parse refuses.
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * An error as an expectation reads it: its `message`, its `code` if it has
 * one, and the other fields it holds, such as a `WorkflowParamsError`'s
 * `problems`, as plain data. Its `cause` and stack are left out.
 */
export function errorValue(error: unknown): Record<string, unknown> {
  if (typeof error !== 'object' || error === null) {
    return { message: String(error) };
  }
  const value: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(error)) {
    if (key === 'cause' || key === 'stack') {
      continue;
    }
    const data = plainData(field);
    if (data !== undefined) {
      value[key] = data;
    }
  }
  const { message, code } = error as { message?: unknown; code?: unknown };
  value.message = typeof message === 'string' ? message : show(error);
  if (typeof code === 'string') {
    value.code = code;
  }
  return value;
}
