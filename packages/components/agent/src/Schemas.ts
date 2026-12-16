import type { JsonSchema } from '@tessere/schema';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
// with every object that doesn't say otherwise closed to properties it does
// not declare. An open object, such as a map, keeps its `additionalProperties`.
// `allRequired` makes each object require all its properties, for strict mode.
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
    copy.additionalProperties ??= false;
    if (allRequired) {
      copy.required = Object.keys(isRecord(copy.properties) ? copy.properties : {});
    }
  }
  return copy;
}

/**
 * A schema as providers' structured output accepts it: without the
 * constraints they leave out, which Tessere still checks against the
 * original, and with every object closed that the schema doesn't leave open.
 * Where a provider takes only closed objects, see `isOpen`.
 */
export function toStructuredOutput(schema: JsonSchema): JsonSchema {
  return convert(schema, false) as JsonSchema;
}

// Keywords whose values are data rather than schemas.
const DATA = new Set(['enum', 'const', 'default', 'examples']);

function hasOpenObject(schema: unknown): boolean {
  if (Array.isArray(schema)) {
    return schema.some(hasOpenObject);
  }
  if (!isRecord(schema)) {
    return false;
  }
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
    return true;
  }
  return Object.entries(schema).some(([key, value]) => {
    if (DATA.has(key)) {
      return false;
    }
    // The keys of `properties` are names, so only its values are schemas.
    return key === 'properties' && isRecord(value) ? Object.values(value).some(hasOpenObject) : hasOpenObject(value);
  });
}

/**
 * Whether a schema has an object, at any depth, that allows properties it
 * doesn't declare, such as a map, which `toStructuredOutput` leaves open. A
 * provider whose structured output takes only closed objects asks for such a
 * schema in its instructions instead (`outputInstruction`).
 */
export function isOpen(schema: JsonSchema): boolean {
  return hasOpenObject(schema);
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

// The text of the first code fence in a text, without its `json` tag, or
// undefined if it has none. Found with indexOf, since a regular expression
// for it takes time quadratic in the text after an opening fence that isn't
// closed, which a model's reply can hold.
function fencedText(text: string): string | undefined {
  const open = text.indexOf('```');
  const close = open === -1 ? -1 : text.indexOf('```', open + 3);
  if (close === -1) {
    return undefined;
  }
  const inside = text.slice(open + 3, close);
  return (inside.startsWith('json') ? inside.slice(4) : inside).trimStart();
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
    const fenced = fencedText(trimmed);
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
