import type { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import { formatNoun, itemPath, keyPath, typeNoun } from '@tessere/schema';
import type { SchemaType } from '@tessere/schema';
import type { CheckError, CheckProblem } from './Errors';
import { isRecord, toPointer } from './Pointer';

/**
 * A problem found inside a value: where, as the keys that lead to it; its
 * code; what is wrong, as the end of a sentence that the place begins; and
 * its details.
 */
export type Found = {
  readonly keys: readonly (string | number)[];
  readonly code: string;
  readonly text: string;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
};

/** Where a value is: its place in the request or the response, its parameter or header, and how its whole is named. */
export type Place = {
  readonly in: CheckError['in'];
  readonly name?: string | undefined;
  /** How a problem of the whole value names it, such as `The body`. */
  readonly what: string;
};

// The keywords that are about the value itself, rather than what is inside
// it, which Ajv checks for the explanation. `required` is not among them,
// since a missing property is a problem of its own place (section 6 of the OpenAPI listener's proposal).
const LOCAL = [
  'type',
  'enum',
  'const',
  'multipleOf',
  'maximum',
  'exclusiveMaximum',
  'minimum',
  'exclusiveMinimum',
  'maxLength',
  'minLength',
  'pattern',
  'format',
  'maxItems',
  'minItems',
  'uniqueItems',
  'maxProperties',
  'minProperties',
  'dependentRequired',
  'contains',
  'minContains',
  'maxContains',
  'propertyNames',
];

// How many `$ref`s, one after another without going into the value, an
// explanation follows, so that a document whose schemas refer to each other
// in a circle can't make it run forever.
const MAX_DEPTH = 64;

function listOf(values: readonly unknown[]): string {
  return values.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join(', ');
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

// How a problem names a JSON Schema type, as the schema language names its own.
function nounOf(type: string): string {
  return type === 'null' ? 'null' : typeNoun(type as SchemaType);
}

function fitsType(type: unknown, value: unknown): boolean {
  switch (type) {
    case 'integer':
      return Number.isInteger(value);
    case 'number':
      return typeof value === 'number';
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isRecord(value);
    default:
      return true;
  }
}

// The problem that one of Ajv's errors of a value's own keywords is, at the
// value's place.
function localProblem(error: ErrorObject, keys: readonly (string | number)[]): Found {
  const params = error.params as Record<string, unknown>;
  const limit = params.limit as number;
  const at = (code: string, text: string, details?: Record<string, unknown>): Found => ({ keys, code, text, details });
  switch (error.keyword) {
    case 'type': {
      const types = [params.type as string | string[]].flat();
      return at('type', `must be ${types.map(nounOf).join(' or ')}`, { expected: params.type });
    }
    case 'enum':
      return at('enum', `must be one of ${listOf(params.allowedValues as unknown[])}`, {
        allowed: params.allowedValues,
      });
    case 'const':
      return at('const', `must be ${listOf([params.allowedValue])}`, { allowed: [params.allowedValue] });
    case 'format':
      return at('format', `must be ${formatNoun(params.format as string)}`, { format: params.format });
    case 'pattern':
      return at('pattern', `must match the pattern ${params.pattern as string}`, { pattern: params.pattern });
    case 'minLength':
      return at('minLength', `must be at least ${plural(limit, 'character', 'characters')} long`, { limit });
    case 'maxLength':
      return at('maxLength', `must be at most ${plural(limit, 'character', 'characters')} long`, { limit });
    case 'minimum':
    case 'maximum':
    case 'exclusiveMinimum':
    case 'exclusiveMaximum': {
      const words = {
        minimum: 'at least',
        maximum: 'at most',
        exclusiveMinimum: 'greater than',
        exclusiveMaximum: 'less than',
      };
      return at(error.keyword, `must be ${words[error.keyword]} ${limit}`, { limit });
    }
    case 'multipleOf':
      return at('multipleOf', `must be a multiple of ${params.multipleOf as number}`, { limit: params.multipleOf });
    case 'minItems':
      return at('minItems', `must have at least ${plural(limit, 'item', 'items')}`, { limit });
    case 'maxItems':
      return at('maxItems', `must have at most ${plural(limit, 'item', 'items')}`, { limit });
    case 'uniqueItems':
      return at('uniqueItems', 'must not have two equal items');
    case 'minProperties':
      return at('minProperties', `must have at least ${plural(limit, 'property', 'properties')}`, { limit });
    case 'maxProperties':
      return at('maxProperties', `must have at most ${plural(limit, 'property', 'properties')}`, { limit });
    case 'dependentRequired':
      return {
        keys: [...keys, params.missingProperty as string],
        code: 'dependentRequired',
        text: `is required when ${params.property as string} is given`,
        details: { property: params.property },
      };
    case 'contains': {
      const max = params.maxContains as number | undefined;
      const min = (params.minContains as number | undefined) ?? 1;
      return max === undefined
        ? at('contains', `must have at least ${plural(min, 'item', 'items')} of the form the document asks for`, {
            limit: min,
          })
        : at('contains', `must have at most ${plural(max, 'item', 'items')} of the form the document asks for`, {
            limit: max,
          });
    }
    case 'propertyNames':
      return {
        keys: [...keys, params.propertyName as string],
        code: 'propertyNames',
        text: 'is not a name the document allows',
      };
    default:
      return at(error.keyword, "doesn't match the document");
  }
}

/** The errors of what was found, one for each place, with all of its problems, in the order they were found. */
export function errorsOf(found: readonly Found[], place: Place): CheckError[] {
  const byPlace = new Map<string, { keys: readonly (string | number)[]; problems: CheckProblem[] }>();
  for (const { keys, code, text, details } of found) {
    const id = JSON.stringify(keys);
    const entry = byPlace.get(id) ?? { keys, problems: [] };
    byPlace.set(id, entry);
    const path = keys.reduce<string>((at, key) => (typeof key === 'number' ? itemPath(at, key) : keyPath(at, key)), '');
    const subject =
      path === ''
        ? place.what
        : place.name === undefined
          ? path
          : `${place.name}${path.startsWith('[') ? '' : '.'}${path}`;
    const message = `${subject} ${text}`;
    if (!entry.problems.some((problem) => problem.code === code && problem.message === message)) {
      entry.problems.push({ code, message, ...details });
    }
  }
  return [...byPlace.values()].map(({ keys, problems }) => {
    const path = keys.reduce<string>((at, key) => (typeof key === 'number' ? itemPath(at, key) : keyPath(at, key)), '');
    return {
      in: place.in,
      ...(place.name === undefined ? {} : { name: place.name }),
      path,
      pointer: toPointer(place.name === undefined ? keys : [place.name, ...keys]),
      problems,
    };
  });
}

/**
 * Says what is wrong with a value that doesn't match a schema of the
 * document, as the problems of each value inside it (section 6 of the
 * OpenAPI listener's proposal). Ajv decides what is valid; the explanation walks the schema
 * alongside the value, into the parts that aren't, and asks Ajv about each
 * part, so that every problem is found at its own place, and a `oneOf` or an
 * `anyOf` is explained by the alternative the client meant.
 */
export class Explainer {
  private readonly validators = new WeakMap<object, ValidateFunction | null>();
  private readonly locals = new WeakMap<object, ValidateFunction | null>();

  /**
   * @param ajv An Ajv that reads the document's copies, and doesn't apply
   *   defaults, since checking changes nothing.
   * @param resolve The schema an absolute `$ref` names.
   */
  constructor(
    private readonly ajv: Ajv2020,
    private readonly resolve: (ref: string) => unknown,
  ) {}

  /** The problems of a value that doesn't match a schema, by the keys of where each is in it. */
  explain(schema: unknown, value: unknown): Found[] {
    return this.visit(schema, value, [], 0);
  }

  /** Whether a value matches a schema. */
  valid(schema: unknown, value: unknown): boolean {
    if (schema === undefined || schema === true) {
      return true;
    }
    if (schema === false) {
      return false;
    }
    const validate = this.compiled(this.validators, schema as object, () => schema);
    return validate === null || validate(value);
  }

  // A compiled validator for a schema, kept for the next time, or null for a
  // schema that can't be compiled, which the explanation leaves out.
  private compiled(
    cache: WeakMap<object, ValidateFunction | null>,
    key: object,
    schema: () => unknown,
  ): ValidateFunction | null {
    if (!cache.has(key)) {
      try {
        cache.set(key, this.ajv.compile(schema() as object));
      } catch {
        cache.set(key, null);
      }
    }
    return cache.get(key) ?? null;
  }

  private visit(schema: unknown, value: unknown, keys: readonly (string | number)[], depth: number): Found[] {
    if (schema === false) {
      return [{ keys, code: 'not', text: 'is not allowed' }];
    }
    if (!isRecord(schema) || depth > MAX_DEPTH || this.valid(schema, value)) {
      return [];
    }
    const found: Found[] = [];
    if (typeof schema.$ref === 'string') {
      found.push(...this.visit(this.resolve(schema.$ref), value, keys, depth + 1));
    }
    const local = this.local(schema, value, keys);
    if (local.some(({ code, keys: at }) => code === 'type' && at === keys)) {
      // A value of the wrong type has no other problem worth telling.
      return [...found, ...local.filter(({ code }) => code === 'type')];
    }
    found.push(...local);
    if (isRecord(value)) {
      found.push(...this.object(schema, value, keys, depth));
    }
    if (Array.isArray(value)) {
      found.push(...this.array(schema, value, keys, depth));
    }
    found.push(...this.combined(schema, value, keys, depth));
    if (found.length === 0) {
      // A keyword the explanation doesn't know, such as
      // unevaluatedProperties: Ajv's own errors say what it can.
      const validate = this.compiled(this.validators, schema, () => schema);
      validate?.(value);
      for (const error of validate?.errors ?? []) {
        const at = error.instancePath === '' ? [] : error.instancePath.slice(1).split('/');
        const { unevaluatedProperty } = error.params as { unevaluatedProperty?: string };
        found.push(
          unevaluatedProperty === undefined
            ? { keys: [...keys, ...at], code: error.keyword, text: "doesn't match the document" }
            : {
                keys: [...keys, ...at, unevaluatedProperty],
                code: 'unknown',
                text: 'is not a property the document allows',
              },
        );
      }
    }
    return found;
  }

  // The problems of a value's own keywords, through a schema of only those.
  private local(schema: Record<string, unknown>, value: unknown, keys: readonly (string | number)[]): Found[] {
    const validate = this.compiled(this.locals, schema, () =>
      Object.fromEntries(Object.entries(schema).filter(([key]) => LOCAL.includes(key))),
    );
    if (validate === null || validate(value)) {
      return [];
    }
    // The errors of a property's name that propertyNames finds are told as
    // one problem, by propertyNames' own error.
    return (validate.errors ?? [])
      .filter((error) => error.instancePath === '' && (error as { propertyName?: unknown }).propertyName === undefined)
      .map((error) => localProblem(error, keys));
  }

  private object(
    schema: Record<string, unknown>,
    value: Record<string, unknown>,
    keys: readonly (string | number)[],
    depth: number,
  ): Found[] {
    const found: Found[] = [];
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = (Array.isArray(schema.required) ? schema.required : []).filter(
      (name): name is string => typeof name === 'string',
    );
    const given = (name: string) => Object.hasOwn(value, name) && value[name] !== undefined;
    for (const [name, property] of Object.entries(properties)) {
      if (given(name)) {
        found.push(...this.visit(property, value[name], [...keys, name], depth));
      } else if (required.includes(name)) {
        found.push({ keys: [...keys, name], code: 'required', text: 'is required' });
      }
    }
    for (const name of required) {
      if (!Object.hasOwn(properties, name) && !given(name)) {
        found.push({ keys: [...keys, name], code: 'required', text: 'is required' });
      }
    }
    const patterns = isRecord(schema.patternProperties)
      ? Object.entries(schema.patternProperties).flatMap(([pattern, property]) => {
          try {
            return [{ pattern: new RegExp(pattern, 'u'), property }];
          } catch {
            return [];
          }
        })
      : [];
    for (const [name, entry] of Object.entries(value)) {
      if (Object.hasOwn(properties, name) || entry === undefined) {
        continue;
      }
      const matched = patterns.filter(({ pattern }) => pattern.test(name));
      matched.forEach(({ property }) => found.push(...this.visit(property, entry, [...keys, name], depth)));
      const additional = schema.additionalProperties;
      if (matched.length > 0 || additional === undefined || additional === true) {
        continue;
      }
      if (additional === false) {
        const available = Object.keys(properties);
        found.push({
          keys: [...keys, name],
          code: 'unknown',
          text: `is not a property. Available: ${available.length === 0 ? 'none' : available.join(', ')}`,
        });
      } else {
        found.push(...this.visit(additional, entry, [...keys, name], depth));
      }
    }
    if (isRecord(schema.dependentSchemas)) {
      for (const [name, dependent] of Object.entries(schema.dependentSchemas)) {
        if (given(name)) {
          found.push(...this.visit(dependent, value, keys, depth + 1));
        }
      }
    }
    return found;
  }

  private array(
    schema: Record<string, unknown>,
    value: unknown[],
    keys: readonly (string | number)[],
    depth: number,
  ): Found[] {
    const found: Found[] = [];
    const prefix = Array.isArray(schema.prefixItems)
      ? schema.prefixItems
      : Array.isArray(schema.items)
        ? (schema.items as unknown[])
        : [];
    prefix.forEach((item, index) => {
      if (index < value.length) {
        found.push(...this.visit(item, value[index], [...keys, index], depth));
      }
    });
    const items = Array.isArray(schema.items) ? schema.additionalItems : schema.items;
    if (items !== undefined) {
      for (let index = prefix.length; index < value.length; index += 1) {
        found.push(...this.visit(items, value[index], [...keys, index], depth));
      }
    }
    return found;
  }

  // The problems that the schemas a schema combines find.
  private combined(
    schema: Record<string, unknown>,
    value: unknown,
    keys: readonly (string | number)[],
    depth: number,
  ): Found[] {
    const found: Found[] = [];
    if (Array.isArray(schema.allOf)) {
      schema.allOf.forEach((part) => found.push(...this.visit(part, value, keys, depth + 1)));
    }
    if (Array.isArray(schema.anyOf) && !schema.anyOf.some((alternative) => this.valid(alternative, value))) {
      found.push(...this.alternative('anyOf', schema.anyOf, schema, value, keys, depth));
    }
    if (Array.isArray(schema.oneOf)) {
      const matches = schema.oneOf.flatMap((alternative, index) => (this.valid(alternative, value) ? [index] : []));
      if (matches.length === 0) {
        found.push(...this.alternative('oneOf', schema.oneOf, schema, value, keys, depth));
      } else if (matches.length > 1) {
        found.push({
          keys,
          code: 'oneOf',
          text: `must match only one of the ${schema.oneOf.length} forms the document allows, and matches ${matches.length}`,
          details: { matches },
        });
      }
    }
    if (schema.not !== undefined && this.valid(schema.not, value)) {
      found.push({ keys, code: 'not', text: "has a form the document doesn't allow" });
    }
    if (schema.if !== undefined) {
      const branch = this.valid(schema.if, value) ? schema.then : schema.else;
      if (branch !== undefined) {
        found.push(...this.visit(branch, value, keys, depth + 1));
      }
    }
    return found;
  }

  // The problems of a value that matches none of a `oneOf`'s or an `anyOf`'s
  // alternatives: those of the one the client meant, which a discriminator
  // names, or which comes closest; or else one problem of the value itself.
  private alternative(
    keyword: 'oneOf' | 'anyOf',
    alternatives: readonly unknown[],
    schema: Record<string, unknown>,
    value: unknown,
    keys: readonly (string | number)[],
    depth: number,
  ): Found[] {
    const { discriminator } = schema;
    if (isRecord(discriminator) && typeof discriminator.propertyName === 'string' && isRecord(value)) {
      return this.discriminated(discriminator, alternatives, value, keys, depth);
    }
    const fitting = alternatives.filter((alternative) => this.fits(alternative, value, depth));
    const candidates = (fitting.length > 0 ? fitting : alternatives).map((alternative) =>
      this.visit(alternative, value, keys, depth + 1),
    );
    // The closest is the one whose problems start deepest inside the value,
    // and then the one with the fewest problems.
    const scored = candidates
      .filter((problems) => problems.length > 0)
      .map((problems) => ({
        problems,
        deepest: Math.min(...problems.map((problem) => problem.keys.length)),
      }))
      .sort((a, b) => b.deepest - a.deepest || a.problems.length - b.problems.length);
    const [best, next] = scored;
    if (
      best !== undefined &&
      (next === undefined || next.deepest < best.deepest || next.problems.length > best.problems.length)
    ) {
      return best.problems;
    }
    return [
      {
        keys,
        code: keyword,
        text:
          keyword === 'oneOf'
            ? `must match one of the ${alternatives.length} forms the document allows`
            : `must match at least one of the ${alternatives.length} forms the document allows`,
        details: { alternatives: alternatives.length },
      },
    ];
  }

  // The problems of the alternative a discriminator names: its property's
  // value, through the discriminator's mapping, or as the name of the schema
  // an alternative refers to.
  private discriminated(
    discriminator: Record<string, unknown>,
    alternatives: readonly unknown[],
    value: Record<string, unknown>,
    keys: readonly (string | number)[],
    depth: number,
  ): Found[] {
    const property = discriminator.propertyName as string;
    const mapping = isRecord(discriminator.mapping) ? discriminator.mapping : {};
    const refs = alternatives.map((alternative) =>
      isRecord(alternative) && typeof alternative.$ref === 'string' ? alternative.$ref : undefined,
    );
    const implicit = refs.flatMap((ref) => (ref === undefined ? [] : [ref.slice(ref.lastIndexOf('/') + 1)]));
    const names = [...new Set([...Object.keys(mapping), ...implicit])];
    const tag = value[property];
    if (tag === undefined) {
      return [{ keys: [...keys, property], code: 'required', text: 'is required' }];
    }
    const mapped = typeof tag === 'string' && Object.hasOwn(mapping, tag) ? mapping[tag] : undefined;
    const target = typeof mapped === 'string' ? mapped : typeof tag === 'string' ? tag : undefined;
    const index =
      target === undefined
        ? -1
        : refs.findIndex(
            (ref) =>
              ref !== undefined &&
              (target.includes('#')
                ? ref.endsWith(target.slice(target.indexOf('#')))
                : ref.endsWith(`/components/schemas/${target}`)),
          );
    if (index === -1) {
      return [
        {
          keys: [...keys, property],
          code: 'enum',
          text: `must be one of ${listOf(names)}`,
          details: { allowed: names },
        },
      ];
    }
    return this.visit(alternatives[index], value, keys, depth + 1);
  }

  // Whether an alternative's type, through its `$ref`s, fits the value's.
  private fits(alternative: unknown, value: unknown, depth: number): boolean {
    let schema = alternative;
    for (let hops = depth; isRecord(schema) && typeof schema.$ref === 'string' && hops < MAX_DEPTH; hops += 1) {
      schema = this.resolve(schema.$ref);
    }
    if (!isRecord(schema) || schema.type === undefined) {
      return true;
    }
    return [schema.type].flat().some((type) => fitsType(type, value));
  }
}
