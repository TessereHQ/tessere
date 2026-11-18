import type { JsonSchema } from '@tessere/core';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import formats from 'ajv-formats';

// ajv-formats is a CommonJS module whose function is its default export.
const addFormats = (formats as unknown as { default?: typeof formats }).default ?? formats;

/** A value checked against a schema: the value, with its defaults applied, or every problem found. */
export type SchemaCheck = { ok: true; value: unknown } | { ok: false; problems: string[] };

// A problem Ajv found, for people: the path of the value as an expression
// reads it, such as 'address.city', and what is wrong with it.
function problemOf(error: ErrorObject, what: string): string {
  const path = error.instancePath
    .split('/')
    .slice(1)
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'))
    .join('.');
  const inside = (name: unknown): string => `'${path === '' ? '' : `${path}.`}${String(name)}'`;
  if (error.keyword === 'required') {
    return `${inside(error.params.missingProperty)} is required`;
  }
  if (error.keyword === 'additionalProperties') {
    return `${inside(error.params.additionalProperty)} is not declared`;
  }
  return `${path === '' ? what : `'${path}'`} ${error.message ?? 'is not valid'}`;
}

/**
 * Compiles a JSON Schema, draft 2020-12, as a script writes it, into a check
 * that applies the schema's defaults. Each schema gets a validator of its
 * own, so that a schema's `$id` cannot clash with another's.
 *
 * @param what What the schema describes, for the error, such as
 *   `the Params schema of workflow 'greet'`.
 * @throws Error if the schema is not valid.
 */
export function compileSchema(schema: JsonSchema, what: string): ValidateFunction {
  const ajv = addFormats(new Ajv2020({ allErrors: true, strict: false, useDefaults: true, logger: false }));
  try {
    return ajv.compile(schema);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${what} is not valid: ${message}`, { cause: error });
  }
}

/**
 * Checks a value against a compiled schema, on a copy to which the schema's
 * defaults are applied.
 *
 * @param what What the value is, for a problem with the whole value, such as
 *   `The parameters`.
 */
export function checkValue(validate: ValidateFunction, value: unknown, what: string): SchemaCheck {
  const copy = value === undefined ? undefined : structuredClone(value);
  if (validate(copy)) {
    return { ok: true, value: copy };
  }
  return { ok: false, problems: [...new Set((validate.errors ?? []).map((error) => problemOf(error, what)))] };
}
