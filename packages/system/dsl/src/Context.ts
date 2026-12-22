import type { Schema } from '@tessere/core';
import { propertyOf, selectorsOf } from '@tessere/manifest';
import type { ComponentSelector, ExpressionTiming, ManifestSchema, ManifestType, TypeTable } from '@tessere/manifest';
import { isAccepted, isReferenceRule } from './Definitions';
import { inlineCollections, isInline, SCHEMA_BLOCK } from './Inline';

// What may be written where in a script, by the manifests of its
// distribution: the rules the validator checks a script by, which an
// editor's hover and completion follow too, so that they never offer what
// the validator rejects.

/** How an entry of a block is written (DSL-043). */
export type Form = 'attribute' | 'block' | 'collection';

/** What applies at one position in a script, from the properties enclosing it. */
export type Place = {
  /** Tables of types a name can resolve to, nearest first (DSL-070). */
  types: readonly TypeTable[];
  /** Names run-time expressions can read, besides `config`. */
  scope: readonly string[];
  /** Names expressions evaluated at instantiation can read, besides `config`. */
  instantiationScope: readonly string[];
  timing: ExpressionTiming | undefined;
  placeholders: boolean;
  /**
   * The value must be known when the script is validated, such as the names
   * of events, so it cannot be read from a file (DSL-052).
   */
  fixed: boolean;
  /** Keys of the service's Config that can be read here (DSL-099). */
  configKeys: readonly string[];
  /** Inside a data child, which holds only attributes (DSL-043). */
  data: boolean;
  /** Expressions must give the same value on every run (DSL-102). */
  deterministic: boolean;
  /** The names whose shape a schema gives here, such as `params` (DSL-094). */
  shapes: ReadonlyMap<string, Schema>;
  /**
   * What the checks of `traced` maps know of the names that a manifest's
   * `schemas` gives here (DSL-140), by name, whose shape may be left out.
   */
  traceShapes?: ReadonlyMap<string, TraceShape>;
  /**
   * The names around here, and the schema blocks of the blocks around here,
   * whose schemas mark a value `sensitive`, which a value that may be a copy
   * may hold (DSL-140).
   */
  sensitiveAround?: readonly string[];
  /**
   * The shapes of the names the runtime engine gives to expressions evaluated
   * at instantiation, such as `process` (CORE-045), which are shapes where a
   * manifest's `instantiationScope` names them (DSL-130).
   */
  given: ReadonlyMap<string, Schema>;
  /**
   * Below something already reported as unknown or wrongly written. Nothing is
   * known about what is allowed here, so only what does not depend on the
   * manifests is checked, rather than reporting the same mistake many times.
   */
  unresolved: boolean;
  /**
   * Inside a request whose connector is not known, so that what its
   * references refer to is not known either (CONN-008). Only the connector's
   * own reference is reported.
   */
  opaque: boolean;
  /**
   * Inside a block's `traced` map (`x-tessere.traced`, DSL-140), whose
   * expressions may not read `vars`, and are warned of where they read a
   * value that a schema marks `sensitive`.
   */
  traced?: boolean;
  /**
   * Inside a `traced` map, the paths of its scope that hold an event's
   * headers (`x-tessere.headers`), whose headers of OBS-012 its expressions
   * may not read, nor all of them.
   */
  tracedHeaders?: readonly string[];
  /**
   * Inside a `traced` map, the paths of its scope that hold an event's query
   * parameters (`x-tessere.query`), whose parameters of OBS-012 its
   * expressions may not read, nor all of them.
   */
  tracedQuery?: readonly string[];
  /**
   * Inside a `traced` map, the paths of its scope whose every value holds
   * credentials (`x-tessere.credentials`), such as `request.cookies`, which
   * its expressions may not read, nor what holds them.
   */
  tracedCredentials?: readonly string[];
};

/** What the checks of `traced` maps know of a name that a manifest's `schemas` gives (DSL-140). */
export type TraceShape = {
  /** Its shape, undefined where its schema block is left out. */
  readonly schema?: Schema | undefined;
  /**
   * For a name of `each`: the shape of each block's value, by its id, of
   * those blocks that give one.
   */
  readonly each?: ReadonlyMap<string, Schema> | undefined;
  /** Whether its values may be copies of others (`copies`). */
  readonly copies: boolean;
};

/**
 * The place of a block of a top-level type, such as a script's root block:
 * the types it can name are its own nested types, then the distribution's
 * (CORE-021, DSL-070). Undefined for a type that the distribution doesn't
 * have, inside which nothing is known.
 *
 * @param given The shapes of the names the runtime engine gives to
 *   expressions evaluated at instantiation, such as `process` (CORE-045).
 */
export function placeOf(
  type: ManifestType | undefined,
  topLevel: TypeTable,
  given: ReadonlyMap<string, Schema>,
): Place {
  return {
    types: [type?.types ?? {}, topLevel],
    scope: [],
    instantiationScope: [],
    timing: undefined,
    placeholders: false,
    fixed: false,
    configKeys: [],
    data: false,
    deterministic: false,
    shapes: new Map(),
    given,
    unresolved: type === undefined,
    opaque: false,
  };
}

/** Whether a schema declares an entry: as one of its properties, or because it takes any. */
export function isDeclared(schema: ManifestSchema, name: string): boolean {
  return (
    schema.additionalProperties !== false || (schema.properties !== undefined && Object.hasOwn(schema.properties, name))
  );
}

/**
 * How an entry is written (DSL-043): a lower-case name as an attribute, an
 * upper-case one as a collection if its property is a list, and as a block
 * otherwise.
 */
export function formOf(name: string, property: ManifestSchema | undefined): Form {
  if (!/^[A-Z]/.test(name)) {
    return 'attribute';
  }
  return property?.type === 'array' || property?.items !== undefined ? 'collection' : 'block';
}

/** How an entry of a form is written, for a message. */
export function written(form: Form, name: string): string {
  switch (form) {
    case 'attribute':
      return `${name} = ...`;
    case 'block':
      return `${name}, with its entries below it`;
    case 'collection':
      return `${name}, with its blocks below it`;
  }
}

/**
 * The place inside a property or a block: what its schema's options add to
 * the place around it, such as the names expressions can read (DSL-092).
 */
export function enter(place: Place, schema: ManifestSchema | undefined): Place {
  const options = schema?.['x-tessere'];
  if (options === undefined) {
    return place;
  }
  const entering = (options.instantiationScope ?? []).flatMap((name) => {
    const shape = place.given.get(name);
    return shape === undefined ? [] : [[name, shape] as const];
  });
  return {
    ...place,
    scope: [...place.scope, ...(options.scope ?? [])],
    instantiationScope: [...place.instantiationScope, ...(options.instantiationScope ?? [])],
    shapes: entering.length === 0 ? place.shapes : new Map([...place.shapes, ...entering]),
    timing: options.expression ?? place.timing,
    placeholders: options.placeholders ?? place.placeholders,
    fixed: place.fixed || options.events === true,
    deterministic: options.deterministic ?? place.deterministic,
    ...(options.traced === true || place.traced === true ? { traced: true } : {}),
    ...(options.headers === undefined ? {} : { tracedHeaders: options.headers }),
    ...(options.query === undefined ? {} : { tracedQuery: options.query }),
    ...(options.credentials === undefined ? {} : { tracedCredentials: options.credentials }),
  };
}

/**
 * Whether a block of this schema takes an entry written in this form: as a
 * property of its own, or as a block of one of its inline collections. A
 * child and a collection are written alike (DSL-043).
 */
export function takes(
  schema: ManifestSchema | undefined,
  place: Pick<Place, 'types' | 'data' | 'unresolved'>,
  name: string,
  form: Form,
): boolean {
  if (schema === undefined || place.unresolved) {
    return false;
  }
  if (schema.properties !== undefined && Object.hasOwn(schema.properties, name)) {
    const property = propertyOf(schema, name);
    if (isInline(property)) {
      return false;
    }
    const expected = formOf(name, property);
    return form === 'attribute' ? expected === 'attribute' : expected !== 'attribute';
  }
  return (
    form === 'block' &&
    !place.data &&
    inlineCollections(schema).some(([, property]) => membersOf(property, place.types).has(name))
  );
}

/**
 * The names of the blocks a collection can hold, with the type tables in
 * scope, nearest first: the types its items accept, or Schema for a
 * collection of named schemas.
 */
export function membersOf(property: ManifestSchema | undefined, tables: readonly TypeTable[]): Set<string> {
  const items = property?.items;
  if (items?.['x-tessere']?.schema !== undefined) {
    return new Set([SCHEMA_BLOCK]);
  }
  const selectors = selectorsOf(items);
  return selectors === undefined ? new Set() : acceptedTypes(selectors, tables);
}

/**
 * The names of the types that selectors accept (DSL-071), with the type
 * tables in scope, nearest first, without those that a nearer type of the
 * same name hides (DSL-070).
 */
export function acceptedTypes(selectors: readonly ComponentSelector[], tables: readonly TypeTable[]): Set<string> {
  const seen = new Set<string>();
  const accepted = new Set<string>();
  for (const table of tables) {
    for (const [name, type] of Object.entries(table)) {
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      if (isAccepted(selectors, name, type)) {
        accepted.add(name);
      }
    }
  }
  return accepted;
}

/**
 * What a block's parentheses take: the id of the definition of a kind it
 * refers to, as in `Tool(@search)` (DSL-107); an id of its own, which it
 * needs if its type or the collection that holds it requires one (DSL-040,
 * DSL-109), and which isn't one of its type's reserved ids; or nothing.
 */
export type IdTaken =
  | { readonly kind: 'reference'; readonly reference: string }
  | { readonly kind: 'id'; readonly required: boolean; readonly reserved: readonly string[] }
  | { readonly kind: 'none' };

/**
 * What a block of a type takes in its parentheses.
 *
 * @param required Whether the collection that holds it requires an id of
 *   every block (`items.x-tessere.id`, DSL-109).
 */
export function idTakenBy(type: ManifestType, required = false): IdTaken {
  const { id } = type;
  if (isReferenceRule(id)) {
    return { kind: 'reference', reference: id.reference };
  }
  if (id === 'none' && !required) {
    return { kind: 'none' };
  }
  return { kind: 'id', required: id === 'required' || required, reserved: type.schema['x-tessere']?.reservedIds ?? [] };
}

/**
 * The names of the events that the types of a table declare, and their
 * nested types: those a value whose schema says `x-tessere.events` may name.
 */
export function eventNamesOf(table: TypeTable, names = new Set<string>()): Set<string> {
  for (const type of Object.values(table)) {
    for (const name of Object.keys(type.events ?? {})) {
      names.add(name);
    }
    eventNamesOf(type.types ?? {}, names);
  }
  return names;
}
