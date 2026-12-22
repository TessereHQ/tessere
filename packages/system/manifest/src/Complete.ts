import type { Manifest, ManifestSchema, ManifestSpan, ManifestType, SchemaOptions } from './Manifest';
import { target } from './Manifest';

/** The name of the block that Tessere gives each type marked `span` (CORE-056). */
export const TELEMETRY = 'Telemetry';

// What a type's `span` may give besides its description: the options of
// `x-tessere` that its `Telemetry` gets (CORE-018).
const OPTIONS = ['scope', 'schemas', 'headers', 'query', 'credentials'] as const;

// The keys of `span` that are lists of names or paths.
const LISTS = new Set<string>(['scope', 'headers', 'query', 'credentials']);

/**
 * What every `Telemetry` says of itself, the same for every type, before the
 * type's own description: the name, the type, `‹sensitive›`, when its values
 * are evaluated, and what happens when one fails.
 */
export const TELEMETRY_DESCRIPTION =
  'Values that identify or explain the work, each an expression, which go on its span in a trace as ' +
  '`tessere.telemetry.<name>`. They are evaluated only while telemetry is on and the trace is sampled. A value that reads what a schema marks `sensitive` is recorded as `‹sensitive›`. Give a ' +
  'name the same type everywhere, so that a trace view finds it, and no dot. An expression that fails records ' +
  "nothing, doesn't fail the work, and is reported once, as a warning.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Throws for a `span` that isn't `true` or an object of the keys it may have.
function checkSpan(span: unknown, where: string): ManifestSpan {
  if (span === true) {
    return {};
  }
  const allowed = `true, or an object of description, ${OPTIONS.join(', ')}`;
  if (!isRecord(span)) {
    throw new Error(`${where} a 'span' of ${JSON.stringify(span)}: it must be ${allowed}`);
  }
  for (const [key, value] of Object.entries(span)) {
    if (key === 'description') {
      if (typeof value !== 'string') {
        throw new Error(`${where} a 'span' whose description isn't text`);
      }
    } else if (LISTS.has(key)) {
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
        throw new Error(`${where} a 'span' whose ${key} isn't a list of names`);
      }
    } else if (key === 'schemas') {
      if (!isRecord(value)) {
        throw new Error(`${where} a 'span' whose schemas isn't an object`);
      }
    } else {
      throw new Error(`${where} a 'span' with '${key}': it must be ${allowed}`);
    }
  }
  return span;
}

// The `Telemetry` property that a type marked `span` gets.
function telemetryOf(span: ManifestSpan): ManifestSchema {
  const options: SchemaOptions = { telemetry: true };
  for (const key of OPTIONS) {
    if (span[key] !== undefined) {
      Object.assign(options, { [key]: structuredClone(span[key]) });
    }
  }
  const own = span.description?.trim() ?? '';
  return {
    type: 'object',
    description: own === '' ? TELEMETRY_DESCRIPTION : `${TELEMETRY_DESCRIPTION} ${own}`,
    additionalProperties: { 'x-tessere': { expression: 'runtime' } },
    'x-tessere': options,
  };
}

// Throws where a manifest writes `x-tessere.telemetry` itself, at any depth
// of `value`, which `where` names.
function refuseOption(value: unknown, where: string, seen: Set<unknown>): void {
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      refuseOption(item, where, seen);
    }
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'x-tessere' && isRecord(child) && Object.hasOwn(child, 'telemetry')) {
      throw new Error(
        `${where} x-tessere.telemetry, which only Tessere writes: mark the type with 'span', beside 'kind', to give its blocks ${TELEMETRY}`,
      );
    }
    refuseOption(child, where, seen);
  }
}

function completeTypes(
  types: Record<string, ManifestType>,
  defs: Readonly<Record<string, ManifestSchema>>,
  name: string,
): void {
  for (const [typeName, type] of Object.entries(types)) {
    const where = `The package '${name}' gives its type '${typeName}'`;
    if (typeName === TELEMETRY) {
      throw new Error(
        `The package '${name}' declares a type '${TELEMETRY}', which is the name of Tessere's block: give the type another name`,
      );
    }
    // A nested type is checked as a type of its own, by its name.
    const seen = new Set();
    for (const [key, value] of Object.entries(type)) {
      if (key !== 'types') {
        refuseOption(value, where, seen);
      }
    }
    let schema: ManifestSchema | undefined;
    try {
      schema = isRecord(type.schema) ? target(type.schema, defs) : undefined;
    } catch (error) {
      throw new Error(
        `${where} a schema that can't be read: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }
    if (schema?.properties !== undefined && Object.hasOwn(schema.properties, TELEMETRY)) {
      throw new Error(
        `The package '${name}' declares '${TELEMETRY}' on its type '${typeName}', which is Tessere's: mark the type with 'span', beside 'kind', and name '${TELEMETRY}' in its construct args`,
      );
    }
    if (type.span !== undefined) {
      const span = checkSpan(type.span, where);
      // A copy, so that a definition that other types share, or that the
      // schema's `$ref` names, stays as it is written.
      const resolved = schema ?? { type: 'object' };
      type.schema = { ...resolved, properties: { ...resolved.properties, [TELEMETRY]: telemetryOf(span) } };
    }
    if (type.types !== undefined) {
      completeTypes(type.types, defs, name);
    }
  }
}

/**
 * Completes a component manifest as it is written (CORE-056): gives the
 * schema of each type marked `span`, at any depth of `types`, the property
 * `Telemetry`, an object of run-time expressions whose `x-tessere` has
 * `telemetry: true` and the options its `span` gives, with Tessere's
 * description followed by the type's. A type whose schema is a `$ref` gets a
 * copy of the definition, so that no definition changes. `readManifest`
 * calls it on what it reads, so that every reader of a distribution sees the
 * completed manifest.
 *
 * @param manifest The manifest as its package writes it, which is not changed.
 * @param name The package's name, which an error names.
 * @returns A completed copy.
 * @throws Error, naming the package and the type, for a manifest that
 *   declares `Telemetry` among the top-level properties of a type's schema,
 *   a type named `Telemetry`, or an `x-tessere.telemetry` of its own, or that
 *   gives a `span` that isn't `true` or an object of its keys.
 */
export function completeManifest(manifest: Manifest, name: string): Manifest {
  const copy = structuredClone(manifest);
  const defs = copy.$defs ?? {};
  for (const [definition, schema] of Object.entries(defs)) {
    refuseOption(schema, `The package '${name}' gives its definition '${definition}'`, new Set());
  }
  completeTypes(isRecord(copy.types) ? copy.types : {}, defs, name);
  return copy;
}
