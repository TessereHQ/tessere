import type { Problem, Schema, SchemaFormats, SchemaType } from '@tessere/core';
import { toData } from './Data';
import { findFormat, formatNoun, wholePattern } from './Formats';

/** A value checked against a schema: the value, with defaults applied, or every problem found. */
export type SchemaCheck = { ok: true; value: unknown } | { ok: false; problems: Problem[] };

export type CheckOptions = {
  /** The formats of the distribution, besides the built-in ones. */
  formats?: SchemaFormats | undefined;
  /** What the whole value is, for a problem with it, such as `The parameters`. `The value` by default. */
  what?: string | undefined;
};

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** The path of a key inside a value, as an expression reads it: `a.b`, or `a["x-y"]`. */
export function keyPath(path: string, key: string): string {
  if (IDENTIFIER.test(key)) {
    return path === '' ? key : `${path}.${key}`;
  }
  return `${path}[${JSON.stringify(key)}]`;
}

/** The path of an item inside a list, as an expression reads it: `a[2]`. */
export function itemPath(path: string, index: number): string {
  return `${path}[${index}]`;
}

/** Whether a value is an object: not null, not a list. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** How a problem names the values of a type, such as `an integer`. */
export function typeNoun(type: SchemaType): string {
  switch (type) {
    case 'string':
      return 'a string';
    case 'number':
      return 'a number';
    case 'integer':
      return 'an integer';
    case 'boolean':
      return 'true or false';
    case 'object':
    case 'map':
      return 'an object';
    case 'array':
      return 'a list';
    case 'any':
      return 'a value';
  }
}

function hasType(type: SchemaType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
    case 'map':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'any':
      return true;
  }
}

/** A value as one canonical JSON text, whatever the order of its keys, to compare values. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

/** Whether a property has a default: its key is there, whatever the value. */
export function hasDefault(property: { readonly default?: unknown }): boolean {
  return Object.hasOwn(property, 'default');
}

function listOf(values: readonly unknown[]): string {
  return values.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join(', ');
}

// The state of checking one value.
class Checker {
  readonly problems: Problem[] = [];

  constructor(
    private readonly formats: SchemaFormats,
    private readonly what: string,
  ) {}

  private report(path: string, code: string, text: string): void {
    const subject = path === '' ? this.what : path;
    this.problems.push({ path, code, message: `${subject} ${text}` });
  }

  // Checks a value that is there, and applies the defaults inside it. It
  // returns the value, which a default may have changed. A value has one
  // schema, so it reports at most one problem of its own; the values inside
  // it report theirs.
  visit(schema: Schema, value: unknown, path: string): unknown {
    if (value === null && (schema.nullable === true || schema.type === 'any')) {
      return value;
    }
    if (!hasType(schema.type, value)) {
      const noun = typeNoun(schema.type);
      this.report(path, 'type', `must be ${noun}${schema.nullable === true ? ' or null' : ''}`);
      return value;
    }
    if (schema.enum !== undefined && !schema.enum.some((option) => option === value)) {
      this.report(path, 'enum', `must be one of ${listOf(schema.enum)}`);
      return value;
    }
    if (schema.format !== undefined && !this.matchesFormat(schema.format, value)) {
      this.report(path, 'format', `must be ${formatNoun(schema.format)}`);
      return value;
    }
    if (typeof value === 'string') {
      this.checkString(schema, value, path);
    } else if (typeof value === 'number') {
      this.checkNumber(schema, value, path);
    } else if (Array.isArray(value)) {
      return this.checkArray(schema, value, path);
    } else if (isObject(value) && schema.type === 'object') {
      return this.checkObject(schema, value, path);
    } else if (isObject(value) && schema.type === 'map' && schema.values !== undefined) {
      const values = schema.values;
      for (const [key, entry] of Object.entries(value)) {
        if (entry !== undefined) {
          value[key] = this.visit(values, entry, keyPath(path, key));
        }
      }
    }
    return value;
  }

  private matchesFormat(name: string, value: unknown): boolean {
    const format = findFormat(name, this.formats);
    // An unknown format is a mistake in the schema, which validateSchema reports.
    return format === undefined || format.test(value);
  }

  private checkString(schema: Schema, value: string, path: string): void {
    // Counted in code points, so that an emoji is one character.
    const length = Array.from(value).length;
    if (schema.minLength !== undefined && length < schema.minLength) {
      this.report(path, 'minLength', `must be at least ${schema.minLength} characters long`);
    } else if (schema.maxLength !== undefined && length > schema.maxLength) {
      this.report(path, 'maxLength', `must be at most ${schema.maxLength} characters long`);
    } else if (schema.pattern !== undefined && !wholePattern(schema.pattern).test(value)) {
      this.report(path, 'pattern', `must match the pattern ${schema.pattern}`);
    }
  }

  private checkNumber(schema: Schema, value: number, path: string): void {
    if (schema.minimum !== undefined && value < schema.minimum) {
      this.report(path, 'minimum', `must be at least ${schema.minimum}`);
    } else if (schema.maximum !== undefined && value > schema.maximum) {
      this.report(path, 'maximum', `must be at most ${schema.maximum}`);
    } else if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      this.report(path, 'exclusiveMinimum', `must be greater than ${schema.exclusiveMinimum}`);
    } else if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      this.report(path, 'exclusiveMaximum', `must be less than ${schema.exclusiveMaximum}`);
    }
  }

  private checkArray(schema: Schema, value: unknown[], path: string): unknown[] {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      this.report(
        path,
        'minItems',
        `must have at least ${schema.minItems} ${schema.minItems === 1 ? 'item' : 'items'}`,
      );
    } else if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      this.report(path, 'maxItems', `must have at most ${schema.maxItems} ${schema.maxItems === 1 ? 'item' : 'items'}`);
    } else if (schema.uniqueItems === true && new Set(value.map(canonical)).size !== value.length) {
      this.report(path, 'uniqueItems', 'must not have two equal items');
    }
    const items = schema.items;
    if (items !== undefined) {
      value.forEach((item, index) => {
        value[index] = this.visit(items, item, itemPath(path, index));
      });
    }
    return value;
  }

  // The properties in the order the schema declares them, then the keys it
  // doesn't, in the order the value has them. A key whose value is undefined
  // counts as left out.
  private checkObject(schema: Schema, value: Record<string, unknown>, path: string): Record<string, unknown> {
    const properties = schema.properties ?? [];
    for (const property of properties) {
      const at = keyPath(path, property.name);
      if (value[property.name] === undefined) {
        if (hasDefault(property)) {
          value[property.name] = this.visit(property.schema, structuredClone(property.default), at);
        } else if (property.required === true) {
          this.problems.push({ path: at, code: 'required', message: `${at} is required` });
        }
        continue;
      }
      value[property.name] = this.visit(property.schema, value[property.name], at);
    }
    if (schema.additionalProperties !== true) {
      const names = properties.map(({ name }) => name);
      for (const [key, entry] of Object.entries(value)) {
        if (entry === undefined || names.includes(key)) {
          continue;
        }
        const at = keyPath(path, key);
        const available = names.length === 0 ? 'none' : names.join(', ');
        this.problems.push({ path: at, code: 'unknown', message: `${at} is not a property. Available: ${available}` });
      }
    }
    return value;
  }
}

/**
 * Checks a value against a schema (SCH-030), on a copy to which the schema's
 * defaults are applied. The copy is the value as data (`toData`, SCH-031): a
 * value with a `toJSON` method, such as a date, is checked, and given, as
 * what that method gives. It reports every problem, at most one for each
 * value at each path, in the order of the properties and the items, and never
 * shows the value itself. The schema is taken to be valid: `validateSchema`
 * checks it.
 *
 * @param value The value, as JSON gives it. Undefined counts as missing.
 * @throws TypeError for a value that holds itself.
 */
export function checkValue(schema: Schema, value: unknown, options: CheckOptions = {}): SchemaCheck {
  const checker = new Checker(options.formats ?? {}, options.what ?? 'The value');
  if (value === undefined) {
    return {
      ok: false,
      problems: [{ path: '', code: 'required', message: `${options.what ?? 'The value'} must be given` }],
    };
  }
  const result = checker.visit(schema, toData(value), '');
  return checker.problems.length === 0 ? { ok: true, value: result } : { ok: false, problems: checker.problems };
}
