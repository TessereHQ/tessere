import { dirname, isAbsolute, normalize, resolve, sep } from 'node:path';
import {
  matchesEvent,
  readsCredentialHeader,
  readsCredentials,
  readsRedactedQueryParameter,
  SERVICE_MODEL_VALUE_KEY,
} from '@tessere/core';
import type { ExpressionEngines, Schema, SchemaFormats } from '@tessere/core';
import { checkValue, hasDefault, hasSensitive, keyPath, readsSensitive, typeNoun } from '@tessere/schema';
import {
  breaksDependency,
  dependenciesOf,
  fieldSchemaOf,
  linkManifests,
  partialSchema,
  propertyOf,
  selectorsOf,
  TELEMETRY,
} from '@tessere/manifest';
import type {
  ComponentSelector,
  Manifest,
  ManifestSchema,
  ManifestType,
  SchemaField,
  SchemaOptions,
  TypeTable,
} from '@tessere/manifest';
import {
  EnvPlaceholder,
  FilePlaceholder,
  Expression,
  IdReference,
  ListValue,
  NodeKind,
  ObjectValue,
  SecretPlaceholder,
  Template,
} from './Node';
import type { Attribute, AttributeValue, Node, Position, SourceLocation } from './Node';
import { decodeDataUrl, isDataUrl } from './DataUrl';
import { isInside } from './Files';
import {
  aliasCandidates,
  collectDefinitions,
  findAliasTarget,
  findType,
  isAccepted,
  isReferenceRule,
  nearestTarget,
  scriptDefinitionOf,
} from './Definitions';
import type { Definition, ScriptDefinition } from './Definitions';
import { shadowedValues, unreachedBlocks } from './FirstMatch';
import type { Contender, FirstMatchOptions } from './FirstMatch';
import { groupInline, inlineCollections, isInline } from './Inline';
import { manifestFormats, readSchema } from './Schemas';
import { shapeTree } from './Shapes';
import type { NamedSchemas } from './Schemas';
import { SchemaValidation } from './SchemaValidation';
import { plainValue, unquote, valueProblem } from './Values';
import {
  acceptedTypes,
  enter,
  eventNamesOf,
  formOf,
  idTakenBy,
  isDeclared,
  membersOf,
  placeOf,
  takes,
  written,
} from './Context';
import type { Form, Place } from './Context';
import { Diagnostic } from './Diagnostics';
import type { Fix } from './Diagnostics';
import { INDENT } from './Parser';
import { closest } from './Suggestions';
import { engineOf, locationIn, unknownEngine } from './Expressions';
import type { DiagnosticCode, DiagnosticSeverity } from './Diagnostics';

const CONFIG = 'config';

// What a script's Config reads as `process` in a distribution that gives none
// (CORE-045): an object without properties.
const NO_PROCESS: Schema = { type: 'object', properties: [] };

// What a collection says about each block it holds: that it needs an id
// (DSL-109), or that it takes none, and the block that holds the collection,
// which a block that gives one is told about.
type Member = { idRequired: boolean; idRefused?: string | undefined };

// A collection whose manifest says `uniqueIds` (CORE-018): the types its
// items accept, and the ids of the blocks of those types found inside it.
type UniqueIds = { selectors: readonly ComponentSelector[]; seen: Set<string> };

// A block being visited, with the types its own entries resolve against.
// A block enclosing the one being visited, with the type tables of its body
// and the schema of its type, which says which of its collections require
// ids (DSL-109). A schema block has no schema here.
type Ancestor = { node: Node; types: readonly TypeTable[]; schema?: ManifestSchema | undefined };

// What holds a block in the text of a script, one level up: the block, or the
// collection under whose name it is written, with whether it takes an entry.
type Container = { node: Node; takes: (name: string, form: Form) => boolean };

// A block, for a message: its type and id, as written.
function blockLabel(node: Node): string {
  if (node.id === null) {
    return node.name;
  }
  return `${node.name}(${node.reference ? '@' : ''}${node.id})`;
}

/**
 * What is wrong with the path of a `%file(...)%`, or undefined. A data URL
 * must decode (DSL-124). A path must be relative to the script that holds
 * it, `from`, and stay inside the project root (DSL-123). Without both, it
 * must stay inside the directory of the script.
 */
export function filePathProblem(path: string, from?: string | null, root?: string): string | undefined {
  if (isDataUrl(path)) {
    try {
      decodeDataUrl(path);
      return undefined;
    } catch (error) {
      return `a data URL that is not valid: ${(error as Error).message}`;
    }
  }
  if (path === '' || isAbsolute(path) || /^[a-zA-Z]:/.test(path)) {
    return `'${path}', which is not a path relative to the script`;
  }
  if (from !== undefined && from !== null && root !== undefined) {
    return isInside(resolve(dirname(from), path), root) ? undefined : `'${path}', which is outside the project root`;
  }
  const normal = normalize(path);
  if (normal === '..' || normal.startsWith(`..${sep}`) || normal.startsWith('../')) {
    return `'${path}', which is outside the directory of the script`;
  }
  return undefined;
}

// The attributes whose values a type's events take as their level or message
// (CORE-039), which must be known when the script is validated: all but a
// message that is a run-time value, which the component evaluates each time
// it emits the event.
function eventAttributesOf(type: ManifestType): Set<string> {
  const names = new Set<string>();
  for (const { level, message } of Object.values(type.events ?? {})) {
    if (typeof level === 'object') {
      names.add(level.attribute);
    }
    if (
      typeof message === 'object' &&
      propertyOf(type.schema, message.attribute)?.['x-tessere']?.expression !== 'runtime'
    ) {
      names.add(message.attribute);
    }
  }
  return names;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function listOf(names: Iterable<string>): string {
  return [...names].join(', ') || 'none';
}

// Names, and whether they hold a value: `params holds`, `params, Result hold`.
function holdsText(names: readonly string[]): string {
  return `${listOf(names)} ${names.length === 1 ? 'holds' : 'hold'}`;
}

// The groups of entries, or keys, of which a block, or an object, gives at
// most one, and of `exactlyOne` exactly one, each checked on its own, so
// that a schema with both, such as the Redis connector's request, has both
// checked (DSL-112): its `exactlyOne`, its `atMostOne`, and the groups that
// `partialSchema` keeps of a schema with both, `atMostOneGroups`.
function exclusiveGroups(options: SchemaOptions | undefined): { names: readonly string[]; required: boolean }[] {
  const groups = options?.exactlyOne === undefined ? [] : [{ names: options.exactlyOne, required: true }];
  for (const names of [options?.atMostOne, ...(options?.atMostOneGroups ?? [])]) {
    if (names !== undefined) {
      groups.push({ names, required: false });
    }
  }
  return groups;
}

// Values as a diagnostic lists them, as JSON: `"a"`, `"a" or "b"`, `"a", "b" or "c"`.
function either(values: readonly unknown[]): string {
  const shown = values.map((value) => JSON.stringify(value));
  return shown.length <= 1 ? shown.join('') : `${shown.slice(0, -1).join(', ')} or ${shown.at(-1) ?? ''}`;
}

// The entries a block, or an object written as a literal, gives, by name:
// where each is written, and an attribute's value.
type Given = ReadonlyMap<string, { location: SourceLocation | null; value?: AttributeValue }>;

// Whether a block gives, in place of an entry it leaves out, another of the
// entries of which it gives exactly one, or at most one, such as a mock
// call's error in place of its result.
function givenInstead(node: Node, schema: ManifestSchema, name: string): boolean {
  const present = new Set([...node.attributes, ...node.children].map((entry) => entry.name));
  return exclusiveGroups(schema['x-tessere']).some(
    ({ names }) => names.includes(name) && names.some((other) => other !== name && present.has(other)),
  );
}

export type ValidateOptions = {
  /** The directory that the paths of files may not leave (DSL-123). */
  projectRoot?: string;
};

// Where the id of an `@id` reference is written, without its `@`.
// The types a value of a block's Telemetry can give that the DSL tells apart (DSL-140).
type TracedType = 'string' | 'number' | 'boolean';

function typeWord(type: TracedType): string {
  return type === 'string' ? 'text' : `a ${type}`;
}

// A place in a script, as diagnostics name it: file:line:column, from 1.
function placeIn({ file, line, column }: SourceLocation): string {
  return `${file ?? '<script>'}:${line + 1}:${column + 1}`;
}

function idIn(location: SourceLocation | null): SourceLocation | null {
  return location === null ? null : { ...location, column: location.column + 1 };
}

/**
 * Checks a whole script against the distribution's component manifests: its
 * types, ids, entries and values, `@id` references, and the names expressions
 * read, including the keys of `config`.
 */
export class Validator {
  private readonly topLevel: TypeTable;
  private readonly formats: SchemaFormats;
  private readonly prepared = new WeakSet<Node>();

  /**
   * @param rootType The type of a script's root block (DSL-072).
   * @param process The shape of what the distribution gives as `process`
   *   (CORE-045). Undefined for a distribution that gives none, whose
   *   `process` has no properties.
   */
  constructor(
    manifests: readonly Manifest[],
    private readonly engines: ExpressionEngines,
    private readonly rootType: string,
    private readonly process: Schema = NO_PROCESS,
  ) {
    this.topLevel = linkManifests(manifests);
    this.formats = manifestFormats(manifests);
  }

  /**
   * @param root The root block, with its imports already spliced in.
   * @param options.projectRoot The directory that the paths of files may not
   *   leave (DSL-123). Without it, each path must stay inside the directory of
   *   the script that holds it.
   */
  validate(root: Node, options: ValidateOptions = {}): Diagnostic[] {
    this.prepare(root);
    return new Validation(
      this.topLevel,
      this.engines,
      this.rootType,
      this.formats,
      root,
      options.projectRoot,
      this.process,
    ).run();
  }

  /**
   * The definitions of a script that its references can refer to: the
   * blocks with ids directly in its root block's collections (DSL-062),
   * each with its type's kind, the first of each id.
   *
   * @param root The root block, with its imports already spliced in.
   */
  definitions(root: Node): ScriptDefinition[] {
    this.prepare(root);
    const type = root.name === this.rootType ? findType([this.topLevel], root.name) : undefined;
    if (type === undefined) {
      return [];
    }
    const { definitions } = collectDefinitions(root, type.schema, [type.types ?? {}, this.topLevel]);
    return [...definitions].map(([id, definition]) => scriptDefinitionOf(id, definition));
  }

  // Reads the blocks written under a collection's name as the collection,
  // and the blocks of inline collections into theirs, once per tree.
  private prepare(root: Node): void {
    if (root.name === this.rootType && !this.prepared.has(root)) {
      shapeTree(root, this.topLevel);
      groupInline(root, this.topLevel);
      this.prepared.add(root);
    }
  }
}

// The state of validating one script.
class Validation {
  private readonly diagnostics: Diagnostic[] = [];
  private readonly definitions = new Map<string, Definition>();
  // The references of each definition in the root's collections to others, by
  // their ids, with where the first of each is written, to find cycles.
  private readonly edges = new Map<string, Map<string, SourceLocation | null>>();
  // The blocks enclosing the one being visited, the root first, so that an
  // alias can find the definition it stands for (DSL-108).
  private readonly ancestors: Ancestor[] = [];
  // What holds each block being visited, one level up in the text, to tell
  // an author that an entry may be indented too deep (DSL-015).
  private readonly containers = new Map<Node, Container>();
  // The blocks reported for an id another block uses, each reported once.
  private readonly duplicates = new Set<Node>();
  // The collections being visited whose manifest says `uniqueIds`, outermost
  // first: the types each accepts, and the ids its blocks have used so far,
  // at any depth (WF-022).
  private readonly uniqueIds: UniqueIds[] = [];
  // The type each name of a Telemetry gives where it is first given, if the
  // DSL can tell, across the script (DSL-140).
  private readonly tracedTypes = new Map<string, { type: TracedType; location: SourceLocation | null }>();
  private readonly rootPlace: Place;
  private readonly rootTypeFound: ManifestType | undefined;
  private config: Node | undefined;
  private configKeys: readonly string[] = [];
  // The names of the events every type declares, nested types included.
  private readonly eventNames: ReadonlySet<string>;
  // Checks the blocks written in the schema language (DSL-115).
  private readonly schemas: SchemaValidation<Place>;
  // The service's named schemas, by id (DSL-120).
  private readonly named: NamedSchemas = (id) => {
    const definition = this.definitions.get(id);
    return definition?.kind === 'schema' ? definition.node : undefined;
  };

  constructor(
    topLevel: TypeTable,
    private readonly engines: ExpressionEngines,
    private readonly rootType: string,
    private readonly formats: SchemaFormats,
    private readonly root: Node,
    private readonly projectRoot: string | undefined,
    process: Schema,
  ) {
    this.schemas = new SchemaValidation<Place>({
      report: (code, message, location, severity) => {
        this.report(code, message, location, severity);
      },
      formats,
      named: this.named,
      checkReference: (reference) => {
        this.checkTarget(reference.id, 'schema', reference.location, idIn(reference.location));
      },
      visitDeclared: (name, value, property, place, location) => {
        this.visitValue(value, property, enter(place, property), name, location);
      },
    });
    const type = root.name === rootType ? findType([topLevel], root.name) : undefined;
    this.rootTypeFound = type;
    this.eventNames = eventNamesOf(topLevel);
    this.rootPlace = placeOf(type, topLevel, new Map([['process', process]]));
  }

  private get rootSchema(): ManifestSchema | undefined {
    return this.rootTypeFound?.schema;
  }

  run(): Diagnostic[] {
    // Without its type, nothing the root holds can be checked: each problem
    // found in it would follow from this one, so it is the only one (DSL-072).
    if (this.rootTypeFound === undefined) {
      this.report(
        'DSL_UNKNOWN_TYPE',
        `The root block must be ${this.rootType}, not ${this.root.name}`,
        this.root.location,
      );
      return this.diagnostics;
    }
    this.collectDefinitions();
    this.findConfig();
    this.checkId(this.root, this.rootTypeFound);
    this.visitBlock(
      this.root,
      this.rootSchema,
      { ...this.rootPlace, configKeys: this.configKeys },
      eventAttributesOf(this.rootTypeFound),
    );
    this.checkCycles();
    return this.diagnostics;
  }

  private report(
    code: DiagnosticCode,
    message: string,
    location: SourceLocation | null,
    severity: DiagnosticSeverity = 'error',
    fixes: readonly Fix[] = [],
  ): void {
    this.diagnostics.push(new Diagnostic(severity, code, message, location, fixes));
  }

  // The fix that changes a name written at `at` to the candidate it was
  // probably meant to be, if one is close enough (DSL-015).
  private renameFix(written: string, candidates: Iterable<string>, at: SourceLocation | null): Fix[] {
    const name = closest(written, candidates);
    if (name === undefined || at === null) {
      return [];
    }
    const end = { line: at.line, column: at.column + written.length };
    return [{ title: `Change to '${name}'`, edits: [{ location: { ...at, end }, text: name }] }];
  }

  // The fix that indents an entry one level less, its lines from `from` to
  // `end`, for one that may be indented one level too deep (DSL-100).
  private outdentFix(from: SourceLocation | null, end: Position | null | undefined): Fix[] {
    if (from === null) {
      return [];
    }
    const last = end?.line ?? from.end?.line ?? from.line;
    const edits = Array.from({ length: last - from.line + 1 }, (_, index) => ({
      location: { ...from, line: from.line + index, column: 0, end: { line: from.line + index, column: INDENT } },
      text: '',
    }));
    return [{ title: 'Indent it one level less', edits }];
  }

  // Only definitions directly in the root's collections can be referenced
  // (DSL-062), so they are collected before any reference is checked.
  private collectDefinitions(): void {
    const { definitions, repeated } = collectDefinitions(this.root, this.rootSchema, this.rootPlace.types);
    for (const [id, definition] of definitions) {
      this.definitions.set(id, definition);
    }
    for (const node of repeated) {
      this.reportDuplicateBlock(node, node.id ?? '');
    }
  }

  // The service's Config is the root's child of kind `config`, whichever name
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

  /** @param fixed Attributes whose values must be known when validating. */
  private visitBlock(
    node: Node,
    schema: ManifestSchema | undefined,
    place: Place,
    fixed: ReadonlySet<string> = new Set(),
  ): void {
    this.ancestors.push({ node, types: place.types, schema });
    try {
      this.visitBody(node, schema, place, fixed);
    } finally {
      this.ancestors.pop();
    }
  }

  private visitBody(node: Node, schema: ManifestSchema | undefined, place: Place, fixed: ReadonlySet<string>): void {
    // The entries of this block are held by it, one level up from theirs.
    const container: Container = { node, takes: (name, form) => takes(schema, place, name, form) };
    for (const child of node.children) {
      if (child.kind === NodeKind.Instance) {
        this.containers.set(child, container);
      } else if (child.inline) {
        child.children.forEach((member) => this.containers.set(member, container));
      }
    }
    this.checkNames(node, place);
    // Ids directly in the root's collections are checked service-wide instead.
    if (node !== this.root) {
      this.checkSiblingIds(node.children);
    }
    if (!place.unresolved && schema !== undefined) {
      this.checkRequired(node, schema, place);
      this.checkReservedKeys([...node.attributes, ...node.children], schema, node.name, node.location);
      this.checkKeysOf(node, schema);
      this.checkMissingRequests(node, schema);
    }
    // A block's Telemetry, whose names are checked as those of an object
    // that has the option (DSL-140).
    const telemetry = !place.unresolved && schema?.['x-tessere']?.telemetry === true;
    node.attributes.forEach((attribute, index) => {
      const { name, value, location } = attribute;
      const entered =
        this.oldTraced(attribute, node, schema, place) ??
        this.enterEntry(name, 'attribute', node, location, schema, place, undefined, attribute.end);
      const { property, inner } = this.withRequest(entered, node);
      const at = fixed.has(name) ? { ...inner, fixed: true } : inner;
      if (telemetry) {
        this.checkTracedName(name, value, at, location);
      }
      // Config is evaluated top to bottom: only keys above this one exist yet.
      this.visitValue(
        value,
        property,
        node === this.config ? { ...at, configKeys: this.configKeys.slice(0, index) } : at,
        name,
        location,
        attribute.valueLocation,
      );
    });
    for (const child of node.children) {
      this.visitEntry(child, node, schema, place);
    }
  }

  // The `traced` that a block wrote before its type took Telemetry (DSL-141),
  // on a block whose type takes it and declares no `traced` of its own: an
  // unknown attribute, with what to write instead, and its fix. Undefined
  // for any other attribute, which is checked as any other.
  private oldTraced(
    attribute: Attribute,
    node: Node,
    schema: ManifestSchema | undefined,
    place: Place,
  ): { property: undefined; inner: Place } | undefined {
    const { name, value, location } = attribute;
    if (
      name !== 'traced' ||
      place.unresolved ||
      place.data ||
      schema?.properties === undefined ||
      Object.hasOwn(schema.properties, name) ||
      schema.properties[TELEMETRY]?.['x-tessere']?.telemetry !== true
    ) {
      return undefined;
    }
    if (value instanceof ListValue) {
      // A list named values of the session, which every span of the run now
      // holds: deleted, with its items.
      const last = attribute.end?.line ?? location?.line;
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${node.name} has no 'traced': its span no longer names the session's values, since every span of its run holds them all, as tessere.session.<name>. Remove it`,
        location,
        'error',
        location === null || last === undefined
          ? []
          : [
              {
                title: "Remove 'traced'",
                edits: [
                  {
                    location: { ...location, column: 0, end: { line: last + 1, column: 0 } },
                    text: '',
                  },
                ],
              },
            ],
      );
    } else {
      // A map is written with its values below its name (DSL-128), as a data
      // child is, so renaming its line is the whole fix.
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${node.name} has no 'traced': it is now written ${TELEMETRY}, a block of Tessere's, as Session is, with the same values below it`,
        location,
        'error',
        location === null || !(value instanceof ObjectValue)
          ? []
          : [
              {
                title: `Change to '${TELEMETRY}'`,
                edits: [
                  {
                    location: { ...location, end: { line: location.line, column: location.column + name.length } },
                    text: TELEMETRY,
                  },
                ],
              },
            ],
      );
    }
    return { property: undefined, inner: { ...place, unresolved: true } };
  }

  private visitEntry(child: Node, parent: Node, schema: ManifestSchema | undefined, place: Place): void {
    if (this.rejectNotation(child, parent, schema)) {
      return;
    }
    const isCollection = child.kind === NodeKind.Collection;
    const { property, inner } = this.enterEntry(
      child.name,
      isCollection ? 'collection' : 'block',
      parent,
      child.location,
      schema,
      place,
      child,
    );
    if (!isCollection) {
      this.visitChild(child, property, inner);
      return;
    }
    // A block written under a collection's name became the collection (DSL-043),
    // which has no id or attributes of its own.
    if (child.id !== null) {
      this.report('DSL_ID_REQUIRED', `${child.name} is a collection, which takes no id`, child.location);
    }
    for (const { name, location } of child.attributes) {
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${child.name} holds blocks only, so it can't have '${name}': write it in ${parent.name}`,
        location,
      );
    }
    if (parent !== this.root) {
      this.checkSiblingIds(child.children);
    }
    const items = property?.items;
    const memberPlace = enter(inner, items);
    if (!inner.unresolved) {
      this.checkItemCount(child, property, parent, inner);
      this.checkFirstMatch(child, property, memberPlace);
      this.checkMatchedValues(child, property);
    }
    const idRequired = items?.['x-tessere']?.id === 'required';
    const idRefused = items?.['x-tessere']?.noId === true ? parent.name : undefined;
    if (!child.inline) {
      const container: Container = {
        node: child,
        takes: (name, form) => form === 'block' && !inner.unresolved && membersOf(property, inner.types).has(name),
      };
      child.children.forEach((member) => this.containers.set(member, container));
    }
    // While its blocks are visited, the ids of those it accepts are counted
    // at any depth (checkUniqueId).
    const selectors = property?.['x-tessere']?.uniqueIds === true ? selectorsOf(items) : undefined;
    if (selectors !== undefined) {
      this.uniqueIds.push({ selectors, seen: new Set() });
    }
    try {
      for (const member of child.children) {
        if (!this.rejectNotation(member, child, items)) {
          this.visitChild(member, items, memberPlace, { idRequired, idRefused });
        }
      }
    } finally {
      if (selectors !== undefined) {
        this.uniqueIds.pop();
      }
    }
  }

  // A declaration, `name: type`, or a `-` item is the notation of a schema
  // (DSL-116), which only a schema block takes. One written elsewhere is
  // reported, with what is written there instead, and nothing more is
  // checked of it.
  private rejectNotation(node: Node, owner: Node, schema: ManifestSchema | undefined): boolean {
    if (node.item) {
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${owner.name} takes no - item: an item is written below the name of a list, or in a schema`,
        node.location,
      );
      return true;
    }
    if (node.declaration === undefined) {
      return false;
    }
    const named =
      /^[A-Z]/.test(node.name) && schema?.properties !== undefined && Object.hasOwn(schema.properties, node.name);
    this.report(
      'DSL_UNKNOWN_ATTRIBUTE',
      named
        ? `${node.name} takes no type after a colon: only a schema block, such as Params, does`
        : `'${node.name}:' declares a property, which only a schema block, such as Params, does: a value is written ${node.name} = ...`,
      node.location,
    );
    return true;
  }

  // Finds what the manifest says about an entry of a block, and reports an
  // entry it does not declare or that is written in the wrong form. `entry` is
  // the child block or collection, for the entries that are not attributes.
  private enterEntry(
    name: string,
    form: Form,
    node: Node,
    location: SourceLocation | null,
    schema: ManifestSchema | undefined,
    place: Place,
    entry?: Node,
    end: Position | null = entry?.end ?? null,
  ): { property: ManifestSchema | undefined; inner: Place } {
    const owner = node.name;
    if (place.unresolved) {
      return { property: undefined, inner: place };
    }
    const unresolved = { ...place, unresolved: true };
    if (place.data && form !== 'attribute') {
      const hint = this.tooDeep(name, form, node, location);
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${owner} holds only attributes, so it cannot contain the ${form === 'collection' ? 'collection' : 'block'} ${name}${hint}`,
        location,
        'error',
        hint === '' ? [] : this.outdentFix(location, end),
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
      const hint = this.tooDeep(name, form, node, location);
      if (form === 'block' && inlineCollections(schema).length > 0) {
        this.reportUnknownBlock(name, schema, place, location, hint, end);
        return { property: undefined, inner: unresolved };
      }
      const available = Object.entries(schema.properties ?? {}).flatMap(([each, property]) =>
        isInline(property) ? [] : [each],
      );
      // A name of the same form is what was meant: an attribute, or a block.
      const meant = available.filter((each) => (formOf(each, undefined) === 'attribute') === (form === 'attribute'));
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `${owner} has no '${name}'. Available: ${listOf(available)}${hint}`,
        location,
        'error',
        hint === '' ? this.renameFix(name, meant, location) : this.outdentFix(location, end),
      );
      return { property: undefined, inner: unresolved };
    }
    const property = propertyOf(schema, name);
    // An inline collection is written as the blocks it holds (DSL-126). Those
    // written under the collection's name are checked all the same.
    if (isInline(property) && entry?.inline !== true) {
      this.report(
        'DSL_UNKNOWN_ATTRIBUTE',
        `The blocks of ${name} are written directly in ${owner}, as ${this.exampleOf(name, property, place, entry)}, not under ${name}`,
        location,
      );
      if (form !== 'collection') {
        return { property: undefined, inner: unresolved };
      }
    }
    if (property === undefined) {
      return {
        property,
        inner: form === 'attribute' ? place : unresolved,
      };
    }
    const expected = formOf(name, property);
    if (expected !== form) {
      this.report('DSL_UNKNOWN_ATTRIBUTE', `'${name}' must be written as ${written(expected, name)}`, location);
      return { property: undefined, inner: unresolved };
    }
    return { property, inner: this.withShapes(enter(place, property), property, node) };
  }

  // A request, such as a ConnectorStep's `options`, is checked against the
  // `request` of the type of the definition its block refers to (CONN-008):
  // that schema, and its options, replace the property's. A request whose
  // definition or type is not known, or declares none, is left unchecked;
  // the reference's own error is reported where it is written.
  private withRequest(
    entered: { property: ManifestSchema | undefined; inner: Place },
    node: Node,
  ): { property: ManifestSchema | undefined; inner: Place } {
    const { property, inner } = entered;
    const schemaOf = property?.['x-tessere']?.schemaOf;
    if (schemaOf !== undefined && !inner.unresolved) {
      return this.withSchemaOf(entered, schemaOf);
    }
    const of = property?.['x-tessere']?.requestOf;
    if (of === undefined || inner.unresolved) {
      return entered;
    }
    const request = this.requestOf(node, of);
    if (request === undefined) {
      return { property: undefined, inner: { ...inner, unresolved: true, opaque: true } };
    }
    return { property: request, inner: enter(inner, request) };
  }

  // A value whose schema another type declares (`schemaOf`), such as the
  // request a test's mock of a connector expects: the schema of the type of
  // the definition the nearest block written Type(@id) refers to, every
  // property optional for a partial one. Unknown, it is left unchecked.
  private withSchemaOf(
    entered: { property: ManifestSchema | undefined; inner: Place },
    { field, partial }: { field: SchemaField; partial?: boolean },
  ): { property: ManifestSchema | undefined; inner: Place } {
    const id = nearestTarget(this.ancestors.map(({ node }) => node));
    const declared = fieldSchemaOf(id === undefined ? undefined : this.definitions.get(id)?.type, field);
    if (declared === undefined) {
      return { property: undefined, inner: { ...entered.inner, unresolved: true, opaque: true } };
    }
    const schema = partial === true ? partialSchema(declared) : declared;
    return { property: schema, inner: enter(entered.inner, schema) };
  }

  // The request schema of the type of the definition that a block's
  // attribute refers to, if it is known.
  private requestOf(node: Node, attribute: string): ManifestSchema | undefined {
    const reference = node.attributes.find(({ name }) => name === attribute)?.value;
    if (!(reference instanceof IdReference)) {
      return undefined;
    }
    return this.definitions.get(reference.id)?.type?.request;
  }

  // A request left out is an empty one, which must still give the entries
  // its schema requires.
  private checkMissingRequests(node: Node, schema: ManifestSchema): void {
    if (node.incomplete) {
      return;
    }
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      const of = property['x-tessere']?.requestOf;
      if (of === undefined || node.attributes.some((attribute) => attribute.name === name)) {
        continue;
      }
      const request = this.requestOf(node, of);
      if (request !== undefined) {
        this.checkObjectKeys(new ObjectValue([]), request, name, node.location);
      }
    }
  }

  // The names whose shape a schema block gives inside a block or a property
  // (DSL-094), such as a workflow's `params`, or the `workflow` a handler's
  // responders read; and what the checks of Telemetry know of them, with
  // the names and schema blocks around whose schemas mark a value sensitive
  // (DSL-140).
  private withShapes(place: Place, schema: ManifestSchema | undefined, node: Node): Place {
    const names = schema?.['x-tessere']?.schemas;
    if (names === undefined) {
      return place;
    }
    const entries = Object.entries(names);
    const shapes = new Map(place.shapes);
    const traceShapes = new Map(place.traceShapes);
    const around = new Set(place.sensitiveAround);
    // The block's own schema blocks that no name has, such as a workflow's
    // Result.
    const named = new Set(entries.filter(([, entry]) => entry.each === undefined).map(([, { child }]) => child));
    for (const block of node.children) {
      if (block.kind !== NodeKind.Instance || named.has(block.name)) {
        continue;
      }
      if (propertyOf(schema, block.name)?.['x-tessere']?.schema === undefined) {
        continue;
      }
      const own = readSchema(block, this.named, this.formats);
      if (own !== undefined && hasSensitive(own)) {
        around.add(block.name);
      }
    }
    for (const [name, { child, of, each, copies = false }] of entries) {
      if (each !== undefined) {
        const values = this.valuesOf(node, schema, each, child, place);
        for (const [id, value] of values) {
          if (hasSensitive(value)) {
            around.add(`${name}.${id}`);
          }
        }
        traceShapes.set(name, { each: values, copies });
        continue;
      }
      const shape = this.shapeOf(node, child, of);
      if (shape === undefined) {
        shapes.delete(name);
      } else {
        shapes.set(name, shape);
        if (hasSensitive(shape)) {
          around.add(name);
        }
      }
      traceShapes.set(name, { schema: shape, copies });
    }
    return { ...place, shapes, traceShapes, sensitiveAround: [...around] };
  }

  // The shape of the value of each block with an id that a collection of a
  // block holds, at any depth, such as each step's Result, by its id: the
  // schema block `child` of each block of a type the collection takes, for
  // those that give one.
  private valuesOf(
    node: Node,
    schema: ManifestSchema | undefined,
    each: string,
    child: string,
    place: Place,
  ): Map<string, Schema> {
    const values = new Map<string, Schema>();
    const selectors = selectorsOf(propertyOf(schema, each)?.items);
    const collection = node.children.find((block) => block.name === each);
    if (selectors === undefined || collection === undefined) {
      return values;
    }
    const visit = (block: Node): void => {
      if (block.kind === NodeKind.Instance && block.id !== null && !block.reference) {
        const type = findType(place.types, block.name);
        const own = block.children.find((entry) => entry.kind === NodeKind.Instance && entry.name === child);
        const shape =
          type === undefined || !isAccepted(selectors, block.name, type) || own === undefined
            ? undefined
            : readSchema(own, this.named, this.formats);
        if (shape !== undefined) {
          values.set(block.id, shape);
        }
      }
      for (const inner of block.children) {
        if (inner.name !== child) {
          visit(inner);
        }
      }
    };
    collection.children.forEach(visit);
    return values;
  }

  private shapeOf(node: Node, child: string, of: string | undefined): Schema | undefined {
    const block = node.children.find((each) => each.kind === NodeKind.Instance && each.name === child);
    if (block === undefined) {
      return undefined;
    }
    if (of === undefined) {
      return readSchema(block, this.named, this.formats);
    }
    const definition = block.reference && block.id !== null ? this.definitions.get(block.id) : undefined;
    const target = definition?.node.children.find((each) => each.kind === NodeKind.Instance && each.name === of);
    return target === undefined ? undefined : readSchema(target, this.named, this.formats);
  }

  // A component block is described by its own type; a data child, by the
  // schema of the property it fills. A block written `Type(@id)` is an alias
  // of another definition (DSL-106), unless its type's id is a reference
  // (DSL-107), in which case it is a block of its own.
  private visitChild(node: Node, property: ManifestSchema | undefined, place: Place, member?: Member): void {
    if (place.unresolved) {
      this.visitBlock(node, undefined, place);
      return;
    }
    const options = property?.['x-tessere']?.schema;
    if (property !== undefined && options !== undefined) {
      this.ancestors.push({ node, types: place.types });
      try {
        this.schemas.root(node, property, place, {
          rules: typeof options === 'object' && options.rules === true,
          optional: typeof options === 'object' && options.optional === true,
          named: member !== undefined,
        });
      } finally {
        this.ancestors.pop();
      }
      return;
    }
    const selectors = selectorsOf(property);
    if (selectors === undefined) {
      if (node.id !== null) {
        this.report('DSL_ID_REQUIRED', `${node.name} does not take an id`, node.location);
      }
      this.visitBlock(node, property, { ...place, data: true });
      return;
    }
    const type = this.resolveType(node, selectors, place);
    if (type === undefined) {
      this.visitBlock(node, undefined, { ...place, unresolved: true });
      return;
    }
    if (node.reference && !isReferenceRule(type.id)) {
      this.checkAlias(node, type, member);
      return;
    }
    this.checkId(node, type, member);
    this.checkUniqueId(node, type);
    if (member !== undefined) {
      this.checkShadowedId(node, type);
    }
    this.visitBlock(
      node,
      type.schema,
      this.withShapes({ ...place, types: [type.types ?? {}, ...place.types], data: false }, type.schema, node),
      eventAttributesOf(type),
    );
  }

  private resolveType(node: Node, selectors: readonly ComponentSelector[], place: Place): ManifestType | undefined {
    const type = findType(place.types, node.name);
    if (type !== undefined && isAccepted(selectors, node.name, type)) {
      return type;
    }
    const names = acceptedTypes(selectors, place.types);
    const accepted = listOf(names);
    const fixes = this.renameFix(node.name, names, node.location);
    if (type === undefined) {
      this.report(
        'DSL_UNKNOWN_TYPE',
        `Unknown type '${node.name}'. Accepted here: ${accepted}`,
        node.location,
        'error',
        fixes,
      );
    } else {
      this.report(
        'DSL_TYPE_NOT_ACCEPTED',
        `${node.name} is not accepted here. Accepted here: ${accepted}`,
        node.location,
        'error',
        fixes,
      );
    }
    return undefined;
  }

  // What a block's parentheses hold, against what its type takes there
  // (DSL-040, DSL-107, DSL-109). A block that lost an entry may have lost its
  // id too (DSL-101).
  private checkId(node: Node, type: ManifestType, member?: Member): void {
    // A block of a collection whose blocks take no id, such as the step of a
    // switch's case, whose value is the switch's.
    if (member?.idRefused !== undefined && !isReferenceRule(type.id)) {
      if (node.id !== null) {
        this.report(
          'DSL_ID_REQUIRED',
          `${node.name} takes no id in ${member.idRefused}: its value isn't stored under an id of its own`,
          node.location,
        );
      }
      return;
    }
    const taken = idTakenBy(type, member?.idRequired === true);
    switch (taken.kind) {
      case 'reference':
        if (node.reference && node.id !== null) {
          this.checkTarget(node.id, taken.reference, node.location, node.idLocation);
        } else if (!node.incomplete) {
          this.report(
            'DSL_ID_REQUIRED',
            `${node.name} refers to a ${taken.reference} by its id, as in ${node.name}(@my-id)`,
            node.location,
          );
        }
        return;
      case 'none':
        if (node.id !== null) {
          this.report('DSL_ID_REQUIRED', `${node.name} does not take an id`, node.location);
        }
        return;
      case 'id':
        if (taken.required && node.id === null && !node.incomplete) {
          this.report('DSL_ID_REQUIRED', `${node.name} needs an id, as in ${node.name}(my-id)`, node.location);
        }
        if (node.id !== null && !node.reference && taken.reserved.includes(node.id)) {
          this.report(
            'DSL_INVALID_VALUE',
            `${node.name} cannot have the id '${node.id}', which is reserved: ${listOf(taken.reserved)}`,
            node.location,
          );
        }
    }
  }

  // An alias stands for a definition of the same type in a collection of a
  // block enclosing it, the nearest first (DSL-106, DSL-108). It is only an
  // entry of a collection, has no body of its own, and is never inside the
  // definition it stands for.
  private checkAlias(node: Node, type: ManifestType, member: Member | undefined): void {
    const id = node.id ?? '';
    const written = `${node.name}(@${id})`;
    if (member === undefined) {
      this.report(
        'DSL_NOT_ALLOWED',
        `${written} stands for another definition, so it can only be an entry of a collection`,
        node.location,
      );
      return;
    }
    if (node.hasBody) {
      this.report(
        'DSL_NOT_ALLOWED',
        `${written} stands for the definition it refers to, so it cannot have a body of its own`,
        node.location,
      );
    }
    const ancestors = this.ancestors.map((ancestor) => ancestor.node);
    const target = findAliasTarget(ancestors, node);
    const owner = target === undefined ? undefined : this.ancestors[target.owner];
    if (target === undefined || owner === undefined || findType(owner.types, target.node.name) !== type) {
      this.report(
        'DSL_UNRESOLVED_REFERENCE',
        `No ${node.name} here has the id '${id}'. Available: ${listOf(aliasCandidates(ancestors, node.name))}`,
        node.location,
      );
      return;
    }
    if (ancestors.includes(target.node)) {
      this.report('DSL_NOT_ALLOWED', `${written} is inside the definition it stands for`, node.location);
    }
  }

  // A block of a collection, with an id of its own, that has the type and id
  // of a definition that a block enclosing it holds for reuse, in a
  // collection that requires ids (DSL-109), is a block of its own, not that
  // definition. It is often written for the alias: a route's
  // `Handler(request-id)` is a new handler, and the listener's `request-id`
  // doesn't run there (DSL-135). One with no entries can only have been meant
  // as the alias, which is its fix.
  private checkShadowedId(node: Node, type: ManifestType): void {
    if (node.id === null || node.reference) {
      return;
    }
    const ancestors = this.ancestors.map((ancestor) => ancestor.node);
    const shadowed = findAliasTarget(ancestors, node, node);
    const owner = shadowed === undefined ? undefined : this.ancestors[shadowed.owner];
    const collection = owner === undefined ? undefined : propertyOf(owner.schema, shadowed?.collection.name ?? '');
    // In a collection whose ids are unique at any depth, such as a workflow's
    // steps, the same id inside it is an error already (DSL_DUPLICATE_ID).
    if (
      shadowed === undefined ||
      owner === undefined ||
      collection?.items?.['x-tessere']?.id !== 'required' ||
      collection['x-tessere']?.uniqueIds === true ||
      findType(owner.types, shadowed.node.name) !== type ||
      ancestors.includes(shadowed.node)
    ) {
      return;
    }
    const alias = `${node.name}(@${node.id})`;
    const other = `${blockLabel(owner.node)}'s ${node.name} '${node.id}'`;
    if (node.attributes.length > 0 || node.children.length > 0) {
      this.report(
        'DSL_SHADOWED_ID',
        `${blockLabel(node)} is a new ${node.name}, not ${other}: write ${alias} to use that one, or give this one another id`,
        node.location,
        'warning',
      );
      return;
    }
    const at = node.idLocation;
    const fixes: Fix[] =
      at === null
        ? []
        : [
            {
              title: `Change to ${alias}`,
              edits: [
                {
                  location: { ...at, end: at.end ?? { line: at.line, column: at.column + node.id.length } },
                  text: `@${node.id}`,
                },
              ],
            },
          ];
    this.report(
      'DSL_SHADOWED_ID',
      `${blockLabel(node)} is a new ${node.name}, which holds nothing, not ${other}: did you mean ${alias}?`,
      node.location,
      'warning',
      fixes,
    );
  }

  // A block written in a body that has inline collections, which neither
  // names a child nor belongs to one of them (DSL-126). It lists what can be
  // written here as a block.
  private reportUnknownBlock(
    name: string,
    schema: ManifestSchema,
    place: Place,
    location: SourceLocation | null,
    hint: string,
    end: Position | null,
  ): void {
    const children = Object.entries(schema.properties ?? {}).flatMap(([each, property]) =>
      /^[A-Z]/.test(each) && formOf(each, property) === 'block' ? [each] : [],
    );
    const members = inlineCollections(schema).flatMap(([, property]) => [...membersOf(property, place.types)]);
    const names = new Set([...children, ...members]);
    const accepted = listOf(names);
    const fixes = hint === '' ? this.renameFix(name, names, location) : this.outdentFix(location, end);
    if (findType(place.types, name) === undefined) {
      this.report(
        'DSL_UNKNOWN_TYPE',
        `Unknown type '${name}'. Accepted here: ${accepted}${hint}`,
        location,
        'error',
        fixes,
      );
    } else {
      this.report(
        'DSL_TYPE_NOT_ACCEPTED',
        `${name} is not accepted here. Accepted here: ${accepted}${hint}`,
        location,
        'error',
        fixes,
      );
    }
  }

  // An entry that its block doesn't take, but that what holds the block one
  // level up in the text does, may be indented one level too deep (DSL-015).
  // Says so, as the end of a message, or gives ''. The hint is left out for
  // an entry in another file than that, since an import decides its level.
  private tooDeep(name: string, form: Form, node: Node, location: SourceLocation | null): string {
    const container = this.containers.get(node);
    if (container === undefined || container.node.location?.file !== location?.file) {
      return '';
    }
    if (!container.takes(name, form)) {
      return '';
    }
    return `. ${blockLabel(container.node)} takes ${form === 'attribute' ? `'${name}'` : name}: is it indented one level too deep?`;
  }

  // A block of an inline collection, for a message: the first one written in
  // the collection, or one of a type it accepts.
  private exampleOf(name: string, property: ManifestSchema | undefined, place: Place, entry?: Node): string {
    const block = entry?.children.find((each) => each.kind === NodeKind.Instance);
    const type = block?.name ?? [...membersOf(property, place.types)][0] ?? name;
    return `${type}(${block?.id ?? 'my-id'})`;
  }

  // A collection gathered from blocks written directly in a body has no name
  // of its own in the script, so it cannot clash with one that does.
  // Below a block whose type isn't known, a block may be a collection, written
  // like a child (DSL-043), whose members share a name: only attributes are
  // checked there.
  private checkNames(node: Node, place: Place): void {
    const children = place.unresolved ? [] : node.children.filter((child) => !child.inline);
    this.checkDuplicates([...node.attributes, ...children], node.name);
  }

  private checkDuplicates(entries: readonly (Attribute | Node)[], owner: string): void {
    const seen = new Set<string>();
    for (const { name, location } of entries) {
      if (seen.has(name)) {
        this.report('DSL_DUPLICATE_NAME', `'${name}' appears more than once in ${owner}`, location);
      }
      seen.add(name);
    }
  }

  // A block an entry of which couldn't be read may have what it seems to
  // lack (DSL-101): only what it has too much of is reported.
  private checkRequired(node: Node, schema: ManifestSchema, place: Place): void {
    const present = new Set([...node.attributes, ...node.children].map(({ name }) => name));
    const complete = !node.incomplete;
    for (const name of schema.required ?? []) {
      if (present.has(name) || !complete) {
        continue;
      }
      const property = propertyOf(schema, name);
      if (isInline(property)) {
        const members = listOf(membersOf(property, place.types));
        this.report('DSL_MISSING_REQUIRED', `${node.name} needs at least one of: ${members}`, node.location);
        continue;
      }
      this.report('DSL_MISSING_REQUIRED', `${node.name} is missing '${name}'`, node.location);
    }

    // Entries of which the block gives exactly one, or at most one, such as
    // a handler's Workflow or Agent: each group on its own.
    const options = schema['x-tessere'];
    for (const { names, required } of exclusiveGroups(options)) {
      const given = names.filter((name) => present.has(name));
      if (given.length === 0 && required && complete) {
        this.report('DSL_MISSING_REQUIRED', `${node.name} needs one of: ${listOf(names)}`, node.location);
      } else if (given.length > 1) {
        this.report(
          'DSL_EXCLUSIVE',
          `${node.name} takes only one of ${listOf(names)}, not ${given.join(' and ')}`,
          node.location,
        );
      }
    }

    // Entries of which the block gives at least one, such as a validator's
    // parts and its condition.
    const some = options?.atLeastOne;
    if (some !== undefined && !some.some((name) => present.has(name)) && complete) {
      this.report('DSL_MISSING_REQUIRED', `${node.name} needs at least one of: ${listOf(some)}`, node.location);
    }

    const given = new Map<string, { location: SourceLocation | null; value?: AttributeValue }>();
    for (const child of node.children) {
      given.set(child.name, { location: child.location });
    }
    for (const { name, value, location } of node.attributes) {
      given.set(name, { location, value });
    }
    this.checkDependencies(given, schema, node.name, node.location, complete);
  }

  // Entries, or keys, that may be given only when another attribute has one
  // of some values (`x-tessere.onlyWhen`), or must be given when it has one
  // (`x-tessere.requiredWhen`), such as a route's `retryCount` and
  // `deadLetter` for its `onFailure` (DSL-138). The attribute's value is the
  // one written, or else its default. One written as an expression or a
  // placeholder is known only later, and isn't checked, nor is one that has
  // neither. Of an incomplete block, or object, what it seems to lack isn't
  // known. A rule whose entry has a default isn't checked, as the runtime
  // doesn't check it either (`dependenciesOf`).
  private checkDependencies(
    given: Given,
    schema: ManifestSchema,
    owner: string,
    location: SourceLocation | null,
    complete: boolean,
  ): void {
    for (const dependency of dependenciesOf(schema)) {
      const { rule, name, on, values } = dependency;
      const entry = given.get(name);
      const other = given.get(on);
      if (!complete && (entry === undefined || other === undefined)) {
        continue;
      }
      if (other !== undefined && other.value === undefined) {
        // A block in the place of an attribute.
        continue;
      }
      const written = other?.value;
      const value = written === undefined ? propertyOf(schema, on)?.default : plainValue(written);
      if (!breaksDependency(dependency, entry !== undefined, value)) {
        continue;
      }
      const shown = `${JSON.stringify(value)}${written === undefined ? ', its default' : ''}`;
      if (rule === 'onlyWhen') {
        this.report(
          'DSL_EXCLUSIVE',
          `${owner} takes '${name}' only when '${on}' is ${either(values)}, not ${shown}`,
          entry?.location ?? location,
        );
      } else {
        this.report('DSL_MISSING_REQUIRED', `${owner} needs '${name}' when '${on}' is ${shown}`, location);
      }
    }
  }

  // A definition that refers to itself, directly or through others, such as
  // two agents that are each other's tools, could never be built (DSL-111).
  // Each cycle is reported once, where its first reference is written.
  private checkCycles(): void {
    const reported = new Set<string>();
    const done = new Set<string>();
    const visit = (id: string, path: readonly string[]): void => {
      if (done.has(id)) {
        return;
      }
      const start = path.indexOf(id);
      if (start !== -1) {
        const cycle = path.slice(start);
        const key = [...cycle].sort().join(' ');
        if (!reported.has(key)) {
          reported.add(key);
          const from = cycle[0] ?? id;
          const location = this.edges.get(from)?.get(cycle[1] ?? id) ?? null;
          const written = [...cycle, id].map((each) => `@${each}`).join(' → ');
          this.report('DSL_REFERENCE_CYCLE', `These definitions refer to each other in a cycle: ${written}`, location);
        }
        return;
      }
      for (const next of this.edges.get(id)?.keys() ?? []) {
        visit(next, [...path, id]);
      }
      done.add(id);
    };
    for (const id of this.edges.keys()) {
      visit(id, []);
    }
  }

  // The blocks of an inline collection have no collection to point to, so
  // their count is reported at the block that holds them, naming the types.
  // A collection a block of which couldn't be read may have more blocks
  // than it seems to (DSL-101): only too many are reported.
  private checkItemCount(collection: Node, property: ManifestSchema | undefined, owner: Node, place: Place): void {
    const { name, location, children } = collection;
    const { maxItems } = property ?? {};
    const minItems = collection.incomplete ? undefined : property?.minItems;
    if (collection.inline) {
      const members = listOf(membersOf(property, place.types));
      if (minItems !== undefined && children.length < minItems) {
        this.report('DSL_INVALID_VALUE', `${owner.name} needs at least ${minItems} of: ${members}`, owner.location);
      }
      if (maxItems !== undefined && children.length > maxItems) {
        this.report(
          'DSL_INVALID_VALUE',
          `${owner.name} can have at most ${maxItems} of: ${members}`,
          children[maxItems]?.location ?? owner.location,
        );
      }
      return;
    }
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

  // The blocks of a collection that are tried in order, the first that
  // matches being used, which a block above them always takes first
  // (`x-tessere.firstMatch`, DSL-127), or that run in order until one that
  // gives an entry of `x-tessere.stopsAt`, which no block after it follows
  // (DSL-136). An alias is judged by the definition it stands for, which
  // checkAlias finds as it does here.
  private checkFirstMatch(collection: Node, property: ManifestSchema | undefined, place: Place): void {
    const firstMatch = property?.['x-tessere']?.firstMatch;
    const stopsAt = property?.['x-tessere']?.stopsAt;
    if (firstMatch === undefined && stopsAt === undefined) {
      return;
    }
    const options: FirstMatchOptions = { ...firstMatch, always: stopsAt };
    const ancestors = this.ancestors.map(({ node }) => node);
    const contenders = collection.children.flatMap((block): Contender[] => {
      if (block.kind !== NodeKind.Instance) {
        return [];
      }
      const type = findType(place.types, block.name);
      const alias = block.reference && type !== undefined && !isReferenceRule(type.id);
      const decides = alias ? findAliasTarget(ancestors, block)?.node : block;
      if (options.per === undefined || decides === undefined) {
        return [{ block, decides }];
      }
      return [{ block, decides, ...this.takenBy(decides, type, options.per) }];
    });
    for (const { block, message } of unreachedBlocks(contenders, options)) {
      this.report('DSL_NO_EFFECT', message, block.location, 'warning');
    }
  }

  // The values of the blocks of a collection whose blocks match by the values
  // their attributes give (`x-tessere.matchesValues`), such as a switch's
  // cases, that never decide which block matches.
  private checkMatchedValues(collection: Node, property: ManifestSchema | undefined): void {
    const attributes = property?.['x-tessere']?.matchesValues;
    if (attributes === undefined) {
      return;
    }
    for (const { location, message } of shadowedValues(collection.children, attributes)) {
      this.report('DSL_NO_EFFECT', message, location, 'warning');
    }
  }

  // What a block of a firstMatch collection competes for: the events of the
  // distribution its attribute `per` takes, as the listener matches them
  // (matchesEvent), where the type declares that attribute as one that names
  // events; or else the values it gives. Unknown unless it gives them as
  // literal strings.
  private takenBy(
    block: Node,
    type: ManifestType | undefined,
    per: string,
  ): { takes: ReadonlySet<string> | undefined; events: boolean } {
    const events = propertyOf(type?.schema, per)?.['x-tessere']?.events === true;
    const value = block.attributes.find(({ name }) => name === per)?.value;
    const values = [value === undefined ? undefined : plainValue(value)].flat();
    if (!values.every((each): each is string => typeof each === 'string')) {
      return { takes: undefined, events };
    }
    if (!events) {
      return { takes: new Set(values), events };
    }
    return {
      takes: new Set([...this.eventNames].filter((event) => values.some((each) => matchesEvent(each, event)))),
      events,
    };
  }

  // An object can be tied to the parameters a schema block of the definition
  // another attribute refers to declares, such as a handler's params to its
  // workflow's `Params` (DSL-063). A definition without the block takes no
  // parameters. Each key must be a parameter, each required one without a
  // default must be given, and a value written as a literal, at any depth,
  // must match its parameter's schema. Expressions are checked when they run.
  private checkKeysOf(node: Node, schema: ManifestSchema): void {
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      const keysOf = property['x-tessere']?.keysOf;
      if (keysOf === undefined) {
        continue;
      }
      const attributes = new Map(node.attributes.map((attribute) => [attribute.name, attribute]));
      // `$id` is the block's own id, when it is a reference (DSL-107), and
      // `$target` the id the nearest block written Type(@id) refers to, the
      // block or one enclosing it. The first of the attributes named that
      // the block gives, such as a handler's workflow or agent.
      const named = [keysOf.reference]
        .flat()
        .find((each) => each === '$id' || each === '$target' || attributes.has(each));
      const target = named === '$target' ? nearestTarget(this.ancestors.map((ancestor) => ancestor.node)) : undefined;
      const reference =
        named === '$id'
          ? node.reference && node.id !== null
            ? new IdReference(node.id, node.location)
            : undefined
          : named === '$target'
            ? target === undefined
              ? undefined
              : new IdReference(target, node.location)
            : named === undefined
              ? undefined
              : attributes.get(named)?.value;
      if (!(reference instanceof IdReference)) {
        continue;
      }
      const definition = this.definitions.get(reference.id);
      if (definition === undefined) {
        continue;
      }
      const attribute = attributes.get(name);
      const location = attribute?.location ?? node.location;
      const child = definition.node.children.find(
        (each) => each.kind === NodeKind.Instance && each.name === keysOf.schema,
      );
      if (child === undefined) {
        const given = attribute?.value instanceof ObjectValue ? attribute.value.entries : [];
        for (const { name: key, location: keyLocation } of given) {
          this.report(
            'DSL_INVALID_VALUE',
            `'${key}' is not a parameter of @${reference.id}, which takes none`,
            keyLocation ?? location,
          );
        }
        continue;
      }
      const params = readSchema(child, this.named, this.formats);
      if (params === undefined) {
        continue;
      }
      const source = `${keysOf.schema} of @${reference.id}`;
      const partial = keysOf.partial === true;
      if (attribute === undefined) {
        // An attribute left out for another of its group, such as a mock
        // call's result for its error, has nothing to check.
        if (givenInstead(node, schema, name)) {
          continue;
        }
        if (params.type === 'object') {
          this.checkMapping(new ObjectValue([]), params, { source, name, partial }, '', location);
        }
        continue;
      }
      this.checkMapping(attribute.value, params, { source, name, partial }, '', location);
    }
  }

  // Checks a value mapped to a schema, such as a handler's params, as far as
  // it is written as literals: the keys of its objects, the required ones,
  // and its literal values. What an expression gives is checked when it runs.
  private checkMapping(
    value: AttributeValue,
    schema: Schema,
    mapping: { source: string; name: string; partial: boolean },
    path: string,
    location: SourceLocation | null,
  ): void {
    const { source, name, partial } = mapping;
    const inner = { ...mapping, partial: false };
    if (value instanceof ObjectValue && schema.type === 'object') {
      const properties = schema.properties ?? [];
      const names = properties.map((each) => each.name);
      for (const entry of value.entries) {
        const at = keyPath(path, entry.name);
        const property = properties.find((each) => each.name === entry.name);
        if (property === undefined) {
          if (schema.additionalProperties !== true) {
            this.report(
              'DSL_INVALID_VALUE',
              path === ''
                ? `'${entry.name}' is not one of the ${source}. Available: ${listOf(names)}`
                : `'${at}' is not a property of the ${source}. Available: ${listOf(names)}`,
              entry.location ?? location,
            );
          }
          continue;
        }
        this.checkMapping(entry.value, property.schema, inner, at, entry.location ?? location);
      }
      // Partial keys, such as the parameters a script binds for a tool, leave
      // the rest to whoever gives them.
      if (!partial) {
        const keys = new Set(value.entries.map((entry) => entry.name));
        for (const property of properties) {
          if (property.required !== true || hasDefault(property) || keys.has(property.name)) {
            continue;
          }
          this.report(
            'DSL_MISSING_REQUIRED',
            `'${keyPath(path, property.name)}' is required by the ${source}`,
            location,
          );
        }
      }
      return;
    }
    if (value instanceof ObjectValue && schema.type === 'map' && schema.values !== undefined) {
      const values = schema.values;
      for (const entry of value.entries) {
        this.checkMapping(entry.value, values, inner, keyPath(path, entry.name), entry.location ?? location);
      }
      return;
    }
    if (value instanceof ListValue && schema.type === 'array' && schema.items !== undefined) {
      const items = schema.items;
      value.items.forEach((item, index) => {
        this.checkMapping(item, items, inner, `${path}[${index}]`, location);
      });
      return;
    }
    const subject = `'${path === '' ? name : `${name}.${path}`}'`;
    if (value instanceof Template) {
      if (schema.type !== 'string' && schema.type !== 'any') {
        this.report('DSL_INVALID_VALUE', `${subject} is text, but must be ${typeNoun(schema.type)}`, location);
      }
      return;
    }
    const plain = plainValue(value);
    if (plain === undefined) {
      return;
    }
    const checked = checkValue(schema, plain, { formats: this.formats, what: subject });
    if (!checked.ok) {
      this.report('DSL_INVALID_VALUE', checked.problems.map(({ message }) => message).join('; '), location);
    }
  }

  private checkSiblingIds(blocks: readonly Node[]): void {
    const seen = new Set<string>();
    for (const block of blocks) {
      if (block.id === null) {
        continue;
      }
      if (seen.has(block.id)) {
        this.reportDuplicateBlock(block, block.id);
      }
      seen.add(block.id);
    }
  }

  // A block's id among those of the enclosing collections whose manifest says
  // `uniqueIds`: it must differ from the id of every other block that such a
  // collection accepts, at any depth inside it, such as a workflow's steps
  // and the steps they hold (WF-022). A block of a type the collection does
  // not accept, such as a property of a step's Result, is not one of its
  // blocks, wherever it is, and a block whose id is a reference, as in
  // Type(@id), has no id of its own.
  private checkUniqueId(node: Node, type: ManifestType): void {
    if (node.id === null || node.reference) {
      return;
    }
    for (const { selectors, seen } of this.uniqueIds) {
      if (!isAccepted(selectors, node.name, type)) {
        continue;
      }
      if (seen.has(node.id)) {
        this.reportDuplicateBlock(node, node.id);
      }
      seen.add(node.id);
    }
  }

  // Reports a block whose id another uses, once, though both the check of its
  // siblings and that of an enclosing collection find it.
  private reportDuplicateBlock(block: Node, id: string): void {
    if (this.duplicates.has(block)) {
      return;
    }
    this.duplicates.add(block);
    this.reportDuplicateId(id, block.location);
  }

  private reportDuplicateId(id: string, location: SourceLocation | null): void {
    this.report('DSL_DUPLICATE_ID', `The id '${id}' is already used by another definition`, location);
  }

  // `valueAt` is where a value written after `=` is, for a fix.
  private visitValue(
    value: AttributeValue,
    schema: ManifestSchema | undefined,
    place: Place,
    path: string,
    location: SourceLocation | null,
    valueAt: SourceLocation | null = null,
  ): void {
    if (value instanceof Expression) {
      if (this.isExpressionAllowed(place, path, value.location)) {
        this.checkExpression(value, place);
      }
    } else if (value instanceof Template) {
      this.checkSchema(value, schema, place, path, location, valueAt);
      if (this.isExpressionAllowed(place, path, location)) {
        for (const part of value.parts) {
          if (part instanceof Expression) {
            this.checkExpression(part, place);
          }
        }
      }
    } else if (value instanceof IdReference) {
      this.checkReference(value, schema, place, path);
    } else if (value instanceof EnvPlaceholder || value instanceof SecretPlaceholder) {
      this.checkPlaceholder(place, path, location);
    } else if (value instanceof FilePlaceholder) {
      this.checkFile(value, schema, place, path, location);
    } else if (!place.unresolved && schema?.['x-tessere']?.reference !== undefined) {
      this.report('DSL_INVALID_VALUE', `'${path}' must be a reference, as in @my-id`, location);
    } else {
      this.checkSchema(value, schema, place, path, location, valueAt);
      if (!place.unresolved && schema?.['x-tessere']?.events === true) {
        this.checkEventNames(value, path, location);
      }
      this.visitNested(value, schema, place, path, location);
    }
  }

  // Names of events, such as those a stream sends: each must match an event
  // that a type of the distribution declares, so that a mistyped name does
  // not silently match nothing.
  private checkEventNames(value: AttributeValue, path: string, location: SourceLocation | null): void {
    const plain = plainValue(value);
    for (const name of [plain].flat()) {
      if (typeof name !== 'string') {
        continue;
      }
      const pattern = new RegExp(`^${name.split('*').map(escapeRegExp).join('[a-z0-9]+')}$`);
      if (![...this.eventNames].some((event) => pattern.test(event))) {
        this.report('DSL_UNKNOWN_EVENT', `'${path}' names '${name}', which no type declares as an event`, location);
      }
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
      this.checkReservedKey(value, location);
      if (!place.unresolved && schema !== undefined) {
        this.checkObjectKeys(value, schema, path, location);
      }
      const traced = !place.unresolved && schema?.['x-tessere']?.telemetry === true;
      for (const entry of value.entries) {
        const property = propertyOf(schema, entry.name);
        const inner = enter(place, property);
        if (traced) {
          this.checkTracedName(entry.name, entry.value, inner, entry.location ?? location);
        }
        this.visitValue(entry.value, property, inner, `${path}.${entry.name}`, entry.location ?? location);
      }
    }
  }

  // A name of a block's Telemetry (DSL-140): one segment of
  // `tessere.telemetry.<name>`, without a dot, and of one type across the
  // script, where the DSL can tell it, so that a trace view that searches a
  // name by its type finds every span that gives it.
  private checkTracedName(name: string, value: AttributeValue, place: Place, location: SourceLocation | null): void {
    if (name.includes('.')) {
      this.report(
        'DSL_INVALID_VALUE',
        `The ${TELEMETRY} name '${name}' has a dot: each name is one part of tessere.telemetry.<name>, such as 'orderId'`,
        location,
      );
      return;
    }
    const type = this.tracedType(value, place);
    if (type === undefined) {
      return;
    }
    const first = this.tracedTypes.get(name);
    if (first === undefined) {
      this.tracedTypes.set(name, { type, location });
    } else if (first.type !== type) {
      const where = first.location === null ? 'elsewhere' : `at ${placeIn(first.location)}`;
      this.report(
        'DSL_EXPRESSION_WARNING',
        `The ${TELEMETRY} value '${name}' gives ${typeWord(type)} here, and ${typeWord(first.type)} ${where}: a trace view finds a name by its type, so give it one type everywhere`,
        location,
        'warning',
      );
    }
  }

  // The type a value of a block's Telemetry gives, where the DSL can tell: a
  // literal's, a template's, which is text, and that of an expression that
  // only reads a path whose shape a schema gives (DSL-094).
  private tracedType(value: AttributeValue, place: Place): TracedType | undefined {
    if (value instanceof Template) {
      return 'string';
    }
    if (value instanceof Expression) {
      return this.pathType(value, place);
    }
    const plain = typeof value === 'string' ? plainValue(value) : undefined;
    const type = typeof plain;
    return type === 'string' || type === 'number' || type === 'boolean' ? type : undefined;
  }

  private pathType(expression: Expression, place: Place): TracedType | undefined {
    const engine = engineOf(expression, this.engines);
    if (engine === undefined) {
      return undefined;
    }
    const { errors, reads, readsComplete } = engine.check(expression.source);
    const [read] = reads;
    if (errors.length > 0 || !readsComplete || reads.length !== 1 || read === undefined) {
      return undefined;
    }
    if (expression.source.replace(/\?\./g, '.').replace(/\s+/g, '') !== read) {
      return undefined;
    }
    const [root = '', ...parts] = read.split('.');
    let schema = place.shapes.get(root);
    for (const part of parts) {
      schema =
        schema?.type === 'map'
          ? schema.values
          : schema?.type === 'object'
            ? schema.properties?.find(({ name }) => name === part)?.schema
            : undefined;
    }
    const type = schema?.type;
    if (type === 'string' || type === 'boolean') {
      return type;
    }
    return type === 'number' || type === 'integer' ? 'number' : undefined;
  }

  // The service model marks values with this key, so data cannot use it
  // (DSL-036).
  private checkReservedKey(value: ObjectValue, location: SourceLocation | null): void {
    for (const entry of value.entries) {
      if (entry.name !== SERVICE_MODEL_VALUE_KEY) {
        continue;
      }
      this.report(
        'DSL_NOT_ALLOWED',
        `'${SERVICE_MODEL_VALUE_KEY}' is reserved by Tessere and cannot be used as a key`,
        entry.location ?? location,
      );
    }
  }

  // Keys that only the runtime sets, such as a session's id (EXC-004): a
  // block, or an object written as a literal, can't give them, and each is
  // reported where it is written (DSL-139). An object given as an
  // expression isn't checked, since its keys are known only when it runs.
  private checkReservedKeys(
    entries: readonly { readonly name: string; readonly location: SourceLocation | null }[],
    schema: ManifestSchema,
    owner: string,
    location: SourceLocation | null,
  ): void {
    const reserved = schema['x-tessere']?.reservedKeys;
    if (reserved === undefined) {
      return;
    }
    for (const entry of entries) {
      if (reserved.includes(entry.name)) {
        this.report(
          'DSL_INVALID_VALUE',
          `${owner} cannot have '${entry.name}', which only the runtime sets`,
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
    // An object an entry of which couldn't be read may have the keys it
    // seems to lack (DSL-101).
    const complete = !value.incomplete;
    for (const required of schema.required ?? []) {
      if (keys.has(required) || !complete) {
        continue;
      }
      this.report('DSL_MISSING_REQUIRED', `'${path}' is missing '${required}'`, location);
    }
    // Keys of which the object gives exactly one, or at most one, such as a
    // query or its SQL: each group on its own.
    const options = schema['x-tessere'];
    for (const { names, required } of exclusiveGroups(options)) {
      const given = names.filter((name) => keys.has(name));
      if (given.length === 0 && required && complete) {
        this.report('DSL_MISSING_REQUIRED', `'${path}' needs one of: ${listOf(names)}`, location);
      } else if (given.length > 1) {
        this.report(
          'DSL_EXCLUSIVE',
          `'${path}' takes only one of ${listOf(names)}, not ${given.join(' and ')}`,
          location,
        );
      }
    }
    const some = options?.atLeastOne;
    if (some !== undefined && !some.some((name) => keys.has(name)) && complete) {
      this.report('DSL_MISSING_REQUIRED', `'${path}' needs at least one of: ${listOf(some)}`, location);
    }
    this.checkReservedKeys(value.entries, schema, `'${path}'`, location);
    const given = new Map(
      value.entries.map((entry) => [entry.name, { location: entry.location ?? location, value: entry.value }]),
    );
    this.checkDependencies(given, schema, `'${path}'`, location, complete);
    for (const entry of value.entries) {
      if (entry.name === SERVICE_MODEL_VALUE_KEY) {
        continue;
      }
      if (isDeclared(schema, entry.name)) {
        continue;
      }
      const available = Object.keys(schema.properties ?? {});
      this.report(
        'DSL_INVALID_VALUE',
        `'${path}' has no '${entry.name}'. Available: ${listOf(available)}`,
        entry.location ?? location,
        'error',
        this.renameFix(entry.name, available, entry.location),
      );
    }
  }

  private checkSchema(
    value: AttributeValue,
    schema: ManifestSchema | undefined,
    place: Place,
    path: string,
    location: SourceLocation | null,
    valueAt: SourceLocation | null = null,
  ): void {
    if (place.unresolved || schema === undefined) {
      return;
    }
    const problem = valueProblem(value, schema);
    if (problem !== null) {
      this.report(
        'DSL_INVALID_VALUE',
        `'${path}' ${problem}`,
        location,
        'error',
        this.valueFix(value, schema, valueAt),
      );
    }
  }

  // The fix that changes a string that its schema's enum doesn't hold to the
  // value of the enum it was probably meant to be, written at `at`.
  private valueFix(value: AttributeValue, schema: ManifestSchema, at: SourceLocation | null): Fix[] {
    const values = (schema.enum ?? []).filter((each): each is string => typeof each === 'string');
    if (typeof value !== 'string' || !/^["']/.test(value) || values.length === 0 || at === null) {
      return [];
    }
    const meant = closest(unquote(value), values);
    return meant === undefined
      ? []
      : [{ title: `Change to ${JSON.stringify(meant)}`, edits: [{ location: at, text: JSON.stringify(meant) }] }];
  }

  private isExpressionAllowed(place: Place, path: string, location: SourceLocation | null): boolean {
    if (place.unresolved || place.timing !== undefined) {
      return true;
    }
    this.report('DSL_NOT_ALLOWED', `An expression is not allowed in '${path}'`, location);
    return false;
  }

  private checkPlaceholder(place: Place, path: string, location: SourceLocation | null): void {
    if (place.unresolved || place.placeholders) {
      return;
    }
    this.report(
      'DSL_NOT_ALLOWED',
      `A placeholder is not allowed in '${path}'. Set it in Config and read it with {{ config.name }}`,
      location,
    );
  }

  // A file belongs to the project, unlike its environment, so it can give any
  // value a literal can (DSL-052). Its value is only known when the service
  // starts, though: it cannot stand for a reference, nor for a value that
  // must be known when the script is validated.
  private checkFile(
    file: FilePlaceholder,
    schema: ManifestSchema | undefined,
    place: Place,
    path: string,
    location: SourceLocation | null,
  ): void {
    const problem = filePathProblem(file.path, file.location?.file, this.projectRoot);
    if (problem !== undefined) {
      this.report('DSL_INVALID_VALUE', `'${path}' reads ${problem}`, file.location ?? location);
    }
    if (place.unresolved) {
      return;
    }
    if (schema?.['x-tessere']?.reference !== undefined) {
      this.report('DSL_INVALID_VALUE', `'${path}' must be a reference, as in @my-id`, location);
    } else if (place.fixed) {
      this.report(
        'DSL_NOT_ALLOWED',
        `A file is not allowed in '${path}', whose value must be known when the script is validated`,
        location,
      );
    }
  }

  private checkReference(reference: IdReference, schema: ManifestSchema | undefined, place: Place, path: string): void {
    if (place.opaque) {
      return;
    }
    const options = schema?.['x-tessere'];
    const expected = options?.reference;
    if (!place.unresolved && expected === undefined) {
      this.report('DSL_NOT_ALLOWED', `A reference is not allowed in '${path}'`, reference.location);
      return;
    }
    if (!place.unresolved && expected !== undefined && options?.within !== undefined) {
      this.checkNestedTarget(reference, expected, options.within);
      return;
    }
    this.checkTarget(reference.id, expected, reference.location, idIn(reference.location));
  }

  // A reference `within` a definition resolves to a block of the kind
  // expected in that definition's collections, such as a query of a step's
  // connector, and nowhere else. The definition is the one the attribute
  // named refers to, of the block being visited, or else the one the nearest
  // block written Type(@id) refers to, as for a test's mock of a connector.
  private checkNestedTarget(reference: IdReference, expected: string, within: string): void {
    const owner = this.ownerOf(within);
    if (owner === undefined) {
      return;
    }
    const definition = this.definitions.get(owner.id);
    if (definition?.type === undefined) {
      return;
    }
    const types = [definition.type.types ?? {}, ...this.rootPlace.types];
    const candidates: string[] = [];
    for (const collection of definition.node.children) {
      if (collection.kind !== NodeKind.Collection) {
        continue;
      }
      for (const member of collection.children) {
        if (member.id !== null && !member.reference && findType(types, member.name)?.kind === expected) {
          candidates.push(member.id);
        }
      }
    }
    if (!candidates.includes(reference.id)) {
      this.report(
        'DSL_UNRESOLVED_REFERENCE',
        `@${owner.id} has no ${expected} '${reference.id}'. Available: ${listOf(candidates)}`,
        reference.location,
      );
    }
  }

  // The definition a reference `within` one belongs to: the one the
  // attribute named refers to, or the one the nearest block written
  // Type(@id) refers to.
  private ownerOf(within: string): IdReference | undefined {
    const ancestors = this.ancestors.map(({ node }) => node);
    const owner = ancestors.at(-1)?.attributes.find(({ name }) => name === within)?.value;
    if (owner instanceof IdReference) {
      return owner;
    }
    const id = nearestTarget(ancestors);
    return id === undefined ? undefined : new IdReference(id, null);
  }

  // A reference resolves to a definition directly in the root's collections,
  // of the kind expected (DSL-060, DSL-062).
  // `at` is where the id is written, without its `@`.
  private checkTarget(
    id: string,
    expected: string | undefined,
    location: SourceLocation | null,
    at: SourceLocation | null = null,
  ): void {
    const definition = this.definitions.get(id);
    if (definition === undefined) {
      const candidates = [...this.definitions]
        .filter(([, { kind }]) => expected === undefined || kind === expected)
        .map(([each]) => each);
      this.report(
        'DSL_UNRESOLVED_REFERENCE',
        `Nothing is defined with the id '${id}'. Available: ${listOf(candidates)}`,
        location,
        'error',
        this.renameFix(id, candidates, at),
      );
    } else if (expected !== undefined && definition.kind !== undefined && definition.kind !== expected) {
      this.report(
        'DSL_UNRESOLVED_REFERENCE',
        `'@${id}' is a ${definition.kind}, but a ${expected} is expected here`,
        location,
      );
    } else {
      this.recordEdge(id, location);
    }
  }

  // Records that the definition being visited, in one of the root's
  // collections, refers to another.
  private recordEdge(target: string, location: SourceLocation | null): void {
    const from = this.ancestors[1]?.node.id;
    if (from === undefined || from === null || this.ancestors[1]?.node.reference === true) {
      return;
    }
    const edges = this.edges.get(from) ?? new Map<string, SourceLocation | null>();
    if (!edges.has(target)) {
      edges.set(target, location);
    }
    this.edges.set(from, edges);
  }

  private checkExpression(expression: Expression, place: Place): void {
    const { location } = expression;
    const engine = engineOf(expression, this.engines);
    if (engine === undefined) {
      this.diagnostics.push(unknownEngine(expression, this.engines));
      return;
    }

    // The names the expression will be compiled with (DSL-092).
    const given = place.timing === 'instantiation' ? place.instantiationScope : place.scope;
    const scope = place.unresolved ? undefined : [CONFIG, ...new Set(given)];
    const { errors, warnings, reads, readsComplete, deterministic } = engine.check(expression.source, scope);
    // An engine's errors are where it finds them in the expression.
    for (const error of errors) {
      this.report('DSL_INVALID_EXPRESSION', `Invalid expression: ${error.message}`, locationIn(expression, error));
    }
    for (const { message } of warnings) {
      this.report('DSL_EXPRESSION_WARNING', message, location, 'warning');
    }

    if (!place.unresolved && !deterministic && place.deterministic && place.timing !== 'instantiation') {
      this.report(
        'DSL_NOT_ALLOWED',
        'This expression can give a different value on every run, as a helper that varies does, such as util.uuid(), which a workflow cannot: a durable workflow replays it',
        location,
      );
    }

    const names = new Set<string>();
    const keys = new Set<string>();
    for (const read of reads) {
      const [root = '', key] = read.split('.');
      if (root !== CONFIG) {
        names.add(root);
      } else if (key !== undefined) {
        keys.add(key);
      }
    }
    if (!place.unresolved && place.traced === true) {
      this.checkTracedReads(names, reads, readsComplete, errors.length > 0, place, location);
    }
    if (!place.unresolved) {
      this.checkNamesInScope(names, place, location);
      if (readsComplete) {
        this.checkShapes(reads, place, location);
      }
    }
    for (const key of keys) {
      this.checkConfigKey(key, place, location);
    }
  }

  // What an expression of a Telemetry reads (DSL-140): never `vars`,
  // which holds what a script keeps from an event, such as a token, and
  // which no scope of `Telemetry` has, refused once, here, rather than as a
  // name out of scope; never a header of OBS-012, nor all of an event's
  // headers, where the map's `headers` say they are, nor a query parameter
  // of OBS-012, nor all of the query, where its `query` says it is, nor
  // a value where its `credentials` say every value holds credentials;
  // never what its engine can't tell all it reads of, where any says, since
  // its span records it as `REDACTED`; and a warning where it reads, or may read, a value
  // that a schema marks `sensitive`, which the span records as
  // ‹sensitive›, so that the author sees that it is there and masked.
  private checkTracedReads(
    names: Set<string>,
    reads: readonly string[],
    readsComplete: boolean,
    invalid: boolean,
    place: Place,
    location: SourceLocation | null,
  ): void {
    if (names.delete('vars')) {
      this.report(
        'DSL_NOT_ALLOWED',
        `A ${TELEMETRY} value never reads vars, which holds what a script keeps of an event, such as a token: name what identifies the work instead`,
        location,
      );
    }
    const headers = place.tracedHeaders ?? [];
    const credentials = reads.filter((read) => readsCredentialHeader(read, headers));
    if (credentials.length > 0) {
      this.report(
        'DSL_NOT_ALLOWED',
        `This expression reads ${listOf(credentials)}, which is or holds a header that holds credentials or a client's address, such as authorization: a ${TELEMETRY} value never reads one, nor all of ${listOf(headers)}, so name another header, such as x-request-id`,
        location,
      );
    }
    const query = place.tracedQuery ?? [];
    const parameters = reads.filter((read) => !credentials.includes(read) && readsRedactedQueryParameter(read, query));
    if (parameters.length > 0) {
      this.report(
        'DSL_NOT_ALLOWED',
        `This expression reads ${listOf(parameters)}, which is or holds a query parameter that holds credentials or a signature, such as token: a ${TELEMETRY} value never reads one, nor all of ${listOf(query)}, so name another parameter, such as page`,
        location,
      );
    }
    const credentialPaths = place.tracedCredentials ?? [];
    const credentialReads = reads.filter(
      (read) => !credentials.includes(read) && !parameters.includes(read) && readsCredentials(read, credentialPaths),
    );
    if (credentialReads.length > 0) {
      this.report(
        'DSL_NOT_ALLOWED',
        `This expression reads ${listOf(credentialReads)}, which is or holds a value that holds credentials, such as a cookie: a ${TELEMETRY} value never reads one at ${listOf(credentialPaths)}, nor all of them`,
        location,
      );
    }
    const held = [...headers, ...query, ...credentialPaths];
    // An invalid expression, whose reads aren't told either, is reported
    // for its errors alone.
    if (!readsComplete && !invalid && held.length > 0) {
      this.report(
        'DSL_NOT_ALLOWED',
        `What this expression reads can't be told, as inside a template's section, so it may read what holds credentials at ${listOf(held)}, and its span would record it as REDACTED: read each value where it can be told, such as outside a section`,
        location,
      );
    }
    const scope = new Set(place.scope);
    const around = place.sensitiveAround ?? [];
    if (!readsComplete) {
      if (around.length > 0) {
        this.report(
          'DSL_EXPRESSION_WARNING',
          `What this expression reads can't be told, and ${holdsText(around)} a value marked sensitive, so its span records it as ‹sensitive›`,
          location,
          'warning',
        );
      }
      return;
    }
    const sensitive: string[] = [];
    const copied: string[] = [];
    for (const read of reads) {
      const [root = '', ...path] = read.split('.');
      const shape = scope.has(root) ? place.traceShapes?.get(root) : undefined;
      if (shape === undefined) {
        continue;
      }
      // A copy may hold what a schema around marks sensitive where its own
      // doesn't say what it holds: none, or any.
      const copy = shape.copies && around.length > 0;
      if (shape.each !== undefined) {
        const [id, ...rest] = path;
        // A block without the schema block may take the shape of what it
        // calls, which isn't known here: it is checked at run time.
        const values = id === undefined ? [...shape.each.values()] : [shape.each.get(id)];
        const known = values.filter((value) => value !== undefined);
        const inner = id === undefined ? [] : rest;
        if (known.some((value) => readsSensitive(value, inner))) {
          sensitive.push(read);
        } else if (copy && known.some((value) => readsSensitive(value, inner, { any: true }))) {
          copied.push(read);
        }
      } else if (shape.schema === undefined) {
        if (copy) {
          copied.push(read);
        }
      } else if (readsSensitive(shape.schema, path)) {
        sensitive.push(read);
      } else if (copy && readsSensitive(shape.schema, path, { any: true })) {
        copied.push(read);
      }
    }
    if (sensitive.length > 0) {
      this.report(
        'DSL_EXPRESSION_WARNING',
        `This expression reads ${listOf(sensitive)}, which is or holds a value marked sensitive, so its span records it as ‹sensitive›`,
        location,
        'warning',
      );
    } else if (copied.length > 0) {
      this.report(
        'DSL_EXPRESSION_WARNING',
        `This expression reads ${listOf(copied)}, whose schema doesn't say what it holds, none or any, and ${holdsText(around)} a value marked sensitive that it may hold a copy of, so its span records it as ‹sensitive›`,
        location,
        'warning',
      );
    }
  }

  // The properties an expression reads of a name whose shape a schema
  // gives, such as `params.weight` in a workflow (DSL-094): each must be one
  // the schema declares. Reading stops at a value whose keys are data, and
  // at a string, a list or any value, whose own properties, such as `length`,
  // are not the schema's.
  private checkShapes(reads: readonly string[], place: Place, location: SourceLocation | null): void {
    for (const read of reads) {
      const [root = '', ...parts] = read.split('.');
      let schema = place.shapes.get(root);
      let path = root;
      for (const part of parts) {
        if (schema === undefined) {
          break;
        }
        if (schema.type === 'map') {
          schema = schema.values;
        } else if (schema.type === 'object' && schema.additionalProperties !== true) {
          const properties = schema.properties ?? [];
          const property = properties.find(({ name }) => name === part);
          if (property === undefined) {
            this.report(
              'DSL_UNKNOWN_PROPERTY',
              `'${read}' reads '${part}', which ${path} doesn't have. Available: ${listOf(properties.map(({ name }) => name))}`,
              location,
            );
            break;
          }
          schema = property.schema;
        } else {
          break;
        }
        path = `${path}.${part}`;
      }
    }
  }

  private checkNamesInScope(names: ReadonlySet<string>, place: Place, location: SourceLocation | null): void {
    // Expressions evaluated at instantiation run before any event exists, so
    // only `config` is available to them (DSL-092), and what whoever builds
    // them gives, such as a test's `fixtures`.
    const scope = [...new Set(place.timing === 'instantiation' ? place.instantiationScope : place.scope)];
    for (const unknown of names) {
      if (scope.includes(unknown)) {
        continue;
      }
      this.report(
        'DSL_UNKNOWN_NAME',
        `The name '${unknown}' is not available here. Available: ${listOf([CONFIG, ...scope])}`,
        location,
      );
    }
  }

  private checkConfigKey(key: string, place: Place, location: SourceLocation | null): void {
    if (place.configKeys.includes(key)) {
      return;
    }
    this.report(
      'DSL_UNKNOWN_CONFIG_KEY',
      this.configKeys.includes(key)
        ? `'config.${key}' is read before it is defined: move it above this entry in Config`
        : `'config.${key}' is not defined in Config. Defined: ${listOf(this.configKeys)}`,
      location,
    );
  }
}
