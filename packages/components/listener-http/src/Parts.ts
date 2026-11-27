import type { Problem, Schema, SchemaFormats } from '@tessere/core';
import { checkValue, hasDefault, isObject } from '@tessere/schema';
import type { CheckError } from './Http';

/** Where a part of a request is, as an error names it. */
export type Place = 'body' | 'query' | 'header' | 'path';

/** A part of a request checked against its schema: what the handlers read of it, or what is wrong. */
export type PartCheck =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly errors: readonly CheckError[] };

// A number as JSON writes it, so that a text converts only if it is written
// exactly so (FW-003).
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

// One key of a path, as an expression reads it: a name, a key in brackets as
// a JSON string, or the index of an item.
const KEY = /\.?([A-Za-z_$][A-Za-z0-9_$]*)|\["((?:[^"\\]|\\.)*)"\]|\[(\d+)\]/g;

// What a problem with a whole part calls it.
const WHAT: Readonly<Record<Place, string>> = {
  body: 'The body',
  query: 'The query',
  header: 'The headers',
  path: 'The path parameters',
};

/**
 * A value that arrived as text, such as a query parameter, as the type its
 * schema gives. A text becomes a number, an integer or a boolean only if it is
 * written exactly as JSON writes that value, as `"2"` and `"true"` are:
 * `" 2"`, `"0x1F"` and `"yes"` stay text, which the check then refuses. A list
 * takes one value as a list of one, and a map converts its values. Nothing
 * else changes.
 */
export function fromText(schema: Schema, value: unknown): unknown {
  if (typeof value === 'string') {
    const { type } = schema;
    if (type === 'number' || type === 'integer') {
      return NUMBER.test(value) ? Number(value) : value;
    }
    if (type === 'boolean') {
      return value === 'true' || value === 'false' ? value === 'true' : value;
    }
    return type === 'array' ? fromText(schema, [value]) : value;
  }
  if (Array.isArray(value)) {
    const items = schema.type === 'array' ? schema.items : undefined;
    return items === undefined ? value : value.map((item) => fromText(items, item));
  }
  if (isObject(value) && schema.type === 'map' && schema.values !== undefined) {
    const values = schema.values;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fromText(values, entry)]));
  }
  return value;
}

/**
 * A path as a JSON Pointer (RFC 6901), with the parameter's name first:
 * `/items/0/quantity` for `items[0].quantity`. Empty for a whole body.
 */
export function pointerOf(name: string | undefined, path: string): string {
  const keys = name === undefined ? [] : [name];
  for (const [, word, quoted, index] of path.matchAll(KEY)) {
    keys.push(word ?? (quoted === undefined ? (index ?? '') : (JSON.parse(`"${quoted}"`) as string)));
  }
  return keys.map((key) => `/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
}

// One value that is wrong, as a responder reads it. The engine names a value
// inside a parameter, an item of a list, by its path alone, such as `[1]`,
// so the parameter's name goes before it.
function errorOf(place: Place, name: string | undefined, problem: Problem): CheckError {
  const inside = name !== undefined && problem.path.startsWith('[') && problem.message.startsWith(problem.path);
  return {
    in: place,
    ...(name === undefined ? {} : { name }),
    path: problem.path,
    pointer: pointerOf(name, problem.path),
    problems: [{ code: problem.code, message: inside ? `${name}${problem.message}` : problem.message }],
  };
}

// Parameters that an object schema declares, each checked as a value of its
// own, so that a problem names the parameter as the client wrote it:
// `x-request-id must be a UUID`. One that is left out gets its default, or is
// a problem if it is required. One the schema doesn't declare is a problem
// too, unless the schema is open, or these are headers, of which every client
// sends some that a script doesn't know.
function checkParameters(
  place: Exclude<Place, 'body'>,
  schema: Schema,
  given: Readonly<Record<string, unknown>>,
  formats: SchemaFormats | undefined,
): PartCheck {
  const errors: CheckError[] = [];
  const value: Record<string, unknown> = { ...given };
  const properties = schema.properties ?? [];
  for (const property of properties) {
    const { name } = property;
    if (given[name] === undefined) {
      if (hasDefault(property)) {
        value[name] = structuredClone(property.default);
      } else if (property.required === true) {
        errors.push(errorOf(place, name, { path: '', code: 'required', message: `${name} is required` }));
      }
      continue;
    }
    const check = checkValue(property.schema, fromText(property.schema, given[name]), { formats, what: name });
    if (check.ok) {
      value[name] = check.value;
    } else {
      errors.push(...check.problems.map((problem) => errorOf(place, name, problem)));
    }
  }
  if (place !== 'header' && schema.additionalProperties !== true) {
    const names = properties.map(({ name }) => name);
    const available = names.length === 0 ? 'none' : names.join(', ');
    for (const key of Object.keys(given)) {
      if (given[key] !== undefined && !names.includes(key)) {
        const message = `${key} is not a parameter. Available: ${available}`;
        errors.push(errorOf(place, key, { path: '', code: 'unknown', message }));
      }
    }
  }
  return errors.length === 0 ? { ok: true, value } : { ok: false, errors };
}

/**
 * Checks one part of a request against its schema, with the engine of the
 * schema language (SCH-032), and reports every problem, one entry for each
 * value that is wrong.
 *
 * A body is checked as it is, since JSON has types of its own. Query
 * parameters, path parameters and headers arrive as text, so each is first
 * converted to the type its schema gives (`fromText`). What comes back for a
 * part that passes is what the handlers read of it: the converted values,
 * with the schema's defaults.
 *
 * @param value The part as the request has it, such as `request.query`.
 * @param formats The formats of the distribution, besides the built-in ones.
 */
export function checkPart(place: Place, schema: Schema, value: unknown, formats?: SchemaFormats): PartCheck {
  if (place !== 'body' && schema.type === 'object' && isObject(value)) {
    return checkParameters(place, schema, value, formats);
  }
  const check = checkValue(schema, place === 'body' ? value : fromText(schema, value), {
    formats,
    what: WHAT[place],
  });
  return check.ok ? check : { ok: false, errors: check.problems.map((problem) => errorOf(place, undefined, problem)) };
}
