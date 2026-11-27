// JSON Pointers (RFC 6901), which say where a value is in the document and in
// a request, and helpers for the plain data the document is.

/** Whether a value is an object: not null, not a list. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One key of a pointer, with `~` and `/` escaped. */
export function escapeKey(key: string): string {
  return key.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** A pointer from its keys, such as `/items/0/quantity`. */
export function toPointer(keys: readonly (string | number)[]): string {
  return keys.map((key) => `/${escapeKey(String(key))}`).join('');
}

/** The keys of a pointer, or undefined if it isn't one. */
export function parsePointer(pointer: string): string[] | undefined {
  if (pointer === '') {
    return [];
  }
  if (!pointer.startsWith('/')) {
    return undefined;
  }
  return pointer
    .slice(1)
    .split('/')
    .map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** The value a pointer names in `root`, or undefined if there is none. */
export function valueAt(root: unknown, pointer: string): unknown {
  const keys = parsePointer(pointer);
  if (keys === undefined) {
    return undefined;
  }
  let value = root;
  for (const key of keys) {
    if (Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key)) {
      value = value[Number(key)];
    } else if (isRecord(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      return undefined;
    }
  }
  return value;
}
