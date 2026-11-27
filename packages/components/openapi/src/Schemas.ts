import type { OpenApiDocument } from './Document';
import { isRecord, valueAt } from './Pointer';

/** Which way a value goes: in a request, or in a response. */
export type Direction = 'request' | 'response';

/**
 * The id each direction's copy of the document has in Ajv, which every
 * `$ref` of its schemas starts with, so that a schema of it can be compiled
 * on its own.
 */
export const DOCUMENT_IDS: Readonly<Record<Direction, string>> = {
  request: 'openapi-request.json',
  response: 'openapi-response.json',
};

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

// The keywords whose values are schemas: one, a list of them, or a map of
// them by name.
const SINGLE = [
  'additionalProperties',
  'items',
  'contains',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
  'unevaluatedProperties',
  'unevaluatedItems',
];
const LISTS = ['allOf', 'anyOf', 'oneOf', 'prefixItems'];
const MAPS = ['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'];

// Calls `visit` on a schema and on every schema inside it, once each, even
// where the document's YAML shares one between places. `visit` may change a
// schema before what is inside it is visited.
function walkSchema(schema: unknown, visit: (schema: Record<string, unknown>) => void, seen: WeakSet<object>): void {
  if (!isRecord(schema) || seen.has(schema)) {
    return;
  }
  seen.add(schema);
  visit(schema);
  for (const key of SINGLE) {
    const value = schema[key];
    if (Array.isArray(value)) {
      value.forEach((item) => {
        walkSchema(item, visit, seen);
      });
    } else {
      walkSchema(value, visit, seen);
    }
  }
  for (const key of LISTS) {
    const value = schema[key];
    if (Array.isArray(value)) {
      value.forEach((item) => {
        walkSchema(item, visit, seen);
      });
    }
  }
  for (const key of MAPS) {
    const value = schema[key];
    if (isRecord(value)) {
      Object.values(value).forEach((item) => {
        walkSchema(item, visit, seen);
      });
    }
  }
}

// Calls `visit` on every schema of the document: those of its components,
// and of its paths' parameters, bodies, responses and headers.
function eachSchema(data: Record<string, unknown>, visit: (schema: Record<string, unknown>) => void): void {
  const seen = new WeakSet<object>();
  const values = (value: unknown): unknown[] => (isRecord(value) ? Object.values(value) : []);
  const media = (value: unknown) => {
    values(isRecord(value) ? value.content : undefined).forEach((entry) => {
      walkSchema(isRecord(entry) ? entry.schema : undefined, visit, seen);
    });
  };
  const parameter = (value: unknown) => {
    walkSchema(isRecord(value) ? value.schema : undefined, visit, seen);
    media(value);
  };
  const response = (value: unknown) => {
    values(isRecord(value) ? value.headers : undefined).forEach(parameter);
    media(value);
  };
  const components = isRecord(data.components) ? data.components : {};
  values(components.schemas).forEach((schema) => {
    walkSchema(schema, visit, seen);
  });
  values(components.parameters).forEach(parameter);
  values(components.headers).forEach(parameter);
  values(components.requestBodies).forEach(media);
  values(components.responses).forEach(response);
  for (const item of values(data.paths)) {
    if (!isRecord(item)) {
      continue;
    }
    (Array.isArray(item.parameters) ? item.parameters : []).forEach(parameter);
    for (const method of METHODS) {
      const operation = item[method];
      if (!isRecord(operation)) {
        continue;
      }
      (Array.isArray(operation.parameters) ? operation.parameters : []).forEach(parameter);
      media(operation.requestBody);
      values(operation.responses).forEach(response);
    }
  }
}

// OpenAPI 3.0's schemas as JSON Schema 2020-12, which 3.1's are: `nullable`
// as a type that allows null, and `exclusiveMinimum` and `exclusiveMaximum`
// as the numbers they are in 2020-12, rather than flags of `minimum` and
// `maximum`.
function from30(schema: Record<string, unknown>): void {
  if (schema.nullable === true) {
    delete schema.nullable;
    if (Array.isArray(schema.enum) && !schema.enum.includes(null)) {
      schema.enum = [...(schema.enum as unknown[]), null];
    }
    if (typeof schema.type === 'string') {
      schema.type = [schema.type, 'null'];
    } else if (schema.type === undefined) {
      const rest = { ...schema };
      for (const key of Object.keys(schema)) {
        Reflect.deleteProperty(schema, key);
      }
      schema.anyOf = [rest, { type: 'null' }];
    }
  } else if (schema.nullable === false) {
    delete schema.nullable;
  }
  for (const [flag, limit] of [
    ['exclusiveMinimum', 'minimum'],
    ['exclusiveMaximum', 'maximum'],
  ] as const) {
    if (schema[flag] === true && typeof schema[limit] === 'number') {
      schema[flag] = schema[limit];
      Reflect.deleteProperty(schema, limit);
    } else if (typeof schema[flag] === 'boolean') {
      Reflect.deleteProperty(schema, flag);
    }
  }
}

// Whether a property's schema marks it as one that doesn't go this way: a
// `readOnly` property in a request, or a `writeOnly` one in a response,
// written on the property or on the schema its `$ref` names.
function goesOtherWay(data: Record<string, unknown>, schema: unknown, direction: Direction): boolean {
  const flag = direction === 'request' ? 'readOnly' : 'writeOnly';
  if (!isRecord(schema)) {
    return false;
  }
  if (schema[flag] === true) {
    return true;
  }
  // The `$ref` may already be absolute, where the document shares a schema
  // between places.
  const ref = typeof schema.$ref === 'string' ? schema.$ref.replace(DOCUMENT_IDS[direction], '') : undefined;
  const target = ref?.startsWith('#') === true ? valueAt(data, ref.slice(1)) : undefined;
  return isRecord(target) && target[flag] === true;
}

/**
 * A copy of the document's data for one direction, which Ajv reads under
 * `DOCUMENT_IDS[direction]`: with OpenAPI 3.0's schemas turned into JSON
 * Schema 2020-12, every `$ref` of a schema made absolute, and the properties
 * that don't go this way, `readOnly` ones in a request and `writeOnly` ones
 * in a response, no longer `required`.
 */
export function documentFor(document: OpenApiDocument, direction: Direction): Record<string, unknown> {
  const data = structuredClone(document.data) as Record<string, unknown>;
  const original = document.data as Record<string, unknown>;
  const id = DOCUMENT_IDS[direction];
  eachSchema(data, (schema) => {
    if (document.version === '3.0') {
      from30(schema);
    }
    const { properties, required } = schema;
    if (isRecord(properties) && Array.isArray(required)) {
      schema.required = required.filter(
        (name) => typeof name !== 'string' || !goesOtherWay(original, properties[name], direction),
      );
    }
    if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#')) {
      schema.$ref = `${id}${schema.$ref}`;
    }
  });
  return data;
}
