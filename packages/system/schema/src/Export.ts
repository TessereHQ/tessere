import type { Schema, SchemaFormats } from '@tessere/core';
import { hasDefault } from './Check';
import { findFormat } from './Formats';

/** A JSON Schema, draft 2020-12, as MCP clients and model providers take it. */
export type JsonSchema = Readonly<Record<string, unknown>>;

// A pattern that the whole string must match, as JSON Schema, whose patterns
// match anywhere in a string, writes it.
function anchored(pattern: string): string {
  return `^(?:${pattern})$`;
}

function exported(schema: Schema, formats: SchemaFormats): Record<string, unknown> {
  const json: Record<string, unknown> = {};
  const type = schema.type === 'map' ? 'object' : schema.type;
  if (type !== 'any') {
    json.type = schema.nullable === true ? [type, 'null'] : type;
  }
  if (schema.title !== undefined) {
    json.title = schema.title;
  }
  if (schema.description !== undefined) {
    json.description = schema.description;
  }
  if (schema.enum !== undefined) {
    json.enum = schema.nullable === true ? [...schema.enum, null] : [...schema.enum];
  }
  if (schema.format !== undefined) {
    json.format = schema.format;
  }
  // A pattern-based format of the distribution: JSON Schema only knows its
  // name, so its pattern goes with it.
  const formatPattern = schema.format === undefined ? undefined : findFormat(schema.format, formats)?.pattern;
  const patterns = [schema.pattern, formatPattern].filter((pattern) => pattern !== undefined);
  const [first, second] = patterns;
  if (first !== undefined) {
    json.pattern = anchored(first);
  }
  if (second !== undefined) {
    json.allOf = [{ pattern: anchored(second) }];
  }
  for (const keyword of [
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'minItems',
    'maxItems',
    'uniqueItems',
  ] as const) {
    if (schema[keyword] !== undefined) {
      json[keyword] = schema[keyword];
    }
  }
  if (schema.type === 'array' && schema.items !== undefined) {
    json.items = exported(schema.items, formats);
  }
  if (schema.type === 'object') {
    const properties = schema.properties ?? [];
    json.properties = Object.fromEntries(
      properties.map((property) => {
        const each = exported(property.schema, formats);
        return [property.name, hasDefault(property) ? { ...each, default: structuredClone(property.default) } : each];
      }),
    );
    const required = properties
      .filter((property) => property.required === true && !hasDefault(property))
      .map(({ name }) => name);
    if (required.length > 0) {
      json.required = required;
    }
    json.additionalProperties = schema.additionalProperties === true;
  }
  if (schema.type === 'map' && schema.values !== undefined) {
    json.additionalProperties = exported(schema.values, formats);
  }
  if (schema.examples !== undefined) {
    json.examples = structuredClone(schema.examples);
  }
  return json;
}

/**
 * A schema as JSON Schema, draft 2020-12, for MCP clients and model providers
 * (SCH-040). The JSON Schema accepts exactly the values the schema does: it
 * writes out the rules in which Tessere differs from JSON Schema's defaults,
 * which are closed objects, types a keyword implies, and patterns that match
 * the whole string. The exception is a format checked in code, which JSON
 * Schema can only name. `sensitive` is left out.
 *
 * @param formats The formats of the distribution, whose patterns go with
 *   their names.
 */
export function toJsonSchema(schema: Schema, formats: SchemaFormats = {}): JsonSchema {
  return exported(schema, formats);
}
