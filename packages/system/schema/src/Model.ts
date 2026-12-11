import type { Schema, SchemaFormats, SchemaType } from '@tessere/core';
import { checkValue, hasDefault, isObject, keyPath } from './Check';
import { findFormat, formatNames, wholePattern } from './Formats';

/** The types there are (SCH-002). */
export const SCHEMA_TYPES: readonly SchemaType[] = [
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'map',
  'any',
];

/** The keywords that apply only to some types, by keyword (SCH-004). */
export const KEYWORD_TYPES: Readonly<Record<string, readonly SchemaType[]>> = {
  minLength: ['string'],
  maxLength: ['string'],
  pattern: ['string'],
  minimum: ['number', 'integer'],
  maximum: ['number', 'integer'],
  exclusiveMinimum: ['number', 'integer'],
  exclusiveMaximum: ['number', 'integer'],
  items: ['array'],
  minItems: ['array'],
  maxItems: ['array'],
  uniqueItems: ['array'],
  properties: ['object'],
  additionalProperties: ['object'],
  values: ['map'],
  enum: ['string', 'integer'],
};

const COUNTS = ['minLength', 'maxLength', 'minItems', 'maxItems'] as const;
const BOUNDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const;

// The problems of one schema and the schemas inside it, each prefixed with
// where it is.
function problemsOf(schema: Schema, at: string, formats: SchemaFormats, problems: string[]): void {
  const where = at === '' ? '' : `${at}: `;
  if (!SCHEMA_TYPES.includes(schema.type)) {
    problems.push(`${where}'${schema.type}' is not a type. Types: ${SCHEMA_TYPES.join(', ')}`);
    return;
  }
  for (const [keyword, types] of Object.entries(KEYWORD_TYPES)) {
    if ((schema as Record<string, unknown>)[keyword] !== undefined && !types.includes(schema.type)) {
      problems.push(`${where}'${keyword}' doesn't apply to the type ${schema.type}`);
    }
  }
  for (const count of COUNTS) {
    const value = schema[count];
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      problems.push(`${where}'${count}' must be an integer, 0 or more`);
    }
  }
  for (const bound of BOUNDS) {
    const value = schema[bound];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      problems.push(`${where}'${bound}' must be a number`);
    }
  }
  if (schema.pattern !== undefined) {
    try {
      wholePattern(schema.pattern);
    } catch (error) {
      problems.push(`${where}'pattern' is not a valid regular expression: ${(error as Error).message}`);
    }
  }
  if (schema.format !== undefined) {
    const format = findFormat(schema.format, formats);
    if (format === undefined) {
      problems.push(`${where}'${schema.format}' is not a format. Formats: ${formatNames(formats).join(', ')}`);
    } else if (format.type !== schema.type) {
      problems.push(`${where}the format '${schema.format}' is for the type ${format.type}, not ${schema.type}`);
    }
  }
  if (schema.enum !== undefined) {
    const integer = schema.type === 'integer';
    if (
      schema.enum.length === 0 ||
      !schema.enum.every((value) => (integer ? Number.isInteger(value) : typeof value === 'string'))
    ) {
      problems.push(`${where}'enum' must list ${integer ? 'integers' : 'strings'}, at least one`);
    }
  }
  if (schema.items !== undefined) {
    problemsOf(schema.items, `${at}[]`, formats, problems);
  } else if (schema.type === 'array') {
    problems.push(`${where}a list needs the schema of its items`);
  }
  if (schema.values !== undefined) {
    problemsOf(schema.values, `${at}{}`, formats, problems);
  } else if (schema.type === 'map') {
    problems.push(`${where}a map needs the schema of its values`);
  }
  const names = new Set<string>();
  for (const property of schema.properties ?? []) {
    const path = keyPath(at, property.name);
    if (names.has(property.name)) {
      problems.push(`${where}the property '${property.name}' is declared twice`);
    }
    names.add(property.name);
    problemsOf(property.schema, path, formats, problems);
    if (hasDefault(property)) {
      if (property.required === true) {
        problems.push(`${path}: a property with a default can't be required`);
      }
      const checked = checkValue(property.schema, property.default, { formats, what: 'The default' });
      if (!checked.ok) {
        problems.push(`${path}: ${checked.problems.map(({ message }) => message).join('; ')}`);
      }
    }
  }
  for (const [index, example] of (schema.examples ?? []).entries()) {
    const checked = checkValue(schema, example, { formats, what: `Example ${index + 1}` });
    if (!checked.ok) {
      problems.push(`${where}${checked.problems.map(({ message }) => message).join('; ')}`);
    }
  }
}

/**
 * What is wrong with a schema, such as one a library user writes in code
 * (FW-009), or nothing. A script's schemas are checked when it is validated,
 * so they have no problems here.
 */
export function validateSchema(schema: Schema, formats: SchemaFormats = {}): string[] {
  const problems: string[] = [];
  if (!isObject(schema)) {
    return ['A schema must be an object'];
  }
  problemsOf(schema, '', formats, problems);
  return problems;
}

/**
 * A schema of an object without some of its properties, such as a tool's
 * parameters without those a script binds, which a model neither chooses
 * nor sees. A schema that is not of an object is given as it is.
 */
export function withoutProperties(schema: Schema, names: readonly string[]): Schema {
  if (schema.type !== 'object' || names.length === 0) {
    return schema;
  }
  return { ...schema, properties: (schema.properties ?? []).filter(({ name }) => !names.includes(name)) };
}

const LEFT_OUT = Symbol('left out');

function redacted(schema: Schema, value: unknown, mask: string | undefined): unknown {
  if (schema.sensitive === true) {
    return mask === undefined || value === undefined ? LEFT_OUT : mask;
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    const items = schema.items;
    if (items.sensitive === true && mask === undefined) {
      return LEFT_OUT;
    }
    return value.map((item) => redacted(items, item, mask));
  }
  if (!isObject(value)) {
    return value;
  }
  const entries: [string, unknown][] = [];
  for (const [key, entry] of Object.entries(value)) {
    const inner = schema.type === 'map' ? schema.values : schema.properties?.find(({ name }) => name === key)?.schema;
    const shown = inner === undefined ? entry : redacted(inner, entry, mask);
    if (shown !== LEFT_OUT) {
      entries.push([key, shown]);
    }
  }
  return Object.fromEntries(entries);
}

/** How `redact` treats a value that is sensitive. */
export type RedactOptions = {
  /**
   * What each value that is sensitive is replaced with, such as `‹sensitive›`
   * in what a debugger shows (DBG-014), so that it shows that the value is
   * there, but not what it is. Without it, the value is left out.
   */
  mask?: string | undefined;
};

/**
 * A value as logs and events may show it (WF-024): without the values its
 * schema marks `sensitive`, at any depth. A property, or a map's value, that
 * is sensitive is left out of its object, and a list whose items are
 * sensitive is left out as a whole. A value that is sensitive as a whole
 * gives undefined. With a `mask`, each sensitive value is replaced with it
 * instead, a list's items each, and nothing is left out.
 */
export function redact(schema: Schema | undefined, value: unknown, options: RedactOptions = {}): unknown {
  if (schema === undefined) {
    return value;
  }
  const shown = redacted(schema, value, options.mask);
  return shown === LEFT_OUT ? undefined : shown;
}

/** Whether a schema marks any value inside it, or itself, as sensitive. */
export function hasSensitive(schema: Schema): boolean {
  return (
    schema.sensitive === true ||
    (schema.items !== undefined && hasSensitive(schema.items)) ||
    (schema.values !== undefined && hasSensitive(schema.values)) ||
    (schema.properties ?? []).some(({ schema: inner }) => hasSensitive(inner))
  );
}
