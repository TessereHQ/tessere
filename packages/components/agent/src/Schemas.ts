import type { JsonSchema } from '@tessere/core';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A schema of an object without some of its properties, such as a tool's
 * parameters without those a script binds, which the model neither chooses
 * nor sees. A schema that is not of an object is given as it is.
 */
export function withoutKeys(schema: JsonSchema, keys: readonly string[]): JsonSchema {
  if (keys.length === 0 || !isRecord(schema.properties)) {
    return schema;
  }
  const properties = Object.fromEntries(Object.entries(schema.properties).filter(([key]) => !keys.includes(key)));
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key) => typeof key === 'string' && !keys.includes(key))
    : undefined;
  return { ...schema, properties, ...(required === undefined ? {} : { required }) };
}

// The keywords a provider's structured output and strict mode leave out:
// constraints on numbers, strings and lists, which Tessere checks itself.
const UNSUPPORTED = new Set([
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'default',
  '$schema',
  '$id',
]);

// A copy of a schema, at every depth, without the unsupported keywords, and
// with every object closed to properties it does not declare. `required`
// gives each object's required properties, or all of them for strict mode.
function convert(schema: unknown, allRequired: boolean): unknown {
  if (Array.isArray(schema)) {
    return schema.map((item) => convert(item, allRequired));
  }
  if (!isRecord(schema)) {
    return schema;
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED.has(key)) {
      continue;
    }
    if (key === 'properties' && isRecord(value)) {
      copy[key] = Object.fromEntries(Object.entries(value).map(([name, each]) => [name, convert(each, allRequired)]));
    } else if (key === 'enum' || key === 'const' || key === 'required') {
      copy[key] = value;
    } else {
      copy[key] = convert(value, allRequired);
    }
  }
  if (copy.type === 'object' || isRecord(copy.properties)) {
    copy.additionalProperties = false;
    if (allRequired) {
      copy.required = Object.keys(isRecord(copy.properties) ? copy.properties : {});
    }
  }
  return copy;
}

/**
 * A schema as providers' structured output accepts it: without the
 * constraints they leave out, which Tessere still checks against the
 * original, and with every object closed.
 */
export function toStructuredOutput(schema: JsonSchema): JsonSchema {
  return convert(schema, false) as JsonSchema;
}

// Whether every object in a schema, at any depth, requires all the
// properties it declares, and allows no others, or can be made to.
function isClosedAndComplete(schema: unknown): boolean {
  if (Array.isArray(schema)) {
    return schema.every(isClosedAndComplete);
  }
  if (!isRecord(schema)) {
    return true;
  }
  if (isRecord(schema.properties)) {
    const declared = Object.keys(schema.properties);
    const required = Array.isArray(schema.required) ? schema.required : [];
    if (declared.some((name) => !required.includes(name))) {
      return false;
    }
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
      return false;
    }
  } else if (schema.type === 'object' && schema.additionalProperties !== false) {
    // An open object, such as one whose keys are data, cannot be strict.
    return false;
  }
  return Object.entries(schema).every(
    ([key, value]) => key === 'enum' || key === 'const' || isClosedAndComplete(value),
  );
}

/**
 * A schema for a provider's strict mode, which requires every property and
 * allows no others, or undefined when that would change what the schema
 * accepts, such as for an optional property. A tool whose schema is not
 * strict runs without strict mode, and Tessere checks its arguments.
 */
export function toStrict(schema: JsonSchema): JsonSchema | undefined {
  return isClosedAndComplete(schema) ? (convert(schema, true) as JsonSchema) : undefined;
}

/**
 * The value a model's text holds as JSON, or undefined if it holds none. Text
 * around a JSON object, such as a code fence, is ignored.
 */
export function parseJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed)?.[1];
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    const candidate = fenced ?? (start !== -1 && end > start ? trimmed.slice(start, end + 1) : undefined);
    if (candidate === undefined) {
      return undefined;
    }
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  }
}

/**
 * What a model that cannot give structured output is told instead, after its
 * instructions: to answer with JSON that has the shape of the schema.
 */
export function outputInstruction(schema: JsonSchema): string {
  return `Give your final answer as JSON only, with no other text, matching this JSON Schema: ${JSON.stringify(schema)}`;
}
