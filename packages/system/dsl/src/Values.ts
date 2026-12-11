import type { ManifestSchema } from '@tessere/manifest';
import { ListValue, ObjectValue, Template } from './Node';
import type { AttributeValue } from './Node';

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  v: '\v',
  '0': '\0',
};

function cookEscape(match: string, escape: string): string {
  if (escape.startsWith('u{') || /^u[0-9a-fA-F]/.test(escape)) {
    const codePoint = Number.parseInt(escape.replace(/[u{}]/g, ''), 16);
    return codePoint > 0x10ffff ? match : String.fromCodePoint(codePoint);
  }
  if (/^x[0-9a-fA-F]/.test(escape)) {
    return String.fromCharCode(Number.parseInt(escape.slice(1), 16));
  }
  // A line continuation produces nothing.
  if (/^[\r\n\u2028\u2029]/.test(escape)) {
    return '';
  }
  return SIMPLE_ESCAPES[escape] ?? escape;
}

/** The text that written text stands for, escapes applied (DSL-053). */
export function cook(text: string): string {
  return text.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, cookEscape);
}

/** The text a quoted string literal stands for, as in JavaScript (DSL-053). */
export function unquote(raw: string): string {
  return cook(raw.slice(1, -1));
}

type Literal = string | number | boolean | null;

/** The JSON value of a string, number, boolean or null as written. */
export function literalValue(raw: string): Literal {
  if (raw === 'true') {
    return true;
  }
  if (raw === 'false') {
    return false;
  }
  if (raw === 'null') {
    return null;
  }
  if (raw.startsWith('"') || raw.startsWith("'")) {
    return unquote(raw);
  }
  // Numeric separators group digits and do not change the value (DSL-104).
  const digits = raw.replaceAll('_', '');
  return digits.startsWith('-') ? -Number(digits.slice(1)) : Number(digits);
}

/** The JSON form of a value, or undefined if part of it is only known later. */
export function plainValue(value: AttributeValue): unknown {
  if (typeof value === 'string') {
    return literalValue(value);
  }
  if (value instanceof ListValue) {
    const items = value.items.map(plainValue);
    return items.includes(undefined) ? undefined : items;
  }
  if (value instanceof ObjectValue) {
    const entries = value.entries.map(({ name, value: entry }) => [name, plainValue(entry)] as const);
    return entries.some(([, entry]) => entry === undefined) ? undefined : Object.fromEntries(entries);
  }
  return undefined;
}

// The JSON type of a value, or undefined if that is only known later.
function typeOf(value: AttributeValue): string | undefined {
  if (value instanceof Template) {
    return 'string';
  }
  if (value instanceof ListValue) {
    return 'array';
  }
  if (value instanceof ObjectValue) {
    return 'object';
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const literal = literalValue(value);
  return literal === null ? 'null' : typeof literal;
}

function matchesType(expected: string, value: AttributeValue): boolean {
  const type = typeOf(value);
  if (expected === 'integer') {
    return type === 'number' && Number.isInteger(plainValue(value));
  }
  return expected === type;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
    );
  }
  return a === b;
}

function listOfJson(values: readonly unknown[]): string {
  return values.map((value) => JSON.stringify(value)).join(', ');
}

function numberProblem(value: number, schema: ManifestSchema): string | null {
  if (schema.minimum !== undefined && value < schema.minimum) {
    return `must be at least ${schema.minimum}`;
  }
  if (schema.maximum !== undefined && value > schema.maximum) {
    return `must be at most ${schema.maximum}`;
  }
  return null;
}

function stringProblem(value: string, schema: ManifestSchema): string | null {
  // JSON Schema counts characters as code points.
  const length = Array.from(value).length;
  if (schema.minLength !== undefined && length < schema.minLength) {
    return `must be at least ${schema.minLength} characters long`;
  }
  if (schema.maxLength !== undefined && length > schema.maxLength) {
    return `must be at most ${schema.maxLength} characters long`;
  }
  if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
    return `must match ${schema.pattern}`;
  }
  return null;
}

function listProblem(value: ListValue, schema: ManifestSchema): string | null {
  const { length } = value.items;
  // A list an item of which couldn't be read may have more (DSL-101).
  if (schema.minItems !== undefined && length < schema.minItems && !value.incomplete) {
    return `needs at least ${schema.minItems} items`;
  }
  if (schema.maxItems !== undefined && length > schema.maxItems) {
    return `can have at most ${schema.maxItems} items`;
  }
  return null;
}

/**
 * What is wrong with a value according to a schema, for the DSL author, or null.
 * Checks the value itself: what is nested in a list or object is checked in turn.
 * `format` is only an annotation, as JSON Schema defines it by default.
 */
export function valueProblem(value: AttributeValue, schema: ManifestSchema): string | null {
  const type = typeOf(value);
  if (schema.type !== undefined && type !== undefined) {
    const expected = [schema.type].flat();
    if (!expected.some((name) => matchesType(name, value))) {
      return `must be of type ${expected.join(' or ')}, not ${type}`;
    }
  }

  const plain = plainValue(value);
  if (plain !== undefined) {
    if (schema.enum !== undefined && !schema.enum.some((option) => sameJson(option, plain))) {
      return `must be one of ${listOfJson(schema.enum)}`;
    }
    if (schema.const !== undefined && !sameJson(schema.const, plain)) {
      return `must be ${JSON.stringify(schema.const)}`;
    }
  }

  if (typeof plain === 'number') {
    return numberProblem(plain, schema);
  }
  if (typeof plain === 'string') {
    return stringProblem(plain, schema);
  }
  return value instanceof ListValue ? listProblem(value, schema) : null;
}
