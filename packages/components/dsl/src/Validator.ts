import type { ExpressionEngines } from '@tessere/core';
import { linkManifest } from './Manifest';
import type {
  ComponentSelector,
  ExpressionTiming,
  Manifest,
  ManifestSchema,
  ManifestType,
} from './Manifest';
import {
  EnvPlaceholder,
  Expression,
  IdReference,
  ListValue,
  NodeKind,
  ObjectValue,
  SecretPlaceholder,
  Template,
} from './Node';
import type { Attribute, AttributeValue, Node, SourceLocation } from './Node';
import { valueProblem } from './Values';

export type DiagnosticSeverity = 'error' | 'warning' | 'hint';

export type DiagnosticCode =
  | 'DSL_UNKNOWN_TYPE'
  | 'DSL_TYPE_NOT_ACCEPTED'
  | 'DSL_ID_REQUIRED'
  | 'DSL_UNKNOWN_ATTRIBUTE'
  | 'DSL_MISSING_REQUIRED'
  | 'DSL_INVALID_VALUE'
  | 'DSL_DUPLICATE_NAME'
  | 'DSL_DUPLICATE_ID'
  | 'DSL_UNRESOLVED_REFERENCE'
  | 'DSL_UNKNOWN_NAME'
  | 'DSL_UNKNOWN_CONFIG_KEY'
  | 'DSL_NOT_ALLOWED'
  | 'DSL_INVALID_EXPRESSION'
  | 'DSL_EXPRESSION_WARNING';

/** A problem found in a script (DSL-100). */
export class Diagnostic {
  constructor(
    public readonly severity: DiagnosticSeverity,
    public readonly code: DiagnosticCode,
    public readonly message: string,
    public readonly location: SourceLocation | null,
  ) {}

  toString(): string {
    const summary = `${this.severity} ${this.code}: ${this.message}`;
    if (this.location === null) return summary;
    const { file, importChain, line, column } = this.location;
    const imports = importChain.map((path) => `\n  imported from ${path}`);
    const position = `${file ?? '<script>'}:${line + 1}:${column + 1}`;
    return `${position}: ${summary}${imports.join('')}`;
  }
}

type TypeTable = Readonly<Record<string, ManifestType>>;

// How an entry of a block is written (DSL-043).
type Form = 'attribute' | 'block' | 'collection';

const CONFIG = 'config';

// What applies at one position in the script, from the properties enclosing it.
interface Place {
  /** Tables of types a name can resolve to, nearest first (DSL-070). */
  types: readonly TypeTable[];
  /** Names run-time expressions can read, besides `config`. */
  scope: readonly string[];
  timing: ExpressionTiming | undefined;
  placeholders: boolean;
  /** Keys of the project's Config that can be read here (DSL-099). */
  configKeys: readonly string[];
  /** Inside a data child, which holds only attributes (DSL-043). */
  data: boolean;
  /**
   * Below something already reported as unknown or wrongly written. Nothing is
   * known about what is allowed here, so only what does not depend on the
   * manifests is checked, rather than reporting the same mistake many times.
   */
  unresolved: boolean;
}

interface Definition {
  node: Node;
  /** Undefined when the manifests do not describe the definition. */
  kind: string | undefined;
}

function propertyOf(
  schema: ManifestSchema | undefined,
  name: string,
): ManifestSchema | undefined {
  if (schema === undefined) return undefined;
  if (
    schema.properties !== undefined &&
    Object.hasOwn(schema.properties, name)
  ) {
    return schema.properties[name];
  }
  return typeof schema.additionalProperties === 'object'
    ? schema.additionalProperties
    : undefined;
}

function isDeclared(schema: ManifestSchema, name: string): boolean {
  return (
    schema.additionalProperties !== false ||
    (schema.properties !== undefined && Object.hasOwn(schema.properties, name))
  );
}

function selectorsOf(
  schema: ManifestSchema | undefined,
): ComponentSelector[] | undefined {
  const component = schema?.['x-tessere']?.component;
  return component === undefined ? undefined : [component].flat();
}

function isAccepted(
  selectors: readonly ComponentSelector[],
  name: string,
  type: ManifestType,
): boolean {
  return selectors.some(
    (selector) => selector.kind === type.kind || selector.type === name,
  );
}

function formOf(name: string, property: ManifestSchema | undefined): Form {
  if (!/^[A-Z]/.test(name)) return 'attribute';
  return property?.type === 'array' || property?.items !== undefined
    ? 'collection'
    : 'block';
}

function written(form: Form, name: string): string {
  switch (form) {
    case 'attribute':
      return `${name} = ...`;
    case 'block':
      return `${name} { ... }`;
    case 'collection':
      return `${name} [ ... ]`;
  }
}

function enter(place: Place, schema: ManifestSchema | undefined): Place {
  const options = schema?.['x-tessere'];
  if (options === undefined) return place;
  return {
    ...place,
    scope: [...place.scope, ...(options.scope ?? [])],
    timing: options.expression ?? place.timing,
    placeholders: options.placeholders ?? place.placeholders,
  };
}

function findType(
  tables: readonly TypeTable[],
  name: string,
): ManifestType | undefined {
  for (const table of tables) {
    if (Object.hasOwn(table, name)) return table[name];
  }
  return undefined;
}

function listOf(names: Iterable<string>): string {
  return [...names].join(', ') || 'none';
}

/**
 * Checks a whole script against the distribution's component manifests: its
 * types, ids, entries and values, `@id` references, and the names expressions
 * read, including the keys of `config`.
 */
export class Validator {
  private readonly topLevel: TypeTable;

  /** @param rootType The type of a script's root block (DSL-072). */
  constructor(
    manifests: readonly Manifest[],
    private readonly engines: ExpressionEngines,
    private readonly rootType: string,
  ) {
    this.topLevel = Object.assign(
      {},
      ...manifests.map((manifest) => linkManifest(manifest).types),
    ) as TypeTable;
  }

  /** @param root The root block, with its imports already spliced in. */
  validate(root: Node): Diagnostic[] {
    return new Validation(
      this.topLevel,
      this.engines,
      this.rootType,
      root,
    ).run();
  }
}

// The state of validating one script.
class Validation {
  private readonly diagnostics: Diagnostic[] = [];
  private readonly definitions = new Map<string, Definition>();
  private readonly rootPlace: Place;
  private readonly rootTypeFound: ManifestType | undefined;
  private config: Node | undefined;
  private configKeys: readonly string[] = [];

  constructor(
    topLevel: TypeTable,
    private readonly engines: ExpressionEngines,
    private readonly rootType: string,
    private readonly root: Node,
  ) {
    const type =
      root.name === rootType ? findType([topLevel], root.name) : undefined;
    this.rootTypeFound = type;
    this.rootPlace = {
      types: [type?.types ?? {}, topLevel],
      scope: [],
      timing: undefined,
      placeholders: false,
      configKeys: [],
      data: false,
      unresolved: type === undefined,
    };
  }

  private get rootSchema(): ManifestSchema | undefined {
    return this.rootTypeFound?.schema;
  }

  run(): Diagnostic[] {
    this.collectDefinitions();
    this.findConfig();
    if (this.rootTypeFound === undefined) {
      this.report(
        'DSL_UNKNOWN_TYPE',
        `The root block must be ${this.rootType}, not ${this.root.name}`,
        this.root.location,
      );
    } else {
      this.checkId(this.root, this.rootTypeFound);
    }
    this.visitBlock(this.root, this.rootSchema, {
      ...this.rootPlace,
      configKeys: this.configKeys,
    });
    return this.diagnostics;
  }

  private report(
    code: DiagnosticCode,
    message: string,
    location: SourceLocation | null,
    severity: DiagnosticSeverity = 'error',
  ): void {
    this.diagnostics.push(new Diagnostic(severity, code, message, location));
  }

  // Only definitions directly in the root's collections can be referenced
  // (DSL-062), so they are collected before any reference is checked.
  private collectDefinitions(): void {
    for (const collection of this.root.children) {
      if (collection.kind !== NodeKind.Collection) continue;
      const items = propertyOf(this.rootSchema, collection.name)?.items;
      for (const member of collection.children) {
        if (member.id === null) continue;
        if (this.definitions.has(member.id)) {
          this.reportDuplicateId(member.id, member.location);
          continue;
        }
        const type = selectorsOf(items)
          ? findType(this.rootPlace.types, member.name)
          : undefined;
        this.definitions.set(member.id, { node: member, kind: type?.kind });
      }
    }
  }

  // The project's Config is the root's child of kind `config`, whichever name
  // the manifests give it.
  private findConfig(): void {
    this.config = this.root.children.find(
      (child) =>
        child.kind === NodeKind.Instance &&
        selectorsOf(propertyOf(this.rootSchema, child.name)) !== undefined &&
        findType(this.rootPlace.types, child.name)?.kind === 'config',
    );
    this.configKeys = this.config?.attributes.map(({ name }) => name) ?? [];
  }

  private visitBlock(
    node: Node,
    schema: ManifestSchema | undefined,
    place: Place,
  ): void {
    this.checkNames(node);
    // Ids directly in the root's collections are checked project-wide instead.
    if (node !== this.root) this.checkSiblingIds(node.children);
    if (!place.unresolved && schema !== undefined) {
      this.checkRequired(node, schema);
      this.checkKeysOf(node, schema);
    }
    node.attributes.forEach((attribute, index) => {
      const { name, value, location } = attribute;
      const { property, inner } = this.enterEntry(
        name,
        'attribute',
        node.name,
        location,
        schema,
        place,
      );
      // Config is evaluated top to bottom: only keys above this one exist yet.
      this.visitValue(
        value,
        property,
        node === this.config
          ? { ...inner, configKeys: this.configKeys.slice(0, index) }
          : inner,
        name,
        location,
      );
    });
    for (const child of node.children) {
      this.visitEntry(child, node, schema, place);
    }
  }

  private visitEntry(
    child: Node,
    parent: Node,
    schema: ManifestSchema | undefined,
    place: Place,
  ): void {
    const isCollection = child.kind === NodeKind.Collection;
    const { property, inner } = this.enterEntry(
      child.name,
      isCollection ? 'collection' : 'block',
      parent.name,
      child.location,
      schema,
      place,
    );
    if (!isCollection) {
      this.visitChild(child, property, inner);
      return;
    }
    if (parent !== this.root) this.checkSiblingIds(child.children);
    if (!inner.unresolved) this.checkItemCount(child, property);
    const items = property?.items;
    const memberPlace = enter(inner, items);
    for (const member of child.children) {
      this.visitChild(member, items, memberPlace);
    }
  }

  // Finds what the manifest says about an entry of a block, and reports an
  // entry it does not declare or that is written in the wrong form.
  private enterEntry(
    name: string,
    form: Form,
    owner: string,
    location: SourceLocation | null,
    schema: ManifestSchema | undefined,
    place: Place,
  ): { property: ManifestSchema | undefined; inner: Place } {
    if (place.unresolved) return { property: undefined, inner: place };
    const unresolved = { ...place, unresolved: true };
    if (place.data && form !== 'attribute') {
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${owner} holds only attributes, so it cannot contain ${written(form, name)}`,
        location,
      );
      return { property: undefined, inner: unresolved };
    }
    if (schema === undefined) {
      return {
        property: undefined,
        inner: form === 'attribute' ? place : unresolved,
      };
    }
    if (!isDeclared(schema, name)) {
      const available = Object.keys(schema.properties ?? {});
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${owner} has no '${name}'. Available: ${listOf(available)}`,
        location,
      );
      return { property: undefined, inner: unresolved };
    }
    const property = propertyOf(schema, name);
    if (property === undefined) {
      return {
        property,
        inner: form === 'attribute' ? place : unresolved,
      };
    }
    const expected = formOf(name, property);
    if (expected !== form) {
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `'${name}' must be written as ${written(expected, name)}`,
        location,
      );
      return { property: undefined, inner: unresolved };
    }
    return { property, inner: enter(place, property) };
  }

  // A component block is described by its own type; a data child, by the
  // schema of the property it fills.
  private visitChild(
    node: Node,
    property: ManifestSchema | undefined,
    place: Place,
  ): void {
    if (place.unresolved) {
      this.visitBlock(node, undefined, place);
      return;
    }
    const selectors = selectorsOf(property);
    if (selectors === undefined) {
      if (node.id !== null) {
        this.report(
          'DSL_ID_REQUIRED',
          `${node.name} does not take an id`,
          node.location,
        );
      }
      this.visitBlock(node, property, { ...place, data: true });
      return;
    }
    const type = this.resolveType(node, selectors, place);
    if (type === undefined) {
      this.visitBlock(node, undefined, { ...place, unresolved: true });
      return;
    }
    this.checkId(node, type);
    this.visitBlock(node, type.schema, {
      ...place,
      types: [type.types ?? {}, ...place.types],
      data: false,
    });
  }

  private resolveType(
    node: Node,
    selectors: readonly ComponentSelector[],
    place: Place,
  ): ManifestType | undefined {
    const type = findType(place.types, node.name);
    if (type !== undefined && isAccepted(selectors, node.name, type)) {
      return type;
    }
    const accepted = listOf(this.acceptedTypes(selectors, place));
    if (type === undefined) {
      this.report(
        'DSL_UNKNOWN_TYPE',
        `Unknown type '${node.name}'. Accepted here: ${accepted}`,
        node.location,
      );
    } else {
      this.report(
        'DSL_TYPE_NOT_ACCEPTED',
        `${node.name} is not accepted here. Accepted here: ${accepted}`,
        node.location,
      );
    }
    return undefined;
  }

  // The names a block could use here, without those hidden by a nearer type.
  private acceptedTypes(
    selectors: readonly ComponentSelector[],
    place: Place,
  ): Set<string> {
    const seen = new Set<string>();
    const accepted = new Set<string>();
    for (const table of place.types) {
      for (const [name, type] of Object.entries(table)) {
        if (seen.has(name)) continue;
        seen.add(name);
        if (isAccepted(selectors, name, type)) accepted.add(name);
      }
    }
    return accepted;
  }

  private checkId(node: Node, type: ManifestType): void {
    if (type.id === 'required' && node.id === null) {
      this.report(
        'DSL_ID_REQUIRED',
        `${node.name} needs an id, as in ${node.name}(my-id) { ... }`,
        node.location,
      );
    } else if (type.id === 'none' && node.id !== null) {
      this.report(
        'DSL_ID_REQUIRED',
        `${node.name} does not take an id`,
        node.location,
      );
    }
  }

  private checkNames(node: Node): void {
    const entries = [...node.attributes, ...node.children];
    this.checkDuplicates(entries, node.name);
  }

  private checkDuplicates(
    entries: readonly (Attribute | Node)[],
    owner: string,
  ): void {
    const seen = new Set<string>();
    for (const { name, location } of entries) {
      if (seen.has(name)) {
        this.report(
          'DSL_DUPLICATE_NAME',
          `'${name}' appears more than once in ${owner}`,
          location,
        );
      }
      seen.add(name);
    }
  }

  private checkRequired(node: Node, schema: ManifestSchema): void {
    const present = new Set(
      [...node.attributes, ...node.children].map(({ name }) => name),
    );
    for (const name of schema.required ?? []) {
      if (present.has(name)) continue;
      this.report(
        'DSL_MISSING_REQUIRED',
        `${node.name} is missing '${name}'`,
        node.location,
      );
    }
  }

  private checkItemCount(
    collection: Node,
    property: ManifestSchema | undefined,
  ): void {
    const { name, location, children } = collection;
    const { minItems, maxItems } = property ?? {};
    if (minItems !== undefined && children.length < minItems) {
      this.report(
        'DSL_INVALID_VALUE',
        `'${name}' needs at least ${minItems} ${minItems === 1 ? 'entry' : 'entries'}`,
        location,
      );
    }
    if (maxItems !== undefined && children.length > maxItems) {
      this.report(
        'DSL_INVALID_VALUE',
        `'${name}' can have at most ${maxItems} ${maxItems === 1 ? 'entry' : 'entries'}`,
        location,
      );
    }
  }

  // An object can be tied to a collection of the definition another attribute
  // refers to, such as a handler's params to its workflow's Params (DSL-063).
  private checkKeysOf(node: Node, schema: ManifestSchema): void {
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      const keysOf = property['x-tessere']?.keysOf;
      if (keysOf === undefined) continue;
      const attributes = new Map(
        node.attributes.map((attribute) => [attribute.name, attribute]),
      );
      const reference = attributes.get(keysOf.reference)?.value;
      if (!(reference instanceof IdReference)) continue;
      const definition = this.definitions.get(reference.id);
      if (definition === undefined) continue;
      const attribute = attributes.get(name);
      if (
        attribute !== undefined &&
        !(attribute.value instanceof ObjectValue)
      ) {
        continue;
      }
      const given =
        attribute?.value instanceof ObjectValue ? attribute.value.entries : [];
      const members =
        definition.node.children.find(
          (child) =>
            child.kind === NodeKind.Collection &&
            child.name === keysOf.collection,
        )?.children ?? [];
      this.compareKeys(
        given,
        members,
        `${keysOf.collection} of @${reference.id}`,
        attribute?.location ?? node.location,
      );
    }
  }

  private compareKeys(
    given: readonly Attribute[],
    members: readonly Node[],
    source: string,
    location: SourceLocation | null,
  ): void {
    const ids = members.flatMap(({ id }) => (id === null ? [] : [id]));
    for (const { name, location: keyLocation } of given) {
      if (ids.includes(name)) continue;
      this.report(
        'DSL_INVALID_VALUE',
        `'${name}' is not one of the ${source}. Available: ${listOf(ids)}`,
        keyLocation ?? location,
      );
    }
    const keys = new Set(given.map(({ name }) => name));
    for (const member of members) {
      if (member.id === null || keys.has(member.id)) continue;
      const attributes = new Map(
        member.attributes.map(({ name, value }) => [name, value]),
      );
      if (attributes.get('required') === 'false' || attributes.has('default')) {
        continue;
      }
      this.report(
        'DSL_MISSING_REQUIRED',
        `'${member.id}' is required by the ${source}`,
        location,
      );
    }
  }

  private checkSiblingIds(blocks: readonly Node[]): void {
    const seen = new Set<string>();
    for (const { id, location } of blocks) {
      if (id === null) continue;
      if (seen.has(id)) this.reportDuplicateId(id, location);
      seen.add(id);
    }
  }

  private reportDuplicateId(id: string, location: SourceLocation | null): void {
    this.report(
      'DSL_DUPLICATE_ID',
      `The id '${id}' is already used by another definition`,
      location,
    );
  }

  private visitValue(
    value: AttributeValue,
    schema: ManifestSchema | undefined,
    place: Place,
    path: string,
    location: SourceLocation | null,
  ): void {
    if (value instanceof Expression) {
      if (this.isExpressionAllowed(place, path, value.location)) {
        this.checkExpression(value, place);
      }
    } else if (value instanceof Template) {
      this.checkSchema(value, schema, place, path, location);
      if (this.isExpressionAllowed(place, path, location)) {
        for (const part of value.parts) {
          if (part instanceof Expression) this.checkExpression(part, place);
        }
      }
    } else if (value instanceof IdReference) {
      this.checkReference(value, schema, place, path);
    } else if (
      value instanceof EnvPlaceholder ||
      value instanceof SecretPlaceholder
    ) {
      this.checkPlaceholder(place, path, location);
    } else if (
      !place.unresolved &&
      schema?.['x-tessere']?.reference !== undefined
    ) {
      this.report(
        'DSL_INVALID_VALUE',
        `'${path}' must be a reference, as in @my-id`,
        location,
      );
    } else {
      this.checkSchema(value, schema, place, path, location);
      this.visitNested(value, schema, place, path, location);
    }
  }

  private visitNested(
    value: AttributeValue,
    schema: ManifestSchema | undefined,
    place: Place,
    path: string,
    location: SourceLocation | null,
  ): void {
    if (value instanceof ListValue) {
      const items = schema?.items;
      value.items.forEach((item, index) => {
        const itemPath = `${path}[${index}]`;
        this.visitValue(item, items, enter(place, items), itemPath, location);
      });
    } else if (value instanceof ObjectValue) {
      this.checkDuplicates(value.entries, `'${path}'`);
      if (!place.unresolved && schema !== undefined) {
        this.checkObjectKeys(value, schema, path, location);
      }
      for (const entry of value.entries) {
        const property = propertyOf(schema, entry.name);
        const inner = enter(place, property);
        this.visitValue(
          entry.value,
          property,
          inner,
          `${path}.${entry.name}`,
          entry.location ?? location,
        );
      }
    }
  }

  private checkObjectKeys(
    value: ObjectValue,
    schema: ManifestSchema,
    path: string,
    location: SourceLocation | null,
  ): void {
    const keys = new Set(value.entries.map(({ name }) => name));
    for (const required of schema.required ?? []) {
      if (keys.has(required)) continue;
      this.report(
        'DSL_MISSING_REQUIRED',
        `'${path}' is missing '${required}'`,
        location,
      );
    }
    for (const entry of value.entries) {
      if (isDeclared(schema, entry.name)) continue;
      const available = Object.keys(schema.properties ?? {});
      this.report(
        'DSL_INVALID_VALUE',
        `'${path}' has no '${entry.name}'. Available: ${listOf(available)}`,
        entry.location ?? location,
      );
    }
  }

  private checkSchema(
    value: AttributeValue,
    schema: ManifestSchema | undefined,
    place: Place,
    path: string,
    location: SourceLocation | null,
  ): void {
    if (place.unresolved || schema === undefined) return;
    const problem = valueProblem(value, schema);
    if (problem !== null) {
      this.report('DSL_INVALID_VALUE', `'${path}' ${problem}`, location);
    }
  }

  private isExpressionAllowed(
    place: Place,
    path: string,
    location: SourceLocation | null,
  ): boolean {
    if (place.unresolved || place.timing !== undefined) return true;
    this.report(
      'DSL_NOT_ALLOWED',
      `An expression is not allowed in '${path}'`,
      location,
    );
    return false;
  }

  private checkPlaceholder(
    place: Place,
    path: string,
    location: SourceLocation | null,
  ): void {
    if (place.unresolved || place.placeholders) return;
    this.report(
      'DSL_NOT_ALLOWED',
      `A placeholder is not allowed in '${path}'. Set it in Config and read it with {{ config.name }}`,
      location,
    );
  }

  private checkReference(
    reference: IdReference,
    schema: ManifestSchema | undefined,
    place: Place,
    path: string,
  ): void {
    const expected = schema?.['x-tessere']?.reference;
    if (!place.unresolved && expected === undefined) {
      this.report(
        'DSL_NOT_ALLOWED',
        `A reference is not allowed in '${path}'`,
        reference.location,
      );
      return;
    }
    const definition = this.definitions.get(reference.id);
    if (definition === undefined) {
      const candidates = [...this.definitions]
        .filter(([, { kind }]) => expected === undefined || kind === expected)
        .map(([id]) => id);
      this.report(
        'DSL_UNRESOLVED_REFERENCE',
        `Nothing is defined with the id '${reference.id}'. Available: ${listOf(candidates)}`,
        reference.location,
      );
    } else if (
      expected !== undefined &&
      definition.kind !== undefined &&
      definition.kind !== expected
    ) {
      this.report(
        'DSL_UNRESOLVED_REFERENCE',
        `'@${reference.id}' is a ${definition.kind}, but a ${expected} is expected here`,
        reference.location,
      );
    }
  }

  private checkExpression(expression: Expression, place: Place): void {
    const { location } = expression;
    const name = expression.engine ?? this.engines.default;
    const engine = Object.hasOwn(this.engines.engines, name)
      ? this.engines.engines[name]
      : undefined;
    if (engine === undefined) {
      const available = listOf(Object.keys(this.engines.engines));
      this.report(
        'DSL_INVALID_EXPRESSION',
        `Unknown expression engine '${name}'. Available: ${available}`,
        location,
      );
      return;
    }

    const { errors, warnings, reads, deterministic } = engine.check(
      expression.source,
    );
    for (const { message } of errors) {
      this.report(
        'DSL_INVALID_EXPRESSION',
        `Invalid expression: ${message}`,
        location,
      );
    }
    for (const { message } of warnings) {
      this.report('DSL_EXPRESSION_WARNING', message, location, 'warning');
    }

    if (
      !place.unresolved &&
      !deterministic &&
      place.timing !== 'instantiation'
    ) {
      this.report(
        'DSL_NOT_ALLOWED',
        'This expression can give a different value on every run, as util.uuid() does. It can only be used where an expression runs once, such as in Config',
        location,
      );
    }

    const names = new Set<string>();
    const keys = new Set<string>();
    for (const read of reads) {
      const [root = '', key] = read.split('.');
      if (root !== CONFIG) names.add(root);
      else if (key !== undefined) keys.add(key);
    }
    if (!place.unresolved) this.checkNamesInScope(names, place, location);
    for (const key of keys) {
      this.checkConfigKey(key, place, location);
    }
  }

  private checkNamesInScope(
    names: ReadonlySet<string>,
    place: Place,
    location: SourceLocation | null,
  ): void {
    // Expressions evaluated at instantiation run before any event exists, so
    // only `config` is available to them (DSL-092).
    const scope =
      place.timing === 'instantiation' ? [] : [...new Set(place.scope)];
    for (const unknown of names) {
      if (scope.includes(unknown)) continue;
      this.report(
        'DSL_UNKNOWN_NAME',
        `The name '${unknown}' is not available here. Available: ${listOf([CONFIG, ...scope])}`,
        location,
      );
    }
  }

  private checkConfigKey(
    key: string,
    place: Place,
    location: SourceLocation | null,
  ): void {
    if (place.configKeys.includes(key)) return;
    this.report(
      'DSL_UNKNOWN_CONFIG_KEY',
      this.configKeys.includes(key)
        ? `'config.${key}' is read before it is defined: move it above this entry in Config`
        : `'config.${key}' is not defined in Config. Defined: ${listOf(this.configKeys)}`,
      location,
    );
  }
}
