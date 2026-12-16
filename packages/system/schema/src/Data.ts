export type DataOptions = {
  /**
   * Whether every list and object is a new one, which can be changed without
   * changing the value given: `true` by default. With `false`, a list or an
   * object is new only where something inside it was converted, and is the
   * one given otherwise, so that a value that is already data is given back
   * as it is, without a copy.
   */
  copy?: boolean | undefined;
};

/**
 * A value as data (SCH-031): at any depth, a value that has a `toJSON`
 * method, such as a `Date`, a Day.js date or a `URL`, becomes what that
 * method gives, called as `JSON.stringify` calls it, with the key or the
 * index the value is under. Binary data, an `ArrayBuffer` or a view of one,
 * such as a `Buffer` or a `Uint8Array`, is kept as it is, since its `toJSON`,
 * `{ type: "Buffer", data: [...] }`, isn't what it means. Any other object
 * becomes a plain object of its own enumerable properties, as JSON writes it,
 * so that an `Error`, a `RegExp`, a `Map` or a `Set` becomes `{}`. Every
 * value that isn't an object is kept as it is, also where JSON would change
 * it, such as `NaN`, `undefined` in a list, a function or a `bigint`, so that
 * a key whose value is `undefined` stays in its object.
 *
 * It walks the value once, depth first.
 *
 * @throws TypeError for a value that holds itself, which JSON can't write.
 */
export function toData(value: unknown, options: DataOptions = {}): unknown {
  return new Converter(options.copy !== false).convert(value, '');
}

// Whether a value is binary data, whose toJSON is left alone.
function isBinary(value: object): boolean {
  return ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof SharedArrayBuffer;
}

// Sets a key of a plain object as its own property, also `__proto__`, which
// an assignment would take for the object's prototype.
function put(object: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
  } else {
    object[key] = value;
  }
}

// The state of converting one value.
class Converter {
  // The lists and objects being converted, from the outermost to the current
  // one, to refuse a value that holds itself.
  private readonly path = new Set<object>();

  constructor(private readonly copy: boolean) {}

  convert(value: unknown, key: string): unknown {
    if (typeof value !== 'object' || value === null || isBinary(value)) {
      return value;
    }
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      // As JSON.stringify does: what toJSON gives is converted inside, but
      // its own toJSON is not called again.
      const given: unknown = toJSON.call(value, key);
      return typeof given === 'object' && given !== null && !isBinary(given) ? this.inside(given, this.copy) : given;
    }
    return this.inside(value, this.copy);
  }

  // A list or an object with what is inside it converted: new if `copy` is
  // true, or if something inside changed.
  private inside(value: object, copy: boolean): unknown {
    if (this.path.has(value)) {
      throw new TypeError('The value holds itself, which JSON cannot write');
    }
    this.path.add(value);
    try {
      return Array.isArray(value) ? this.list(value, copy) : this.object(value, copy);
    } finally {
      this.path.delete(value);
    }
  }

  private list(value: readonly unknown[], copy: boolean): unknown[] {
    let result: unknown[] | undefined = copy ? new Array<unknown>(value.length) : undefined;
    for (let index = 0; index < value.length; index++) {
      const item = value[index];
      const data = this.convert(item, String(index));
      if (result === undefined && data !== item) {
        result = value.slice(0, index);
      }
      if (result !== undefined) {
        result[index] = data;
      }
    }
    return result ?? (value as unknown[]);
  }

  private object(value: object, copy: boolean): object {
    // Any object that isn't a plain one, such as an instance of a class, is
    // made a plain one, as JSON writes it.
    const prototype: unknown = Object.getPrototypeOf(value);
    const plain = prototype === Object.prototype || prototype === null;
    const entries = Object.entries(value);
    let result: Record<string, unknown> | undefined = copy || !plain ? {} : undefined;
    for (let index = 0; index < entries.length; index++) {
      const [key, entry] = entries[index] as [string, unknown];
      const data = this.convert(entry, key);
      if (result === undefined && data !== entry) {
        result = Object.fromEntries(entries.slice(0, index));
      }
      if (result !== undefined) {
        put(result, key, data);
      }
    }
    return result ?? value;
  }
}
