/** When an expression is evaluated (DSL-092). */
export type ExpressionTiming = 'instantiation' | 'runtime';

/**
 * A schema that a type declares besides its own: what a connector type takes
 * and gives (`request`, `response`), and what a listener type can be given
 * and gives back (`event` and `reply` of its `inject`).
 */
export type SchemaField = 'request' | 'response' | 'event' | 'reply';

export type ComponentSelector = {
  kind?: string;
  type?: string;
};

/** A value that `onlyWhen` and `requiredWhen` compare an attribute's with. */
export type ConditionValue = string | number | boolean | null;

/**
 * The condition of an `onlyWhen` or `requiredWhen` rule: another attribute,
 * by its name, and the values it may have, such as `{ onFailure: [reject,
 * skip] }`.
 */
export type DependencyCondition = Record<string, ConditionValue[]>;

/** The value of the `x-tessere` keyword (CORE-018). */
export type SchemaOptions = {
  component?: ComponentSelector | ComponentSelector[];
  /** The value is a reference (`@id`) to a definition of this kind (DSL-060). */
  reference?: string;
  /**
   * With `reference`: the reference resolves to a block of that kind nested
   * in the definition that this attribute of the same block refers to, such
   * as a query of a step's `connector`, rather than to one of the service's
   * definitions.
   */
  within?: string;
  /**
   * The value is the request a block gives the definition this attribute of
   * the same block refers to, such as a ConnectorStep's `options` for its
   * `connector`: its schema is the `request` that definition's type declares
   * (CONN-008), with that schema's own options for where expressions may
   * appear.
   */
  requestOf?: string;
  /**
   * The value has a schema that another type declares: the type of the
   * definition that the nearest block written `Type(@id)` refers to, that
   * block or one enclosing it, such as a test's mock of a connector. `field`
   * names the schema: a connector type's `request` or `response`, or a
   * listener type's `inject.event` or `inject.reply`. With `partial`, every
   * property of it, at every depth, is optional, as in an example that gives
   * only what it is about. A value whose definition or type is not known, or
   * whose type declares no such schema, is left unchecked.
   */
  schemaOf?: { field: SchemaField; partial?: boolean };
  expression?: ExpressionTiming;
  /** Names that run-time expressions inside the value read, besides `config` (DSL-092). */
  scope?: string[];
  /**
   * Names that expressions evaluated at instantiation inside the value read,
   * besides `config`, which whoever builds it gives, such as the `fixtures`
   * of a test.
   */
  instantiationScope?: string[];
  placeholders?: boolean;
  /**
   * The keys of this object are checked against the parameters a schema
   * declares (DSL-063): the schema block named in `schema`, such as `Params`,
   * of the definition that the attribute `reference` refers to, or the first
   * of several such attributes that the block gives. With `partial`, the
   * keys must be parameters, but need not include the required ones, as for
   * the parameters a script binds and a model gives the rest of.
   */
  keysOf?: { reference: string | string[]; schema: string; partial?: boolean };
  /**
   * The child, or each block of the collection, is written in the schema
   * language of scripts (DSL-115), such as a workflow's `Params`. Its other
   * entries are those `properties` declares, such as a `Result`'s
   * `resolver`. `rules` lets it give `Rules` (WF-045), and `optional` lets it
   * give no schema at all, as a workflow's `Result` that only resolves.
   */
  schema?: true | { rules?: boolean; optional?: boolean };
  /**
   * Names whose shape a schema block gives, inside this block or property
   * (DSL-094): for each name, the child schema block of the block it belongs
   * to, such as `params` from `{ child: Params }`; or, with `of`, that schema
   * block of the definition a child refers to, such as `workflow` from
   * `{ child: Workflow, of: Result }`. With `each`, a collection, the name
   * holds a value for each block with an id that the collection holds, at
   * any depth, by its id, with the shape of that block's `child`, such as
   * `state` from `{ child: Result, each: Steps }`, which only the checks of
   * `Telemetry` read (DSL-140). `copies` says that the name's values may
   * be copies of other values, such as a step's value or a for-each's item,
   * so that a part whose schema doesn't say what it holds may hold a
   * sensitive one (DSL-140).
   */
  schemas?: Record<string, { child: string; of?: string; each?: string; copies?: boolean }>;
  /**
   * On a type's schema, or an object's: entries of which a block, or keys of
   * which the object, gives exactly one, such as a handler's `Workflow` or
   * `Agent`. A schema may have `atMostOne` too, and each is checked.
   */
  exactlyOne?: string[];
  /**
   * On a type's schema, or an object's: entries of which a block, or keys of
   * which the object, gives at most one, such as a handler's `Workflow` or
   * `Agent`, of which it may also give none. A schema may have `exactlyOne`
   * too, and each is checked.
   */
  atMostOne?: string[];
  /**
   * Not written in a manifest: further groups of entries, or keys, of each
   * of which a value gives at most one, beside `atMostOne`. `partialSchema`
   * writes it for a schema with both `exactlyOne` and `atMostOne`: the
   * example's `atMostOne` is the schema's `exactlyOne`, as for a schema with
   * only that, and this holds the schema's `atMostOne`, so that an example
   * may give one of each, and a reader that doesn't know it still checks the
   * first.
   *
   * @internal
   */
  atMostOneGroups?: string[][];
  /**
   * On a type's schema, or an object's: entries of which a block, or keys of
   * which the object, gives at least one, and may give several, such as the
   * parts and the `condition` of a validator.
   */
  atLeastOne?: string[];
  /**
   * On a type's schema, or an object's: entries of a block, or keys of the
   * object, that it may give only when another of its attributes has one of
   * some values, by the entry's name, such as `{ retryCount: { onFailure:
   * [reject, skip] } }`. The other attribute's value is the one given, or,
   * when it is left out, its default; with neither, or as an expression or a
   * placeholder, the rule isn't checked (`dependenciesOf`). The entry has no
   * default, or the rule isn't checked either.
   */
  onlyWhen?: Record<string, DependencyCondition>;
  /**
   * On a type's schema, or an object's: entries of a block, or keys of the
   * object, that it must give when another of its attributes has one of some
   * values, by the entry's name, such as `{ deadLetter: { onFailure:
   * [dead-letter] } }`. The other attribute's value is found as for
   * `onlyWhen`, and the entry has no default either.
   */
  requiredWhen?: Record<string, DependencyCondition>;
  /**
   * On a collection whose blocks are tried in order, and the first that
   * matches is used, such as a handler's responders: `attribute` says whether
   * a block matches, and a block without it, or whose value is `true`,
   * always does. The DSL warns about each block that one above it always
   * takes first (DSL-127). With `per`, blocks compete only for what that
   * attribute of theirs takes, such as the events their `on` names.
   */
  firstMatch?: { attribute: string; per?: string };
  /**
   * On a collection whose blocks run in order: entries of its blocks, after
   * a block that gives one of which no block runs, such as the `Workflow` of
   * a route's handler, which answers every request. The DSL warns about each
   * block after such a block (DSL-136).
   */
  stopsAt?: string[];
  /**
   * The value names events, as a name or a list of names, in which a `*`
   * stands for one word, such as `tool.*`. Each must match an event that a
   * type declares.
   */
  events?: boolean;
  /** On a type's schema: ids its blocks may not have, such as names a protocol uses itself. */
  reservedIds?: string[];
  /**
   * On an object's schema, or a type's: keys that only the runtime sets, such
   * as a session's `id` (EXC-004), which the object, written as a block or a
   * literal, may not have.
   */
  reservedKeys?: string[];
  /**
   * On a property of an event's data: the field is safe to show to clients,
   * such as those that follow a run as it happens (CORE-039). Fields that are
   * not marked are only logged.
   */
  public?: boolean;
  /**
   * On a collection's `items`: every block written in the collection, other
   * than an alias, needs an id, whatever its type's id rule (DSL-109).
   */
  id?: 'required';
  /**
   * On a collection's `items`: no block written in the collection has an id,
   * whatever its type's id rule, such as the step of a switch's case, whose
   * value is the switch's and is stored under no id of its own.
   */
  noId?: boolean;
  /**
   * On a collection whose blocks are tried in order, the first that matches
   * being used: the attributes of its blocks that say which values each
   * matches, such as the `equals` and `oneOf` of a switch's cases. An
   * attribute whose value is a list matches each of its items. The DSL warns
   * about a value that a block above already takes, about a block all of
   * whose values blocks above take, and about a value a block gives twice.
   */
  matchesValues?: string[];
  /**
   * On a collection: the ids of the blocks it accepts must differ wherever
   * those blocks are inside it, in nested blocks and collections too, such as
   * the steps of a workflow, which share its state (WF-022). Blocks of other
   * types inside them, such as the properties of a step's `Result`, are left
   * out, and so are blocks whose id is a reference, as in `Type(@id)`.
   */
  uniqueIds?: boolean;
  /**
   * On a collection: its blocks are written directly in the body of the
   * block that holds it, as `HttpListener(api)` in `Service`, not below
   * `Listeners` (DSL-126). Each block goes to the inline collection
   * that accepts its type, or, for a collection of schema blocks, is written
   * `Schema(name)`.
   */
  inline?: boolean;
  /**
   * Expressions anywhere inside the value must give the same value on every
   * run (DSL-102), as those a durable workflow replays.
   */
  deterministic?: boolean;
  /**
   * On an object's schema: the object is a block's `Telemetry`, whose
   * entries name values that the block's span records (OBS-013). Only the
   * manifest's reader writes it, on the `Telemetry` it gives a type marked
   * `span` (CORE-056), and it refuses a manifest that writes it itself. The
   * DSL refuses a key with a dot, and an expression in it that reads `vars`,
   * or a header of OBS-012 at one of `headers`, or a query parameter of
   * OBS-012 at one of `query`, or a value at one of `credentials`, or, where
   * any of them names a path, what its engine can't tell all it reads of,
   * and warns of one that reads a value that a schema marks `sensitive`, and
   * of a key that two expressions give different types (DSL-140).
   */
  telemetry?: boolean;
  /**
   * On a `Telemetry`'s schema: the paths of its scope that hold an event's
   * headers by name, such as `request.headers`, so that the DSL refuses an
   * expression in it that reads a header that holds credentials or a
   * client's address, or all of them (OBS-012, DSL-140).
   */
  headers?: string[];
  /**
   * On a `Telemetry`'s schema: the paths of its scope that hold an event's
   * query parameters by name, such as `request.query`, so that the DSL
   * refuses an expression in it that reads a parameter that holds
   * credentials or a signature, such as `token`, or all of them (OBS-012,
   * DSL-140).
   */
  query?: string[];
  /**
   * On a `Telemetry`'s schema: the paths of its scope whose every value
   * holds credentials, such as an OpenAPI request's parsed `request.cookies`,
   * so that the DSL refuses an expression in it that reads one, all of them,
   * or what holds them (OBS-012, DSL-140).
   */
  credentials?: string[];
};

/** The parts of a manifest's JSON Schema that Tessere reads (CORE-029). */
export type ManifestSchema = {
  type?: string | string[];
  properties?: Record<string, ManifestSchema>;
  required?: string[];
  additionalProperties?: ManifestSchema | boolean;
  items?: ManifestSchema;
  minItems?: number;
  maxItems?: number;
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  default?: unknown;
  title?: string;
  description?: string;
  examples?: unknown[];
  $ref?: string;
  'x-tessere'?: SchemaOptions;
};

export type IdRule = 'required' | 'optional' | 'none' | IdReferenceRule;

/**
 * An id that refers to a definition of a kind, written `Type(@id)`: the block
 * is its own instance, built with the id of the definition it refers to
 * (DSL-107), such as a handler's `Workflow(@my-workflow)`.
 */
export type IdReferenceRule = { reference: string };

/**
 * One argument of a constructor or a method (CORE-020): a property by name,
 * `$id`, `$target` (the instance a block written `Type(@id)` refers to),
 * `$source` (where the block is written), `$attributes`, `$events`,
 * `$telemetry` (the instance's telemetry handle, FW-016), `$debug` (its
 * debugger handle, FW-019), `$context`,
 * `$formats` (the formats of the distribution, SCH-021), or a shared service
 * as `@Name`. Or an object of such names by key, which the
 * class receives as one object of their values, without those that are
 * undefined. A key without a value, written `{ store }`, names the property
 * of the same name.
 */
export type ManifestArgument = string | Readonly<Record<string, string | null>>;

/** A method to call after construction, with its arguments (CORE-020). */
export type ManifestCall = {
  method: string;
  args?: ManifestArgument[];
};

/** How an instance of a type is built (CORE-020). */
export type ManifestConstruct = {
  args?: ManifestArgument[];
  calls?: ManifestCall[];
};

/**
 * Every name the arguments of a type's constructor and its method calls
 * give, those in objects included, such as to tell whether the type takes
 * `$events`.
 */
export function argumentNames(construct: ManifestConstruct | undefined): string[] {
  const args = [...(construct?.args ?? []), ...(construct?.calls ?? []).flatMap((call) => call.args ?? [])];
  return args.flatMap((arg) =>
    typeof arg === 'string' ? [arg] : Object.entries(arg).map(([key, name]) => name ?? key),
  );
}

/**
 * The value the block gives for one of its attributes, for an event that is
 * the author's own, such as a log step's (CORE-039). An attribute that gives
 * a message may be a run-time value: the component then evaluates it, and
 * gives the message each time it emits the event.
 */
export type ManifestAttributeValue = { attribute: string };

/** A level, as `LogLevelName` in Core names it. */
export type ManifestLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/** An event a type's instances emit (CORE-039). */
export type ManifestEvent = {
  level: ManifestLevel | ManifestAttributeValue;
  message: string | ManifestAttributeValue;
  description?: string;
  /** The data the event carries. Documentation only: it is not checked on emit. */
  data?: ManifestSchema;
};

export type ManifestType = {
  kind: string;
  /** The name of the package export that implements the type. */
  export?: string;
  description?: string;
  id: IdRule;
  schema: ManifestSchema;
  /**
   * For a type of kind `connector`: the request a ConnectorStep gives it, in
   * its `options` (CONN-008). An object schema, whose properties' options say
   * where expressions may appear.
   */
  request?: ManifestSchema;
  /**
   * For a type of kind `connector`: what it gives back for a request, as a
   * ConnectorStep stores it, so that a mock of it can be checked against it.
   */
  response?: ManifestSchema;
  /**
   * For a type of kind `listener` that can be given one event to handle,
   * such as by a test (`IInjectable`): the shape of the event, and of what it
   * gives back.
   */
  inject?: { event: ManifestSchema; reply?: ManifestSchema };
  /**
   * For a type of kind `listener`: whether it runs in every worker of a
   * service that runs on several, as a listener that serves connections can,
   * since each connection reaches one worker (`all`), or only in the first,
   * as one must that acts on what every process sees, such as a timetable or
   * a directory (`one`). A listener type that doesn't say runs in one.
   */
  workers?: 'all' | 'one';
  /**
   * Its blocks have a span of their own and take `Telemetry`, whose values
   * go on it (OBS-013, CORE-056): `true`, or what differs by type. The
   * manifest's reader gives the type's schema the property `Telemetry`
   * (`completeManifest`); a manifest never declares it itself.
   */
  span?: true | ManifestSpan;
  construct?: ManifestConstruct;
  /** The events its instances emit, by name (CORE-039). */
  events?: Record<string, ManifestEvent>;
  types?: Record<string, ManifestType>;
};

/**
 * What a type marked `span` says of its blocks' `Telemetry` (CORE-056): the
 * part of its description that differs by type, what its values read and
 * when, and the options of `x-tessere` that its schema gets (CORE-018).
 */
export type ManifestSpan = {
  /** What its values read, and when they are evaluated, after Tessere's own description. */
  description?: string;
} & Pick<SchemaOptions, 'scope' | 'schemas' | 'headers' | 'query' | 'credentials'>;

/**
 * A format that a component package adds to the schema language (SCH-021):
 * a pattern, as data, or a check, as an export of the package.
 */
export type ManifestFormat = {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'map' | 'any';
  description?: string;
  pattern?: string;
  export?: string;
};

/**
 * A shared service a package can provide to a distribution (CORE-044), which
 * `tessere distro update` adds to a distribution's service definition when the
 * distribution depends on the package. The runtime doesn't read it: a
 * distribution's `services.yaml` declares the shared services it creates.
 */
export type ManifestService = {
  /** The class, an export of the package. */
  export: string;
  /** The constructor's arguments, as a service definition writes them (CORE-024). */
  args?: unknown[];
  /** The names, besides `config`, that the expressions in its arguments read. */
  scope?: string[];
  /** The indicator under which it is an expression engine, such as `js` (CORE-035). */
  expressions?: string;
  /** Whether it receives every event (CORE-041). */
  subscriber?: boolean;
  /** Whether it gives the values a script's `Config` reads as `process` (CORE-045). */
  process?: boolean;
  /** Whether it is the telemetry provider that components record their telemetry through (CORE-047). */
  telemetry?: boolean;
  /** Whether it is the debug session that components report their debug points to (CORE-050). */
  debugger?: boolean;
};

/** A component's `manifest.yaml`, as data (CORE-016). */
export type Manifest = {
  $defs?: Record<string, ManifestSchema>;
  types: Record<string, ManifestType>;
  /** The formats the package adds to the schema language, by name (SCH-021). */
  formats?: Record<string, ManifestFormat>;
  /** The shared services the package can provide to a distribution, by name (CORE-044). */
  services?: Record<string, ManifestService>;
};

const REF_PREFIX = '#/$defs/';

/**
 * The schema that `schema` stands for: itself, or the definition its `$ref`
 * names, merged shallowly with what is written beside the `$ref`. Not a
 * copy: a definition without siblings is given as it is.
 *
 * @internal
 */
export function target(schema: ManifestSchema, defs: Readonly<Record<string, ManifestSchema>>): ManifestSchema {
  const { $ref: ref, ...siblings } = schema;
  if (ref === undefined) {
    return schema;
  }
  const name = ref.startsWith(REF_PREFIX) ? ref.slice(REF_PREFIX.length) : '';
  const definition = Object.hasOwn(defs, name) ? defs[name] : undefined;
  if (definition === undefined) {
    throw new Error(`Cannot resolve $ref '${ref}'`);
  }
  const resolved = target(definition, defs);
  return Object.keys(siblings).length === 0 ? resolved : { ...resolved, ...siblings };
}

function linkSchema(
  schema: ManifestSchema,
  defs: Readonly<Record<string, ManifestSchema>>,
  linked: Set<ManifestSchema>,
): void {
  if (linked.has(schema)) {
    return;
  }
  linked.add(schema);
  const link = (child: ManifestSchema): ManifestSchema => {
    const resolved = target(child, defs);
    linkSchema(resolved, defs, linked);
    return resolved;
  };
  const { properties = {} } = schema;
  for (const [name, property] of Object.entries(properties)) {
    properties[name] = link(property);
  }
  if (schema.items !== undefined) {
    schema.items = link(schema.items);
  }
  if (typeof schema.additionalProperties === 'object') {
    schema.additionalProperties = link(schema.additionalProperties);
  }
}

function linkTypes(
  types: Record<string, ManifestType>,
  defs: Readonly<Record<string, ManifestSchema>>,
  linked: Set<ManifestSchema>,
): void {
  for (const type of Object.values(types)) {
    type.schema = target(type.schema, defs);
    linkSchema(type.schema, defs, linked);
    const link = (schema: ManifestSchema): ManifestSchema => {
      const resolved = target(schema, defs);
      linkSchema(resolved, defs, linked);
      return resolved;
    };
    if (type.request !== undefined) {
      type.request = link(type.request);
    }
    if (type.response !== undefined) {
      type.response = link(type.response);
    }
    if (type.inject !== undefined) {
      type.inject.event = link(type.inject.event);
      if (type.inject.reply !== undefined) {
        type.inject.reply = link(type.inject.reply);
      }
    }
    if (type.types !== undefined) {
      linkTypes(type.types, defs, linked);
    }
  }
}

/**
 * A copy of a manifest in which each `$ref` is replaced by the definition it
 * names, in the manifest's `$defs` (CORE-029). A definition can refer to itself.
 *
 * @throws Error if a `$ref` names no definition (CORE-031 rules this out).
 */
export function linkManifest(manifest: Manifest): Manifest {
  const copy = structuredClone(manifest);
  linkTypes(copy.types, copy.$defs ?? {}, new Set());
  return copy;
}

export type TypeTable = Readonly<Record<string, ManifestType>>;

/** The top-level types of a set of manifests, with each `$ref` resolved. */
export function linkManifests(manifests: readonly Manifest[]): TypeTable {
  return Object.assign({}, ...manifests.map((manifest) => linkManifest(manifest).types)) as TypeTable;
}

/** The schema of a named entry, including one allowed by additionalProperties. */
export function propertyOf(schema: ManifestSchema | undefined, name: string): ManifestSchema | undefined {
  if (schema === undefined) {
    return undefined;
  }
  if (schema.properties !== undefined && Object.hasOwn(schema.properties, name)) {
    return schema.properties[name];
  }
  return typeof schema.additionalProperties === 'object' ? schema.additionalProperties : undefined;
}

/**
 * The schema a type declares under a field (`schemaOf`): a connector type's
 * `request` or `response`, or a listener type's `inject.event` or
 * `inject.reply`. Undefined if it declares none.
 */
export function fieldSchemaOf(type: ManifestType | undefined, field: SchemaField): ManifestSchema | undefined {
  switch (field) {
    case 'request':
      return type?.request;
    case 'response':
      return type?.response;
    case 'event':
      return type?.inject?.event;
    case 'reply':
      return type?.inject?.reply;
  }
}

/**
 * A copy of a schema in which no property is required or has a default, at
 * any depth, and of the keys an object must give exactly one of, at most one
 * is, as of those it gives at most one of: what an example of a value must
 * match, which gives only what it is about. A schema with both keeps its
 * `atMostOne` too, in `atMostOneGroups`. It keeps `onlyWhen`, which an
 * example that gives the other attribute must keep to, and drops
 * `requiredWhen`, as it drops `required`. It says nothing of when expressions are
 * evaluated, or what they read, since an example's are evaluated where the
 * example is written, not where the value it is an example of is made.
 */
export function partialSchema(
  schema: ManifestSchema,
  copies = new Map<ManifestSchema, ManifestSchema>(),
): ManifestSchema {
  const known = copies.get(schema);
  if (known !== undefined) {
    return known;
  }
  const { required: _required, default: _default, properties, items, additionalProperties, ...rest } = schema;
  const copy: ManifestSchema = { ...rest };
  copies.set(schema, copy);
  const options = schema['x-tessere'];
  if (options !== undefined) {
    const {
      exactlyOne,
      atMostOne,
      atLeastOne: _atLeastOne,
      requiredWhen: _requiredWhen,
      expression: _expression,
      scope: _scope,
      ...others
    } = options;
    // Each group becomes one of which an example gives at most one, and a
    // schema with two keeps both.
    const kept: SchemaOptions = { ...others };
    const group = exactlyOne ?? atMostOne;
    if (group !== undefined) {
      kept.atMostOne = group;
    }
    if (exactlyOne !== undefined && atMostOne !== undefined) {
      kept.atMostOneGroups = [atMostOne];
    }
    if (Object.keys(kept).length === 0) {
      delete copy['x-tessere'];
    } else {
      copy['x-tessere'] = kept;
    }
  }
  if (properties !== undefined) {
    copy.properties = Object.fromEntries(
      Object.entries(properties).map(([name, property]) => [name, partialSchema(property, copies)]),
    );
  }
  if (items !== undefined) {
    copy.items = partialSchema(items, copies);
  }
  if (additionalProperties !== undefined) {
    copy.additionalProperties =
      typeof additionalProperties === 'boolean' ? additionalProperties : partialSchema(additionalProperties, copies);
  }
  return copy;
}

/** The component types a schema accepts, or undefined if it is not a component. */
export function selectorsOf(schema: ManifestSchema | undefined): ComponentSelector[] | undefined {
  const component = schema?.['x-tessere']?.component;
  return component === undefined ? undefined : [component].flat();
}

/**
 * A rule of a schema that makes an entry, or a key, depend on another
 * attribute's value (CORE-018): with `onlyWhen`, `name` may be given only
 * when the attribute `on` has one of `values`; with `requiredWhen`, it must
 * be given when it has one.
 */
export type Dependency = {
  readonly rule: 'onlyWhen' | 'requiredWhen';
  readonly name: string;
  readonly on: string;
  readonly values: readonly ConditionValue[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The `onlyWhen` and `requiredWhen` rules of a type's schema, or an
 * object's, one for each attribute a condition names. A part written in
 * another form, which verification refuses (CORE-031), is left out, and so
 * is a rule whose entry has a default, which CORE-018 refuses: a component
 * is built with the default where the script leaves the entry out, so the
 * DSL and the build would disagree on whether it is given.
 */
export function dependenciesOf(schema: ManifestSchema | undefined): Dependency[] {
  const dependencies: Dependency[] = [];
  for (const rule of ['onlyWhen', 'requiredWhen'] as const) {
    const rules: unknown = schema?.['x-tessere']?.[rule];
    if (!isRecord(rules)) {
      continue;
    }
    for (const [name, condition] of Object.entries(rules)) {
      if (!isRecord(condition) || propertyOf(schema, name)?.default !== undefined) {
        continue;
      }
      for (const [on, values] of Object.entries(condition)) {
        if (Array.isArray(values)) {
          dependencies.push({ rule, name, on, values: values as ConditionValue[] });
        }
      }
    }
  }
  return dependencies;
}

/** Whether a value is one that `onlyWhen` and `requiredWhen` compare. */
export function isConditionValue(value: unknown): value is ConditionValue {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/**
 * Whether a block, or an object, breaks a rule: whether it gives the rule's
 * entry, and the value of the attribute the rule depends on, the one it
 * gives, or else that attribute's default. A value that isn't known, such as
 * that of an expression, or that isn't a string, a number, a boolean or
 * null, breaks no rule.
 */
export function breaksDependency(dependency: Dependency, given: boolean, value: unknown): boolean {
  if (!isConditionValue(value)) {
    return false;
  }
  const listed = dependency.values.includes(value);
  return dependency.rule === 'onlyWhen' ? given && !listed : !given && listed;
}
