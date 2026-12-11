import { SERVICE_MODEL_VALUE_KEY } from '@tessere/core';
import type { Schema, SchemaFormats, SchemaType } from '@tessere/core';
import type { ManifestSchema } from '@tessere/manifest';
import {
  checkValue,
  findPath,
  formatNames,
  formatPath,
  hasDefault,
  parsePath,
  SCHEMA_TYPES,
  wholePattern,
} from '@tessere/schema';
import {
  EnvPlaceholder,
  Expression,
  FilePlaceholder,
  IdReference,
  NodeKind,
  ObjectValue,
  SecretPlaceholder,
  Template,
} from './Node';
import type { Attribute, AttributeValue, Node, SourceLocation } from './Node';
import {
  compatible,
  enumType,
  hasSchemaEntries,
  impliedTypes,
  KEYWORDS,
  PROPERTY_KEYWORDS,
  readSchema,
  REFERRING_KEYWORDS,
  SCHEMA_CHILDREN,
} from './Schemas';
import type { NamedSchemas } from './Schemas';
import { TYPE_WORDS } from './Shapes';
import { literalValue, plainValue } from './Values';
import type { DiagnosticCode, DiagnosticSeverity } from './Diagnostics';

/** What checking schema blocks needs from the validation of the whole script. */
export type SchemaHost<P> = {
  report(code: DiagnosticCode, message: string, location: SourceLocation | null, severity?: DiagnosticSeverity): void;
  readonly formats: SchemaFormats;
  readonly named: NamedSchemas;
  /** Checks a reference to a named schema, as other references are checked (DSL-060). */
  checkReference(reference: IdReference): void;
  /**
   * Checks the value of an entry that the manifest declares, such as a
   * `Result`'s `resolver`, or the condition of a rule, at the place given.
   */
  visitDeclared(
    name: string,
    value: AttributeValue,
    property: ManifestSchema,
    place: P,
    location: SourceLocation | null,
  ): void;
};

/** How a root schema block may be written, from the manifest (CORE-018). */
export type RootOptions = {
  /** It may give `Rules` (WF-045). */
  rules: boolean;
  /** It may give no schema at all, such as a workflow's `Result` that only resolves. */
  optional: boolean;
  /** It is a named schema, written `Schema(name)` in the service's `Schemas`. */
  named: boolean;
};

// The entries of a rule (WF-045).
const RULE_ENTRIES = 'condition, error, when, path';

// A rule's condition is evaluated for each run, after the schema check.
const CONDITION: ManifestSchema = { 'x-tessere': { expression: 'runtime' } };

const COUNTS = new Set(['minLength', 'maxLength', 'minItems', 'maxItems']);
const BOUNDS = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']);
const TEXTS = new Set(['title', 'description', 'pattern', 'format', 'name']);
const FLAGS = new Set(['nullable', 'sensitive', 'uniqueItems', 'additionalProperties', 'required']);

// The entries of the schema language that its notation writes (DSL-116),
// which a script doesn't write itself, with what it writes instead.
const NOTATION: Readonly<Record<string, string>> = {
  type: "A schema writes its type after a colon, as in name: string or Params: string, not as 'type'",
  format: "A schema writes a format as its type, after a colon, as in email: email, not as 'format'",
  enum: 'A schema writes the values of an enum as its type, after a colon, as in country: "NL" | "DE", not as \'enum\'',
  required: "A property is required unless a ? follows its name, as in name?: string, so it takes no 'required'",
  default: "A property's default follows its type, as in shout: boolean = false, not 'default'",
  name: 'A property is named by its key, quoted if need be, as in "@type": string, not by \'name\'',
  Properties: "A schema's properties are written below it, one on each line, as in name: string, not in Properties",
  Property: "A schema's properties are written below it, one on each line, as in name: string, not as Property blocks",
  Items: 'The items of a list are written as a - item below it, as in - string, or as [string], not in Items',
};

// The keywords a script writes in a schema (DSL-116).
const WRITTEN_KEYWORDS = Object.keys(KEYWORDS).filter((name) => !['type', 'format', 'enum'].includes(name));

// How a schema of each kind gives its type, for the diagnostic of one that
// gives none.
function typeExample(node: Node, label: string, kind: 'root' | 'property' | 'items'): string {
  if (kind === 'property') {
    return `${label} needs a type, as in ${node.id ?? 'name'}: string`;
  }
  if (kind === 'items') {
    return node.name === 'Values'
      ? `${label} need a type, as in map(number), or Values: number`
      : `${label} need a type, as in - string, or [string]`;
  }
  return `${label} needs a type: properties below it, as in name: string, or a type after it, as in ${node.name}: string`;
}

// How a diagnostic names the values of a type, as in "applies to strings".
const PLURALS: Readonly<Record<SchemaType, string>> = {
  string: 'strings',
  number: 'numbers',
  integer: 'integers',
  boolean: 'true and false',
  object: 'objects',
  array: 'lists',
  map: 'maps',
  any: 'any value',
};

function plural(type: SchemaType): string {
  return PLURALS[type];
}

function listOf(names: Iterable<string>): string {
  return [...names].join(', ') || 'none';
}

function hasReservedKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasReservedKey);
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return Object.hasOwn(value, SERVICE_MODEL_VALUE_KEY) || Object.values(value).some(hasReservedKey);
}

/**
 * Checks the schema blocks of a script (DSL-115 to DSL-121): their entries,
 * types and keywords, their properties and rules, and that their defaults
 * and examples match them.
 */
export class SchemaValidation<P> {
  private errors = 0;

  constructor(private readonly host: SchemaHost<P>) {}

  private report(code: DiagnosticCode, message: string, location: SourceLocation | null): void {
    this.errors += 1;
    this.host.report(code, message, location);
  }

  /**
   * Checks a block that a manifest marks as a schema, such as a workflow's
   * `Params`, or a named schema in the service's `Schemas`.
   *
   * @param property The manifest's property, whose `properties` are the
   *   block's own entries, such as a `Result`'s `resolver`.
   * @param place Where the block is, for the values the manifest declares.
   */
  root(node: Node, property: ManifestSchema, place: P, options: RootOptions): void {
    const label = options.named ? `Schema(${node.id ?? ''})` : node.name;
    if (options.named) {
      if (node.name !== 'Schema') {
        this.report(
          'DSL_UNKNOWN_TYPE',
          `Schemas holds Schema blocks, as in Schema(address), not ${node.name}`,
          node.location,
        );
      }
      if (node.reference) {
        this.report(
          'DSL_NOT_ALLOWED',
          `${node.name}(@${node.id ?? ''}) can't stand for another schema: refer to it as its type, as in name: @${node.id ?? ''}`,
          node.location,
        );
        return;
      }
      if (node.id === null) {
        this.report('DSL_ID_REQUIRED', 'A named schema needs a name, as in Schema(address)', node.location);
      }
    } else if (node.id !== null) {
      this.report('DSL_ID_REQUIRED', `${node.name} does not take an id`, node.location);
    }

    const declared = property.properties ?? {};
    const own = (name: string): boolean => Object.hasOwn(declared, name);
    this.rejectNotation(node, own);
    if (node.optional) {
      this.report(
        'DSL_INVALID_VALUE',
        `${label} can't be optional: only a property can, as in name?: string`,
        node.location,
      );
    }
    for (const attribute of node.attributes) {
      const entry = own(attribute.name) ? declared[attribute.name] : undefined;
      if (entry !== undefined) {
        this.host.visitDeclared(attribute.name, attribute.value, entry, place, attribute.location);
      }
    }
    const rules = node.children.find((child) => child.name === 'Rules');
    if (rules !== undefined) {
      if (!options.rules) {
        this.report(
          'DSL_UNKNOWN_ATTRIBUTE',
          `${label} takes no Rules: only the Params of a workflow or an agent do`,
          rules.location,
        );
      } else if (rules.kind !== NodeKind.Collection) {
        this.report('DSL_UNKNOWN_ATTRIBUTE', 'Rules holds Rule blocks, indented below it', rules.location);
      } else {
        this.checkRules(rules, place, readSchema(node, this.host.named, this.host.formats));
      }
    }

    if (!hasSchemaEntries(node)) {
      if (!options.optional) {
        this.report('DSL_MISSING_REQUIRED', typeExample(node, label, 'root'), node.location);
      }
      this.checkUnknown(node, label, 'root', own);
      return;
    }
    this.block(node, label, 'root', own);
  }

  // The entries of one schema block, and the blocks inside it.
  private block(
    node: Node,
    label: string,
    kind: 'root' | 'property' | 'items',
    own: (name: string) => boolean = () => false,
  ): void {
    const before = this.errors;
    this.rejectNotation(node, own);
    this.checkDuplicates(node, label);
    this.checkUnknown(node, label, kind, own);
    for (const attribute of node.attributes) {
      if (
        Object.hasOwn(KEYWORDS, attribute.name) ||
        (kind === 'property' && (PROPERTY_KEYWORDS as readonly string[]).includes(attribute.name))
      ) {
        this.checkKeyword(attribute);
      }
    }
    for (const child of node.children) {
      if (child.name === 'Properties' && child.kind === NodeKind.Collection) {
        this.checkProperties(child, label);
      } else if ((child.name === 'Items' || child.name === 'Values') && child.kind === NodeKind.Instance) {
        this.checkInner(child, label);
      }
    }
    this.checkType(node, label, kind);
    if (this.errors === before) {
      this.checkLiterals(node, kind);
    }
  }

  // The entries of the schema language that its notation writes, such as
  // `type` or a Property block, written by the script instead: each is
  // reported with what to write, and left out of the other checks. A root
  // block's own entries, which its manifest declares, are not.
  private rejectNotation(node: Node, own: (name: string) => boolean): void {
    const written = (entry: Attribute | Node): boolean => {
      const message = entry.synthetic || own(entry.name) ? undefined : NOTATION[entry.name];
      if (message !== undefined) {
        this.report('DSL_UNKNOWN_ATTRIBUTE', message, entry.location);
      }
      return message !== undefined;
    };
    node.attributes = node.attributes.filter((attribute) => !written(attribute));
    node.children = node.children.filter((child) => !written(child));
  }

  private checkDuplicates(node: Node, label: string): void {
    const seen = new Set<string>();
    for (const { name, location } of [...node.attributes, ...node.children]) {
      if (seen.has(name) && name === 'Items') {
        this.report(
          'DSL_INVALID_VALUE',
          `A list has one schema for its items, but ${label} gives more than one: a - item, or [T], not both or two`,
          location,
        );
      } else if (seen.has(name)) {
        this.report('DSL_DUPLICATE_NAME', `'${name}' appears more than once in ${label}`, location);
      }
      seen.add(name);
    }
  }

  // Entries the schema language doesn't have here.
  private checkUnknown(
    node: Node,
    label: string,
    kind: 'root' | 'property' | 'items',
    own: (name: string) => boolean,
  ): void {
    const available = [...WRITTEN_KEYWORDS, 'Values', ...(kind === 'root' ? ['Rules'] : [])];
    for (const { name, location } of node.attributes) {
      if (
        own(name) ||
        Object.hasOwn(KEYWORDS, name) ||
        (kind === 'property' && (PROPERTY_KEYWORDS as readonly string[]).includes(name))
      ) {
        continue;
      }
      this.report('DSL_UNKNOWN_ATTRIBUTE', `${label} has no '${name}'. Available: ${listOf(available)}`, location);
    }
    for (const child of node.children) {
      const { name, location } = child;
      if (own(name) || (kind === 'root' && name === 'Rules')) {
        continue;
      }
      if ((name === 'Items' || name === 'Values') && child.kind !== NodeKind.Instance) {
        this.report('DSL_UNKNOWN_ATTRIBUTE', `'${name}' is written as a block, with its schema below it`, location);
      } else if (!Object.hasOwn(SCHEMA_CHILDREN, name)) {
        this.report('DSL_UNKNOWN_ATTRIBUTE', `${label} has no '${name}'. Available: ${listOf(available)}`, location);
      }
    }
  }

  // A keyword's value: plain, and of the kind the keyword takes. `type` may
  // refer to a named schema.
  private checkKeyword({ name, value, location, synthetic }: Attribute): void {
    if (name === 'type' && value instanceof IdReference) {
      this.host.checkReference(value);
      return;
    }
    if (!this.isPlain(name, value, location)) {
      return;
    }
    const plain = plainValue(value);
    const fail = (expected: string): void => {
      this.report('DSL_INVALID_VALUE', `'${name}' must be ${expected}`, location);
    };
    if (name === 'type') {
      if (typeof plain !== 'string' || !(SCHEMA_TYPES as readonly string[]).includes(plain)) {
        fail(`one of ${listOf(SCHEMA_TYPES)}, or a named schema, as in @address`);
      }
    } else if (COUNTS.has(name)) {
      if (!Number.isInteger(plain) || (plain as number) < 0) {
        fail('an integer, 0 or more');
      }
    } else if (BOUNDS.has(name)) {
      if (typeof plain !== 'number') {
        fail('a number');
      }
    } else if (FLAGS.has(name)) {
      if (typeof plain !== 'boolean') {
        fail('true or false');
      }
    } else if (TEXTS.has(name)) {
      if (typeof plain !== 'string' || plain === '') {
        fail('a string that is not empty');
      } else if (name === 'pattern') {
        this.checkPattern(plain, location);
      } else if (name === 'format' && !formatNames(this.host.formats).includes(plain)) {
        if (synthetic) {
          const list = ['array', 'list'].includes(plain)
            ? ': a list is written with a - item below it, or as [string]'
            : '';
          this.report(
            'DSL_INVALID_VALUE',
            `'${plain}' is not a type${list}. Types: ${listOf(TYPE_WORDS)}; formats: ${listOf(formatNames(this.host.formats))}; or a named schema, as in @address`,
            location,
          );
        } else {
          fail(`one of the formats there are: ${listOf(formatNames(this.host.formats))}`);
        }
      }
    } else if (name === 'enum') {
      if (!Array.isArray(plain) || enumType(plain) === undefined) {
        if (synthetic) {
          this.report(
            'DSL_INVALID_VALUE',
            'The values of an enum, joined by |, must all be strings, or all integers',
            location,
          );
        } else {
          fail('a list of strings, or of integers, all of one type');
        }
      }
    } else if (name === 'examples') {
      if (!Array.isArray(plain)) {
        fail('a list of values');
      }
    }
  }

  private checkPattern(pattern: string, location: SourceLocation | null): void {
    try {
      wholePattern(pattern);
    } catch (error) {
      this.report(
        'DSL_INVALID_VALUE',
        `'pattern' is not a valid regular expression: ${(error as Error).message}`,
        location,
      );
    }
  }

  // A value written as plain data, without expressions, placeholders or
  // references, as the schema language takes it.
  private isPlain(name: string, value: AttributeValue, location: SourceLocation | null): boolean {
    let what: string | undefined;
    if (value instanceof Expression || value instanceof Template) {
      what = 'An expression';
    } else if (
      value instanceof EnvPlaceholder ||
      value instanceof SecretPlaceholder ||
      value instanceof FilePlaceholder
    ) {
      what = 'A placeholder';
    } else if (value instanceof IdReference) {
      what = 'A reference';
    } else if (plainValue(value) === undefined) {
      what = 'An expression, placeholder or reference';
    }
    if (what !== undefined) {
      this.report(
        'DSL_NOT_ALLOWED',
        `${what} is not allowed in '${name}': a schema is written as plain values`,
        location,
      );
      return false;
    }
    if (hasReservedKey(plainValue(value))) {
      this.report(
        'DSL_NOT_ALLOWED',
        `'${SERVICE_MODEL_VALUE_KEY}' is reserved by Tessere and cannot be used as a key`,
        location,
      );
      return false;
    }
    return true;
  }

  // The type a block gives agrees with the types its keywords imply, and a
  // block that refers to a named schema adds only what it may.
  private checkType(node: Node, label: string, kind: 'root' | 'property' | 'items'): void {
    const given = node.attributes.find(({ name }) => name === 'type');
    const implied = impliedTypes(node, this.host.formats);
    if (given?.value instanceof IdReference) {
      const reference = given.value;
      for (const { name, location } of node.attributes) {
        if (!REFERRING_KEYWORDS.includes(name) && !(PROPERTY_KEYWORDS as readonly string[]).includes(name)) {
          this.report(
            'DSL_INVALID_VALUE',
            `A schema that refers to @${reference.id} can only add ${listOf(REFERRING_KEYWORDS.slice(1))}: '${name}' belongs in the named schema`,
            location,
          );
        }
      }
      for (const { name, location } of node.children) {
        if (Object.hasOwn(SCHEMA_CHILDREN, name)) {
          this.report(
            'DSL_INVALID_VALUE',
            `A schema that refers to @${reference.id} can't add ${name}: it belongs in the named schema`,
            location,
          );
        }
      }
      return;
    }
    const type = typeof given?.value === 'string' ? literalValue(given.value) : undefined;
    if (typeof type === 'string' && (SCHEMA_TYPES as readonly string[]).includes(type)) {
      for (const { type: other, entry } of implied) {
        if (!compatible(type as SchemaType, other)) {
          this.report(
            'DSL_INVALID_VALUE',
            `'${entry}' applies to ${plural(other)}, not to ${plural(type as SchemaType)}`,
            this.locationOf(node, entry),
          );
        }
      }
      return;
    }
    if (given !== undefined) {
      return;
    }
    const [first] = implied;
    if (first === undefined) {
      // A type word that names no type or format is reported as such.
      if (!node.attributes.some(({ name, synthetic }) => synthetic && name === 'format')) {
        this.report('DSL_MISSING_REQUIRED', typeExample(node, label, kind), node.location);
      }
      return;
    }
    for (const { type: other, entry } of implied.slice(1)) {
      if (!compatible(first.type, other)) {
        this.report(
          'DSL_INVALID_VALUE',
          `'${first.entry}' applies to ${plural(first.type)} and '${entry}' to ${plural(other)}, so ${label} can't have both`,
          this.locationOf(node, entry),
        );
      }
    }
  }

  private locationOf(node: Node, entry: string): SourceLocation | null {
    const found = [...node.attributes, ...node.children].find(({ name }) => name === entry);
    return found?.location ?? node.location;
  }

  // A property's default, and a schema's examples, match the schema. A
  // property with a default can't also be required.
  private checkLiterals(node: Node, kind: 'root' | 'property' | 'items'): void {
    const schema = readSchema(node, this.host.named, this.host.formats);
    if (schema === undefined) {
      return;
    }
    const attribute = (name: string): Attribute | undefined => node.attributes.find((each) => each.name === name);
    const fallback = kind === 'property' ? attribute('default') : undefined;
    if (fallback !== undefined) {
      if (node.optional) {
        this.report(
          'DSL_INVALID_VALUE',
          `'${node.id ?? ''}' has a default, which makes it optional already: leave out the ?`,
          fallback.location,
        );
      }
      const checked = checkValue(schema, plainValue(fallback.value), { formats: this.host.formats, what: "'default'" });
      if (!checked.ok) {
        this.report('DSL_INVALID_VALUE', checked.problems.map(({ message }) => message).join('; '), fallback.location);
      }
    }
    const examples = attribute('examples');
    const values = examples === undefined ? undefined : plainValue(examples.value);
    if (Array.isArray(values)) {
      values.forEach((example, index) => {
        const checked = checkValue(schema, example, { formats: this.host.formats, what: `Example ${index + 1}` });
        if (!checked.ok) {
          this.report(
            'DSL_INVALID_VALUE',
            checked.problems.map(({ message }) => message).join('; '),
            examples?.location ?? null,
          );
        }
      });
    }
  }

  // An object's properties, written `name: type` and read into Property(name)
  // blocks (DSL-116), with names unique in their object.
  private checkProperties(collection: Node, label: string): void {
    const names = new Set<string>();
    for (const member of collection.children) {
      if (member.kind !== NodeKind.Instance) {
        continue;
      }
      if (member.name !== 'Property') {
        this.report('DSL_UNKNOWN_TYPE', `Properties holds Property blocks, not ${member.name}`, member.location);
        continue;
      }
      if (member.reference) {
        this.report(
          'DSL_NOT_ALLOWED',
          `Property(@${member.id ?? ''}) can't stand for another property: write the property, as in name: @${member.id ?? ''}`,
          member.location,
        );
        continue;
      }
      if (member.id === null) {
        this.report('DSL_ID_REQUIRED', 'A property needs a name, as in name: string', member.location);
        continue;
      }
      const renamed = member.attributes.find(({ name }) => name === 'name')?.value;
      const plain = renamed === undefined ? undefined : plainValue(renamed);
      const name = typeof plain === 'string' ? plain : member.id;
      if (names.has(name)) {
        this.report(
          'DSL_DUPLICATE_NAME',
          `The property '${name}' is declared more than once in ${label}`,
          member.location,
        );
      }
      names.add(name);
      this.block(member, `'${name}'`, 'property');
    }
  }

  // The schema of a list's items, its `- item` or `[T]`, or of a map's
  // values, `map(T)` or its Values: a schema block without an id.
  private checkInner(node: Node, owner: string): void {
    const label = `The ${node.name === 'Values' ? 'values' : 'items'} of ${owner}`;
    if (node.id !== null) {
      this.report('DSL_ID_REQUIRED', `${node.name} does not take an id`, node.location);
    }
    if (node.optional) {
      this.report(
        'DSL_INVALID_VALUE',
        `${label} can't be optional: only a property can, as in name?: string`,
        node.location,
      );
    }
    if (!hasSchemaEntries(node)) {
      this.report('DSL_MISSING_REQUIRED', typeExample(node, label, 'items'), node.location);
      return;
    }
    this.block(node, label, 'items');
  }

  // The rules of a block's Params (WF-045): `Rule(name)` blocks, each with a
  // condition, evaluated for each run, and an error of plain values whose
  // attributes are the script's own.
  private checkRules(collection: Node, place: P, params: Schema | undefined): void {
    const ids = new Set<string>();
    for (const rule of collection.children) {
      if (rule.kind !== NodeKind.Instance) {
        continue;
      }
      if (rule.name !== 'Rule' || rule.reference) {
        this.report(
          'DSL_UNKNOWN_TYPE',
          `Rules holds Rule blocks, each with a condition and an error, not ${rule.name}`,
          rule.location,
        );
        continue;
      }
      if (rule.id === null) {
        this.report('DSL_ID_REQUIRED', 'A rule needs a name, as in Rule(in-order)', rule.location);
      } else if (ids.has(rule.id)) {
        this.report('DSL_DUPLICATE_ID', `The rule '${rule.id}' is declared more than once in Rules`, rule.location);
      } else {
        ids.add(rule.id);
      }
      this.checkDuplicates(rule, `Rule(${rule.id ?? ''})`);
      for (const { name, value, location } of rule.attributes) {
        if (name === 'condition') {
          this.host.visitDeclared(name, value, CONDITION, place, location);
        } else if (name === 'error') {
          this.checkError(value, location);
        } else if (name === 'when' || name === 'path') {
          this.checkRulePaths(name, value, location, params);
        } else {
          this.report(
            'DSL_UNKNOWN_ATTRIBUTE',
            `Rule(${rule.id ?? ''}) has no '${name}'. Available: ${RULE_ENTRIES}`,
            location,
          );
        }
      }
      for (const child of rule.children) {
        this.report(
          'DSL_UNKNOWN_ATTRIBUTE',
          `Rule(${rule.id ?? ''}) has no '${child.name}'. Available: ${RULE_ENTRIES}`,
          child.location,
        );
      }
      for (const required of ['condition', 'error']) {
        if (!rule.attributes.some(({ name }) => name === required)) {
          this.report('DSL_MISSING_REQUIRED', `Rule(${rule.id ?? ''}) is missing '${required}'`, rule.location);
        }
      }
    }
  }

  // A rule's `when`, a path or a list of paths, and its `path`, one path:
  // each must name a parameter, through the properties of objects. A `when`
  // that names a parameter always given, required or with a default at each
  // step, and never null, has no effect.
  private checkRulePaths(
    name: 'when' | 'path',
    value: AttributeValue,
    location: SourceLocation | null,
    params: Schema | undefined,
  ): void {
    if (!this.isPlain(name, value, location)) {
      return;
    }
    const plain = plainValue(value);
    const texts: unknown[] = name === 'when' && Array.isArray(plain) ? plain : [plain];
    if (texts.length === 0 || !texts.every((text): text is string => typeof text === 'string')) {
      this.report(
        'DSL_INVALID_VALUE',
        name === 'when'
          ? `'when' must be the path of a parameter, as in when = "account.number", or a list of them`
          : `'path' must be the path of a parameter, as in path = "account.number"`,
        location,
      );
      return;
    }
    for (const text of texts) {
      const keys = parsePath(text);
      if (keys === undefined) {
        this.report(
          'DSL_INVALID_VALUE',
          `'${text}' in '${name}' is not a path: write it as an expression reads it, such as account.number or headers["x-id"]`,
          location,
        );
        continue;
      }
      if (params === undefined) {
        continue;
      }
      const target = findPath(params, keys);
      if (!target.ok) {
        const owner = target.at === '' ? 'params' : `params.${target.at}`;
        this.report(
          target.code === 'unknown' ? 'DSL_UNKNOWN_PROPERTY' : 'DSL_INVALID_VALUE',
          target.code === 'unknown'
            ? `'${name}' names '${formatPath(keys)}', but ${owner} has no '${target.key}'. Available: ${listOf(target.available)}`
            : `'${name}' names '${formatPath(keys)}', but ${owner} is not an object, so it has no '${target.key}'`,
          location,
        );
        continue;
      }
      const always =
        !target.open &&
        target.properties.every(
          (property) => (property.required === true || hasDefault(property)) && property.schema.nullable !== true,
        );
      if (name === 'when' && always) {
        this.host.report(
          'DSL_NO_EFFECT',
          `'${text}' is always given by the time rules run, since it is required or has a default, so 'when' has no effect`,
          location,
          'warning',
        );
      }
    }
  }

  private checkError(value: AttributeValue, location: SourceLocation | null): void {
    if (!(value instanceof ObjectValue)) {
      this.report(
        'DSL_INVALID_VALUE',
        "A rule's 'error' must be an object: write error alone on its line, with its entries below it",
        location,
      );
      return;
    }
    this.isPlain('error', value, location);
  }
}
