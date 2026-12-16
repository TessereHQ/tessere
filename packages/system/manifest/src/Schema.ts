import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import formats from 'ajv-formats';
import { breaksDependency, dependenciesOf, propertyOf } from './Manifest';
import type { ManifestSchema, ManifestType, SchemaOptions } from './Manifest';

/** A JSON Schema, as Ajv takes it. */
export type InstanceSchema = boolean | Readonly<Record<string, unknown>>;

// ajv-formats is a CommonJS module whose function is its default export.
const addFormats = (formats as unknown as { default?: typeof formats }).default ?? formats;

// A number as JSON writes it: no spaces, no leading zeros, no `+`, no hex.
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function typesOf(schema: Readonly<Record<string, unknown>>): string[] {
  const type = schema.type;
  if (typeof type === 'string') {
    return [type];
  }
  return Array.isArray(type) ? type.filter((t) => typeof t === 'string') : [];
}

/**
 * The JSON Schema an instance's values must match (FW-003): the type's
 * schema, in which a child block, a reference, a run-time value or a request
 * (`requestOf`) accepts anything, since by then it is an instance or a
 * resolver, and so does a schema block, which the DSL has checked (DSL-115). The `x-tessere`
 * keywords are left out. A schema that refers back to one it is inside, which
 * a `$defs` definition can (CORE-029), accepts anything from there on, so the
 * result has no cycles.
 */
export function instanceSchema(
  schema: ManifestSchema,
  enclosing: ReadonlySet<ManifestSchema> = new Set(),
): InstanceSchema {
  const options = schema['x-tessere'];
  if (
    enclosing.has(schema) ||
    options?.component !== undefined ||
    options?.reference !== undefined ||
    options?.expression === 'runtime' ||
    options?.requestOf !== undefined ||
    options?.schemaOf !== undefined ||
    options?.schema !== undefined
  ) {
    return true;
  }
  const inner = new Set(enclosing).add(schema);
  const { 'x-tessere': _options, properties, additionalProperties, items, ...rest } = schema;
  const result: Record<string, unknown> = { ...rest };
  if (properties !== undefined) {
    result.properties = Object.fromEntries(
      Object.entries(properties).map(([name, property]) => [name, instanceSchema(property, inner)]),
    );
  }
  if (additionalProperties !== undefined) {
    result.additionalProperties =
      typeof additionalProperties === 'boolean' ? additionalProperties : instanceSchema(additionalProperties, inner);
  }
  if (items !== undefined) {
    result.items = instanceSchema(items, inner);
  }
  return result;
}

/**
 * The values with each string converted where the schema expects a number,
 * an integer or a boolean, such as one read from an environment variable. A
 * string converts only if it is written exactly as JSON writes the value:
 * `"8080"` and `"true"` convert, `" 8080"`, `"0x1F"` and `"yes"` do not, so
 * that the check then rejects them. Nothing else is converted.
 */
export function coerce(schema: InstanceSchema, value: unknown): unknown {
  if (typeof schema === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const types = typesOf(schema);
    if (types.length === 0 || types.includes('string')) {
      return value;
    }
    if ((types.includes('integer') || types.includes('number')) && NUMBER.test(value)) {
      return Number(value);
    }
    if (types.includes('boolean') && (value === 'true' || value === 'false')) {
      return value === 'true';
    }
    return value;
  }
  if (Array.isArray(value)) {
    const items = schema.items as InstanceSchema | undefined;
    return items === undefined ? value : value.map((item) => coerce(items, item));
  }
  if (isPlainObject(value)) {
    const properties = (schema.properties ?? {}) as Record<string, InstanceSchema>;
    const additional = schema.additionalProperties as InstanceSchema | undefined;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        coerce(Object.hasOwn(properties, key) ? (properties[key] ?? true) : (additional ?? true), item),
      ]),
    );
  }
  return value;
}

// A value as an error message shows it.
function show(value: unknown): string {
  if (typeof value === 'string') {
    return `'${value}'`;
  }
  if (value === undefined) {
    return 'nothing';
  }
  try {
    return JSON.stringify(value);
  } catch {
    // A circular structure, or a bigint.
    return 'a value that cannot be shown';
  }
}

// `/Config/port` as `Config.port`, and `/Routes/0` as `Routes[0]`.
function pathOf(pointer: string, name?: string): string {
  const segments = pointer
    .split('/')
    .slice(1)
    .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (name !== undefined) {
    segments.push(name);
  }
  return segments.reduce(
    (path, segment) => (/^\d+$/.test(segment) ? `${path}[${segment}]` : path === '' ? segment : `${path}.${segment}`),
    '',
  );
}

function valueAt(data: unknown, pointer: string): unknown {
  let value = data;
  for (const segment of pointer.split('/').slice(1)) {
    if (typeof value !== 'object' || value === null) {
      return undefined;
    }
    value = (value as Record<string, unknown>)[segment.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return value;
}

function withArticle(type: string): string {
  return /^[aeiou]/.test(type) ? `an ${type}` : `a ${type}`;
}

/** An error Ajv reports, as a sentence that names the property and value. */
export function describeError(error: ErrorObject, data: unknown): string {
  const path = pathOf(error.instancePath);
  const subject = path === '' ? 'The value' : path;
  const value = valueAt(data, error.instancePath);
  const params = error.params as Record<string, unknown>;
  switch (error.keyword) {
    case 'type': {
      const types = [params.type].flat().map(String).map(withArticle);
      return `${subject} must be ${types.join(' or ')}, not ${show(value)}`;
    }
    case 'enum': {
      const allowed = (params.allowedValues as unknown[]).map(show);
      return `${subject} must be one of ${allowed.join(', ')}, not ${show(value)}`;
    }
    case 'required':
      return `${pathOf(error.instancePath, String(params.missingProperty))} is required`;
    case 'additionalProperties':
      return `${pathOf(error.instancePath, String(params.additionalProperty))} is not a known property`;
    default:
      return `${subject} ${error.message ?? 'is not valid'}, not ${show(value)}`;
  }
}

/** The values of an instance do not match its type's schema (FW-003). */
export class InvalidValuesError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join('; '));
    this.name = 'InvalidValuesError';
  }
}

/**
 * A group of entries, or keys, of which a block, or an object, gives at most
 * one, and, if `required`, exactly one.
 */
type ExclusiveGroup = { names: readonly string[]; required: boolean };

/**
 * The groups of entries, or keys, that a schema's options say a block, or an
 * object, gives at most one of: its `exactlyOne`, required, its `atMostOne`,
 * and its `atMostOneGroups`. Each is checked on its own, so that a schema
 * with both keywords, such as the Redis connector's request, has both
 * checked.
 */
function exclusiveGroups(options: SchemaOptions | undefined): ExclusiveGroup[] {
  const groups: ExclusiveGroup[] = [];
  if (options?.exactlyOne !== undefined) {
    groups.push({ names: options.exactlyOne, required: true });
  }
  for (const names of [options?.atMostOne, ...(options?.atMostOneGroups ?? [])]) {
    if (names !== undefined) {
      groups.push({ names, required: false });
    }
  }
  return groups;
}

// A block that must give exactly one of some entries
// (`x-tessere.exactlyOne`), and gives none or several; or
// at most one of them (`x-tessere.atMostOne`), such as a handler's Workflow or
// Agent, and gives several; or at least one of them (`x-tessere.atLeastOne`),
// such as a validator's parts and condition, and gives none. A schema with
// both `exactlyOne` and `atMostOne` has each checked.
function exclusiveProblems(schema: ManifestSchema, values: Readonly<Record<string, unknown>>): string[] {
  const options = schema['x-tessere'];
  const problems: string[] = [];
  for (const { names, required } of exclusiveGroups(options)) {
    const given = names.filter((name) => values[name] !== undefined);
    if (given.length === 0 && required) {
      problems.push(`One of ${names.join(', ')} is required`);
    } else if (given.length > 1) {
      problems.push(`Only one of ${names.join(', ')} can be given, not ${given.join(' and ')}`);
    }
  }
  const some = options?.atLeastOne ?? [];
  if (some.length > 0 && some.every((name) => values[name] === undefined)) {
    problems.push(`At least one of ${some.join(', ')} is required`);
  }
  return problems;
}

// Values as a sentence lists them: `'a'`, `'a' or 'b'`, `'a', 'b' or 'c'`.
function either(values: readonly unknown[]): string {
  const shown = values.map(show);
  return shown.length <= 1 ? shown.join('') : `${shown.slice(0, -1).join(', ')} or ${shown.at(-1) ?? ''}`;
}

// An entry given while another attribute has none of the values that allow
// it (`x-tessere.onlyWhen`), such as a route's retryCount with onFailure
// retry, or left out while that attribute has one of the values that
// require it (`x-tessere.requiredWhen`). The attribute's value is the one
// given, or else its default. A run-time value is a resolver by now, which
// is not checked, as the DSL doesn't check an expression. Nor is a rule
// whose entry has a default, which the values always give (`dependenciesOf`).
function dependencyProblems(schema: ManifestSchema, values: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  for (const dependency of dependenciesOf(schema)) {
    const { rule, name, on, values: listed } = dependency;
    const given = values[on];
    const value = given === undefined ? propertyOf(schema, on)?.default : given;
    if (!breaksDependency(dependency, values[name] !== undefined, value)) {
      continue;
    }
    problems.push(
      rule === 'onlyWhen'
        ? `${name} can be given only when ${on} is ${either(listed)}, not ${show(value)}`
        : `${name} is required when ${on} is ${show(value)}`,
    );
  }
  return problems;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The part of an event's data that its schema marks as safe to show to
 * clients (`x-tessere.public`): each marked property whole, and of an object
 * property that is not marked, its own marked properties. Everything else is
 * left out, as is all of the data when the schema marks nothing.
 */
export function publicPart(schema: ManifestSchema | undefined, value: unknown): Record<string, unknown> {
  const part: Record<string, unknown> = {};
  if (schema?.properties === undefined || !isRecord(value)) {
    return part;
  }
  for (const [name, property] of Object.entries(schema.properties)) {
    const field = value[name];
    if (field === undefined) {
      continue;
    }
    if (property['x-tessere']?.public === true) {
      part[name] = field;
      continue;
    }
    const nested = publicPart(property, field);
    if (Object.keys(nested).length > 0) {
      part[name] = nested;
    }
  }
  return part;
}

/**
 * Checks the values an instance of a type is built from against the type's
 * schema (FW-003), after converting strings where the schema expects numbers
 * or booleans (`coerce`). Each type's schema is compiled once.
 */
export class ValuesChecker {
  private readonly ajv = addFormats(new Ajv2020({ allErrors: true, strict: false }));
  private readonly compiled = new WeakMap<ManifestType, { schema: InstanceSchema; validate: ValidateFunction }>();

  /**
   * @param type The type, as its manifest declares it, with each `$ref`
   *   resolved (`linkManifest`).
   * @param values The values by property name. An undefined value counts as
   *   not given.
   * @returns The values as converted.
   * @throws InvalidValuesError naming every problem.
   */
  check(type: ManifestType, values: Readonly<Record<string, unknown>>): Record<string, unknown> {
    let compiled = this.compiled.get(type);
    if (compiled === undefined) {
      const schema = instanceSchema(type.schema);
      compiled = { schema, validate: this.ajv.compile(schema) };
      this.compiled.set(type, compiled);
    }
    const { schema, validate } = compiled;
    const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
    const converted = coerce(schema, given) as Record<string, unknown>;
    const problems = validate(converted) ? [] : (validate.errors ?? []).map((error) => describeError(error, converted));
    problems.push(...exclusiveProblems(type.schema, converted), ...dependencyProblems(type.schema, converted));
    if (problems.length > 0) {
      throw new InvalidValuesError([...new Set(problems)]);
    }
    return converted;
  }
}
