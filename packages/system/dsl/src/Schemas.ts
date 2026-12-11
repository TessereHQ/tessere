import type { Schema, SchemaFormats, SchemaProperty, SchemaType } from '@tessere/core';
import { findFormat, formatOf } from '@tessere/schema';
import type { Manifest } from '@tessere/manifest';
import { IdReference, ListValue, NodeKind } from './Node';
import type { Attribute, Node } from './Node';
import { literalValue, plainValue } from './Values';

/** The keywords every schema block takes (DSL-116), by the type each implies, if any. */
export const KEYWORDS: Readonly<Record<string, SchemaType | null>> = {
  type: null,
  title: null,
  description: null,
  examples: null,
  nullable: null,
  sensitive: null,
  enum: null,
  format: null,
  minLength: 'string',
  maxLength: 'string',
  pattern: 'string',
  minimum: 'number',
  maximum: 'number',
  exclusiveMinimum: 'number',
  exclusiveMaximum: 'number',
  minItems: 'array',
  maxItems: 'array',
  uniqueItems: 'array',
  additionalProperties: 'object',
};

/** The keywords only a property takes (DSL-117). */
export const PROPERTY_KEYWORDS = ['required', 'default', 'name'] as const;

/** The children a schema block takes, by the type each implies. */
export const SCHEMA_CHILDREN: Readonly<Record<string, SchemaType>> = {
  Properties: 'object',
  Items: 'array',
  Values: 'map',
};

/** What a schema that refers to a named one may add to it (DSL-120). */
export const REFERRING_KEYWORDS: readonly string[] = [
  'type',
  'title',
  'description',
  'examples',
  'nullable',
  'sensitive',
];

/** Finds a named schema of the service's `Schemas` by its id. */
export type NamedSchemas = (id: string) => Node | undefined;

/**
 * The formats a distribution's manifests declare (SCH-021), as the DSL can
 * check them: a pattern-based format checks literal values, while a format
 * checked in code accepts every value, since the DSL doesn't run component
 * code (CORE-017).
 */
export function manifestFormats(manifests: readonly Manifest[]): SchemaFormats {
  const formats: Record<string, SchemaFormats[string]> = {};
  for (const manifest of manifests) {
    for (const [name, declaration] of Object.entries(manifest.formats ?? {})) {
      try {
        formats[name] =
          declaration.pattern === undefined
            ? { type: declaration.type, description: declaration.description, test: () => true }
            : formatOf(name, declaration);
      } catch {
        // A manifest that is not valid is reported when it is loaded.
      }
    }
  }
  return formats;
}

/** Whether two types can describe one value: an integer is a number. */
export function compatible(a: SchemaType, b: SchemaType): boolean {
  return a === b || (a === 'number' && b === 'integer') || (a === 'integer' && b === 'number');
}

/** The narrower of two compatible types: an integer rather than a number. */
export function narrower(a: SchemaType, b: SchemaType): SchemaType {
  return a === 'integer' || b === 'integer' ? 'integer' : a;
}

function attributeOf(node: Node, name: string): Attribute | undefined {
  return node.attributes.find((attribute) => attribute.name === name);
}

/** A child block of a schema block, such as its `Items`, or a collection, such as its `Properties`. */
export function childOf(node: Node, name: string, kind: NodeKind = NodeKind.Instance): Node | undefined {
  return node.children.find((child) => child.kind === kind && child.name === name);
}

/** The type an enum's values imply: strings, or integers. Undefined for anything else. */
export function enumType(values: readonly unknown[]): SchemaType | undefined {
  if (values.length > 0 && values.every((value) => typeof value === 'string')) {
    return 'string';
  }
  if (values.length > 0 && values.every((value) => Number.isInteger(value))) {
    return 'integer';
  }
  return undefined;
}

/** A type each entry of a schema block implies, with the entry (DSL-118). */
export function impliedTypes(node: Node, formats: SchemaFormats): { type: SchemaType; entry: string }[] {
  const implied: { type: SchemaType; entry: string }[] = [];
  for (const { name, value } of node.attributes) {
    const type = Object.hasOwn(KEYWORDS, name) ? KEYWORDS[name] : null;
    if (type !== null && type !== undefined) {
      implied.push({ type, entry: name });
    } else if (name === 'format' && typeof value === 'string') {
      const format = findFormat(String(literalValue(value)), formats);
      if (format !== undefined) {
        implied.push({ type: format.type, entry: name });
      }
    } else if (name === 'enum' && value instanceof ListValue) {
      const type = enumType(value.items.map(plainValue));
      if (type !== undefined) {
        implied.push({ type, entry: name });
      }
    }
  }
  for (const child of node.children) {
    const type = Object.hasOwn(SCHEMA_CHILDREN, child.name) ? SCHEMA_CHILDREN[child.name] : undefined;
    if (type !== undefined) {
      implied.push({ type, entry: child.name });
    }
  }
  return implied;
}

/**
 * The type a schema block gives, or implies through its keywords. Undefined
 * when it gives none, or the types conflict, which validation reports.
 */
export function typeOf(node: Node, formats: SchemaFormats): SchemaType | IdReference | undefined {
  const given = attributeOf(node, 'type')?.value;
  if (given instanceof IdReference) {
    return given;
  }
  let type = typeof given === 'string' ? (literalValue(given) as SchemaType) : undefined;
  for (const implied of impliedTypes(node, formats)) {
    if (type === undefined) {
      type = implied.type;
    } else if (compatible(type, implied.type)) {
      type = narrower(type, implied.type);
    } else {
      return undefined;
    }
  }
  return type;
}

/** Whether a block gives any entry of the schema language, rather than only the manifest's own entries. */
export function hasSchemaEntries(node: Node): boolean {
  return (
    node.attributes.some(({ name }) => Object.hasOwn(KEYWORDS, name)) ||
    node.children.some(({ name }) => Object.hasOwn(SCHEMA_CHILDREN, name))
  );
}

function literal(node: Node, name: string): unknown {
  const value = attributeOf(node, name)?.value;
  return value === undefined ? undefined : plainValue(value);
}

const NUMERIC = [
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minItems',
  'maxItems',
] as const;

function propertyOf(
  member: Node,
  named: NamedSchemas,
  formats: SchemaFormats,
  seen: ReadonlySet<Node>,
): SchemaProperty {
  const name = literal(member, 'name');
  const required = literal(member, 'required');
  const fallback = attributeOf(member, 'default');
  return {
    name: typeof name === 'string' ? name : (member.id ?? ''),
    schema: readSchema(member, named, formats, seen) ?? { type: 'any' },
    ...(required === true ? { required: true } : {}),
    ...(fallback === undefined ? {} : { default: plainValue(fallback.value) ?? null }),
  };
}

/**
 * The schema a schema block describes (DSL-115), with its type written out
 * and each named schema it refers to written out in place. Undefined for a
 * block that gives no schema, such as a workflow's `Result` that only
 * resolves. Entries that are not valid, which validation reports, are left
 * out.
 */
export function readSchema(
  node: Node,
  named: NamedSchemas,
  formats: SchemaFormats,
  seen: ReadonlySet<Node> = new Set(),
): Schema | undefined {
  if (!hasSchemaEntries(node)) {
    return undefined;
  }
  const inner = new Set(seen).add(node);
  const type = typeOf(node, formats);
  const documentation: Record<string, unknown> = {};
  for (const keyword of ['title', 'description', 'examples', 'nullable', 'sensitive'] as const) {
    const value = literal(node, keyword);
    if (value !== undefined && value !== null) {
      documentation[keyword] = value;
    }
  }

  if (type instanceof IdReference) {
    const target = named(type.id);
    const base = target === undefined || seen.has(target) ? undefined : readSchema(target, named, formats, inner);
    return { ...(base ?? { type: 'any' }), ...documentation };
  }

  const schema: Record<string, unknown> = { type: type ?? 'any', ...documentation };
  for (const keyword of NUMERIC) {
    const value = literal(node, keyword);
    if (typeof value === 'number') {
      schema[keyword] = value;
    }
  }
  for (const keyword of ['pattern', 'format'] as const) {
    const value = literal(node, keyword);
    if (typeof value === 'string') {
      schema[keyword] = value;
    }
  }
  for (const keyword of ['uniqueItems', 'additionalProperties'] as const) {
    if (literal(node, keyword) === true) {
      schema[keyword] = true;
    }
  }
  const values = literal(node, 'enum');
  if (Array.isArray(values)) {
    schema.enum = values;
  }

  const properties = childOf(node, 'Properties', NodeKind.Collection);
  if (properties !== undefined) {
    schema.properties = properties.children
      .filter((member) => member.kind === NodeKind.Instance)
      .map((member) => propertyOf(member, named, formats, inner));
  }
  const items = childOf(node, 'Items');
  if (items !== undefined) {
    schema.items = readSchema(items, named, formats, inner) ?? { type: 'any' };
  }
  const mapValues = childOf(node, 'Values');
  if (mapValues !== undefined) {
    schema.values = readSchema(mapValues, named, formats, inner) ?? { type: 'any' };
  }
  return schema as Schema;
}
