/** A value as the debugger shows it: its text, and, for one that opens, the reference to its entries. */
export type Variable = {
  readonly name: string;
  readonly value: string;
  readonly type?: string;
  readonly variablesReference: number;
  readonly indexedVariables?: number;
  readonly namedVariables?: number;
  readonly evaluateName?: string;
};

/** The most entries the debugger is given at once (section 8 of the proposal). */
export const PAGE = 100;

// What a reference stands for: a value, the thread that owns it, the
// expression that reads it, and, for a page of an object's entries, their
// keys.
type Entry = {
  readonly owner: number;
  readonly value: unknown;
  readonly path: string | undefined;
  readonly keys?: readonly string[];
};

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * A value as plain data: an error as its name, message and code, which the
 * debugger shows as an object, and anything else as it is.
 */
export function plain(value: unknown): unknown {
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code;
    return { name: value.name, message: value.message, ...(code === undefined ? {} : { code }) };
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The variables of the threads that are paused: each value that opens gets a
 * reference, which a debugger asks for its entries with, and which goes when
 * the thread that owns it goes on (DAP's references hold only while a thread
 * is paused). Every text is masked, so that no secret is shown (NFR-002).
 */
export class Variables {
  private next = 1;
  private readonly entries = new Map<number, Entry>();

  /** @param mask Replaces the secrets in a text. */
  constructor(private readonly mask: (text: string) => string) {}

  /**
   * A value of a thread as a variable, by its name.
   *
   * @param path The expression that reads it, for the debugger to copy or
   *   watch. Undefined for a value that no expression of its own reads.
   */
  variable(owner: number, name: string, value: unknown, path: string | undefined): Variable {
    const shown = plain(value);
    return {
      name,
      value: this.text(shown),
      type: typeOf(shown),
      variablesReference: this.reference(owner, shown, path),
      ...(Array.isArray(shown) ? { indexedVariables: shown.length } : {}),
      ...(path === undefined ? {} : { evaluateName: path }),
    };
  }

  /**
   * The entries of an object, as variables of a scope, such as what a point
   * exposes, each read by its name, or as an entry of `path`, such as
   * `config.port`.
   */
  scope(owner: number, values: Readonly<Record<string, unknown>>, path?: string): number {
    return this.add({ owner, value: values, path, keys: Object.keys(values) }, true);
  }

  /**
   * The entries of what a reference stands for, from `start`, at most
   * `count`: a list's items by index, an object's by name, in pages of
   * `PAGE`, and an empty list for a reference that has gone.
   */
  children(reference: number, filter?: 'indexed' | 'named', start = 0, count = 0): Variable[] {
    const entry = this.entries.get(reference);
    if (entry === undefined) {
      return [];
    }
    const { owner, value, path } = entry;
    if (Array.isArray(value)) {
      if (filter === 'named') {
        return [];
      }
      const end = count > 0 ? Math.min(value.length, start + count) : value.length;
      const items: Variable[] = [];
      for (let index = start; index < end; index++) {
        items.push(
          this.variable(
            owner,
            String(index),
            value[index],
            path === undefined ? undefined : `${path}[${String(index)}]`,
          ),
        );
      }
      return items;
    }
    if (!isObject(value) || filter === 'indexed') {
      return [];
    }
    const keys = entry.keys ?? Object.keys(value);
    // An object with more entries than a page opens to its pages first.
    if (keys.length > PAGE) {
      const pages: Variable[] = [];
      for (let first = 0; first < keys.length; first += PAGE) {
        const slice = keys.slice(first, first + PAGE);
        pages.push({
          name: `[${String(first)}…${String(first + slice.length - 1)}]`,
          value: '',
          variablesReference: this.add({ owner, value, path, keys: slice }, true),
        });
      }
      return pages;
    }
    return keys.map((key) => this.variable(owner, key, value[key], path === undefined ? key : member(path, key)));
  }

  /** Lets go of the references of a thread that goes on. */
  release(owner: number): void {
    for (const [reference, entry] of this.entries) {
      if (entry.owner === owner) {
        this.entries.delete(reference);
      }
    }
  }

  /** Lets go of every reference. */
  clear(): void {
    this.entries.clear();
  }

  /** A value as text, as the debugger shows it beside its name, masked. */
  text(value: unknown, depth = 0): string {
    if (typeof value === 'string') {
      return JSON.stringify(this.mask(value));
    }
    if (value === undefined) {
      return 'undefined';
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      return String(value);
    }
    if (typeof value === 'function') {
      return 'ƒ';
    }
    if (typeof value === 'symbol') {
      return this.mask(value.toString());
    }
    if (Array.isArray(value)) {
      return `Array(${String(value.length)})`;
    }
    if (depth > 0) {
      return '{…}';
    }
    const shown = plain(value) as Record<string, unknown>;
    const parts: string[] = [];
    let length = 2;
    for (const [key, entry] of Object.entries(shown)) {
      const part = `${key}: ${this.text(entry, depth + 1)}`;
      if (length + part.length > 80) {
        parts.push('…');
        break;
      }
      parts.push(part);
      length += part.length + 2;
    }
    return `{${parts.join(', ')}}`;
  }

  private reference(owner: number, value: unknown, path: string | undefined): number {
    if (Array.isArray(value) ? value.length === 0 : !isObject(value) || Object.keys(value).length === 0) {
      return 0;
    }
    return this.add({ owner, value, path }, false);
  }

  private add(entry: Entry, always: boolean): number {
    if (!always && !Array.isArray(entry.value) && !isObject(entry.value)) {
      return 0;
    }
    const reference = this.next++;
    this.entries.set(reference, entry);
    return reference;
  }
}

function typeOf(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'array' : typeof value;
}

// The expression that reads an entry of an object, as JavaScript writes it.
function member(path: string, key: string): string {
  return IDENTIFIER.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}
