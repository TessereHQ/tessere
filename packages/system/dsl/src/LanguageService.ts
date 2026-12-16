import { dependenciesOf, fieldSchemaOf, linkManifest, propertyOf, selectorsOf } from '@tessere/manifest';
import type {
  ComponentSelector,
  Manifest,
  ManifestSchema,
  ManifestType,
  SchemaField,
  TypeTable,
} from '@tessere/manifest';
import { basename, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  acceptedTypes,
  enter as enterScope,
  eventNamesOf,
  formOf,
  idTakenBy,
  isDeclared,
  membersOf,
  placeOf,
} from './Context';
import type { Place as Scope } from './Context';
import { findType, isReferenceRule } from './Definitions';
import type { ScriptDefinition } from './Definitions';
import type { DistributionExport } from './Export';
import { inlineCollections, isInline, SCHEMA_BLOCK } from './Inline';
import { ListValue, NodeKind, ObjectValue } from './Node';
import type { Attribute, AttributeValue, Node, Position, SourceLocation, TypeExpression } from './Node';
import { Parser } from './Parser';
import type { ExpressionScans } from './Tokenizer';

// What an editor shows of a script, from the distribution's manifests: the
// documentation of what is under the cursor, what may be written there, and
// an outline of a file's blocks. The block under the cursor is found from the
// indentation of the lines above it, which is a script's structure (DSL-032),
// so that hover and completion work in a script that doesn't parse, as one
// being written often doesn't; an outline is of the blocks that can be read
// (DSL-101). Types are looked up as the validator looks them up, and what may
// go where is decided by the rules they share (`Context.ts`), so that
// completion never offers what the validator rejects.

/** A position in a script, zero-based, with columns in UTF-16 code units. */
export type HoverPosition = {
  readonly line: number;
  readonly column: number;
};

/** What a hover shows, as Markdown, and the word it is about. */
export type Hover = {
  readonly contents: string;
  readonly line: number;
  /** The columns of the word, its start included and its end not. */
  readonly start: number;
  readonly end: number;
};

export type LanguageServiceOptions = {
  /** The distribution's component packages, each with its manifest. */
  readonly components: readonly { readonly package?: string | undefined; readonly manifest: Manifest }[];
  /**
   * How each of the distribution's engines is scanned for the end of an
   * expression (DSL-090). Without it, every expression is scanned as code.
   */
  readonly expressions?: ExpressionScans | undefined;
  /**
   * The types of the root blocks of files, such as `Service` and
   * `TestSuite`, which completion offers first at the top of a file.
   */
  readonly roots?: readonly string[] | undefined;
};

/**
 * What may be written at a position: an entry of a block, a block of a
 * collection, a value, an id, or the path of an import.
 */
export type Completion = {
  /** What the list shows, and what typing filters it by, such as `Routes`, `port`, `"GET"` or `@check`. */
  readonly label: string;
  readonly kind: 'block' | 'collection' | 'child' | 'attribute' | 'schema' | 'value' | 'reference' | 'file';
  /** A few words beside the label, such as the kind of a block's type, or whether an entry is required. */
  readonly detail: string | undefined;
  /**
   * What is written, as a snippet: `$1`, `${1:text}` and `${1|a,b|}` are its
   * tab stops, `$0` where it ends, and the lines after its first are
   * indented relative to the first.
   */
  readonly insert: string;
  /** The columns of the position's line that it replaces, its start included and its end not. */
  readonly start: number;
  readonly end: number;
  /** Sorts the list: required entries first, then the others, in the order the manifest gives them. */
  readonly order: string;
  /** Whether to complete again after it, as after `@`, to choose an id. */
  readonly again: boolean;
  /** Its documentation, in Markdown, made only when it is asked for. */
  readonly documentation: () => string | undefined;
};

/** An id at a position: in a header, `Type(id)` or `Type(@id)`, or a reference, `@id`. */
export type IdAt = {
  readonly id: string;
  /** Whether it refers to another block's id, rather than giving its block one. */
  readonly reference: boolean;
  /** The type of the block whose header it is in, or undefined for an `@id` value. */
  readonly type: string | undefined;
  /** The columns of the id, without an `@`, its start included and its end not. */
  readonly start: number;
  readonly end: number;
};

/** A path to a file that a script names: an import's, or a file placeholder's, such as `%json("rates.json")%`. */
export type FileLink = {
  readonly path: string;
  readonly line: number;
  /** The columns of the path, between its quotes. */
  readonly start: number;
  readonly end: number;
};

/**
 * A word that the editor's grammar, which reads a line at a time, can't tell
 * the kind of: a key of an object written alone on its line, which it would
 * take for a block if it starts upper-case, or for a string if it is quoted
 * after a list's `- ` (DSL-128).
 */
export type SemanticToken = {
  readonly line: number;
  readonly start: number;
  readonly length: number;
  readonly type: 'property';
};

/** What completion needs beyond a file's text, each read only when it is needed. */
export type CompletionContext = {
  /** The definitions of the scripts that hold the file, which its references can name (DSL-062). */
  readonly definitions?: (() => Promise<readonly ScriptDefinition[]>) | undefined;
  /** The script files an import in the file can name, relative to its directory, such as `./workflows/quote.tess`. */
  readonly importable?: (() => Promise<readonly string[]>) | undefined;
};

/**
 * A block of a file, for an outline: a block, a collection or a child as its
 * header writes it, or a property of a schema, with what is inside it.
 */
export type OutlineSymbol = {
  /** As written: `Route(price)`, `Routes`, or a property's name, `sku?`. */
  readonly name: string;
  /** What the manifests say it is, or `unknown`, where they don't say. */
  readonly kind: 'block' | 'collection' | 'child' | 'schema' | 'property' | 'unknown';
  /** The kind of a block's type, such as `listener`, or the type of a property, such as `string`. */
  readonly detail: string | undefined;
  /** From the start of its header to the end of its body. */
  readonly start: Position;
  readonly end: Position;
  /** Its header, or a property's line. */
  readonly header: { readonly start: Position; readonly end: Position };
  readonly children: readonly OutlineSymbol[];
};

// Where an entry is, as the lines above it lead to it, with what the
// validator knows there (`scope`), such as whether an expression may be
// written.
type Place =
  | {
      readonly kind: 'block';
      readonly name: string;
      readonly type: ManifestType;
      readonly tables: readonly TypeTable[];
      readonly scope: Scope;
    }
  | { readonly kind: 'data'; readonly name: string; readonly schema: ManifestSchema; readonly scope: Scope }
  | {
      readonly kind: 'collection';
      readonly name: string;
      readonly property: ManifestSchema;
      readonly tables: readonly TypeTable[];
      readonly scope: Scope;
    }
  | { readonly kind: 'opaque' };

// What an entry is, in the place that holds it.
type Entry =
  | {
      readonly kind: 'block';
      readonly place: Extract<Place, { kind: 'block' }>;
      /** The inline collection it is written in, directly in a body (DSL-126). */
      readonly inline?: string | undefined;
      /** The collection that holds it, if that collection requires an id of every block (DSL-109). */
      readonly ids?: string | undefined;
    }
  | { readonly kind: 'child'; readonly name: string; readonly property: ManifestSchema; readonly required: boolean }
  | {
      readonly kind: 'collection';
      readonly name: string;
      readonly property: ManifestSchema;
      readonly required: boolean;
      readonly tables: readonly TypeTable[];
    }
  | {
      readonly kind: 'attribute';
      readonly name: string;
      readonly schema: ManifestSchema;
      readonly required: boolean;
      /** The schema of the block, or the object, it belongs to, for the rules it keeps to (CORE-018). */
      readonly owner?: ManifestSchema;
    }
  | { readonly kind: 'schema'; readonly name: string; readonly property: ManifestSchema };

// The start of a line: its indentation, the dash of a list's item, and its
// first name, an identifier or a quoted key.
const START = /^( *)(-\s+)?([A-Za-z_][\w-]*|"[^"\n]*"|'[^'\n]*')/;

// The most types of a kind that an entry names, before it says how many more.
const LISTED = 8;

// Whether each line starts a structural line: not blank, not a comment, and
// not inside a comment or an expression that an earlier line opened.
function structural(lines: readonly string[]): boolean[] {
  return scanLines(lines).starts;
}

// Which lines start a structural line, and which start inside a comment or
// an expression that an earlier line opened.
function scanLines(lines: readonly string[]): { starts: boolean[]; inside: boolean[] } {
  const result: boolean[] = [];
  const insides: boolean[] = [];
  let depth = 0;
  let comment = false;
  let template = false;
  for (const line of lines) {
    const inside = depth > 0 || comment || template;
    let quote: string | undefined = template ? '`' : undefined;
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      const next = line[i + 1];
      if (comment) {
        if (char === '*' && next === '/') {
          comment = false;
          i += 1;
        }
      } else if (quote !== undefined) {
        if (char === '\\') {
          i += 1;
        } else if (char === quote) {
          quote = undefined;
        }
      } else if (char === '"' || char === "'" || (char === '`' && depth > 0)) {
        quote = char;
      } else if (char === '/' && next === '*') {
        comment = true;
        i += 1;
      } else if (char === '/' && next === '/') {
        break;
      } else if (char === '{' && next === '{') {
        depth += 1;
        i += 1;
      } else if (char === '}' && next === '}' && depth > 0) {
        depth -= 1;
        i += 1;
      }
    }
    // Only a template literal inside an expression goes on past its line.
    template = quote === '`' && depth > 0;
    const trimmed = line.trim();
    result.push(!inside && trimmed !== '' && !trimmed.startsWith('//') && !trimmed.startsWith('/*'));
    insides.push(inside);
  }
  return { starts: result, inside: insides };
}

function unquote(name: string): string {
  return /^["']/.test(name) ? name.slice(1, -1) : name;
}

function code(text: string): string {
  return `\`${text}\``;
}

function literal(value: unknown): string {
  return code(JSON.stringify(value));
}

// Text that goes in a cell of a Markdown table. A `|` would end the cell, so
// it is escaped, and so are the backslashes just before one, which would
// otherwise escape each other and leave the `|` to end the cell. Other
// backslashes stay as they are, since a code span shows them as written.
function cell(text: string): string {
  const parts = text.split('|');
  const escaped = parts.map((part, index) => {
    if (index === parts.length - 1) {
      return part;
    }
    let start = part.length;
    while (start > 0 && part[start - 1] === '\\') {
      start -= 1;
    }
    return part.slice(0, start) + part.slice(start).repeat(2);
  });
  return escaped.join('\\|').replace(/\s*\n\s*/g, ' ');
}

// Where the value being written starts: after the last space, `[` or `,`.
// Found with a loop, since /[^\s[,]*$/ takes time quadratic in a long run of
// other characters that one of them follows.
function valueStart(written: string): number {
  let start = written.length;
  while (start > 0 && !/[\s[,]/.test(written[start - 1] ?? '')) {
    start -= 1;
  }
  return start;
}

// An entry's name, marked `!` if it is required, and `?` if it isn't, as a
// script's schemas mark a property that isn't required (DSL-117).
function marked(name: string, required: boolean): string {
  return `${name}${required ? '!' : '?'}`;
}

// What a data child takes: the attributes it declares, each marked, or, for
// one that declares none, what its schema says of it.
function childTakes(property: ManifestSchema): string {
  const keys = Object.keys(property.properties ?? {});
  if (keys.length > 0) {
    return keys.map((key) => code(marked(key, property.required?.includes(key) === true))).join(', ');
  }
  const open = property.additionalProperties !== false ? 'any attributes' : 'no attributes';
  const { type: _type, ...rest } = property;
  return [open, describeSchema(rest)].filter((part) => part !== '').join(', ');
}

// What an entry takes, then what its manifest says of it.
function described(takes: string, schema: ManifestSchema): string {
  return [takes, schema.description].filter((part) => part !== undefined && part !== '').join(' — ');
}

// A row of an entries' table: the entry, its cells after its name, and the
// entries it holds, if they have rows of their own.
type Row = {
  readonly name: string;
  readonly required: boolean;
  readonly cells: readonly string[];
  readonly nested?: readonly Row[];
};

// The collections, by their paths, that require an id of each block of a
// type they hold, and those that refuse one, whatever its type's rule (DSL-109).
type IdRules = { readonly required: string[]; readonly refused: string[] };

// Rows in the order a table shows them: the required ones first, each
// followed by those nested in it.
function inOrder(rows: readonly Row[]): Row[] {
  return [...rows.filter(({ required }) => required), ...rows.filter(({ required }) => !required)].flatMap((row) => [
    row,
    ...inOrder(row.nested ?? []),
  ]);
}

// A Markdown table of entries, the required ones first, each group in the
// order the manifest declares them, with every column aligned left, since a
// hover would center the headings otherwise, and the names in bold code.
// Empty for no entries.
function tableOf(headings: readonly string[], rows: readonly Row[]): string {
  if (rows.length === 0) {
    return '';
  }
  return [
    `| ${headings.join(' | ')} |`,
    `| ${headings.map(() => ':---').join(' | ')} |`,
    ...inOrder(rows).map(
      ({ name, required, cells }) => `| ${[`**${code(marked(name, required))}**`, ...cells.map(cell)].join(' | ')} |`,
    ),
  ].join('\n');
}

// A hover: its summary, in paragraphs, then each of its tables after a
// line, so that the tables don't run into the text, or into each other. A
// hover's line has no space below it, and a table none above it, so an empty
// paragraph after the line, a non-breaking space, keeps the table clear of it.
const SEPARATOR = '\n\n---\n\n&nbsp;\n\n';

function hoverText(summary: readonly (string | undefined)[], tables: readonly string[] = []): string {
  const paragraphs = summary.filter((part): part is string => part !== undefined && part !== '');
  const sections = tables.filter((table) => table !== '');
  return [paragraphs.join('\n\n'), ...sections].join(SEPARATOR);
}

// Whether each block of a collection needs an id, whatever its type's id rule (DSL-109).
function eachWithId(property: ManifestSchema): string {
  return property.items?.['x-tessere']?.id === 'required' ? ', each with an id' : '';
}

function isSchemaBlock(property: ManifestSchema): boolean {
  return property['x-tessere']?.schema !== undefined || property.items?.['x-tessere']?.schema !== undefined;
}

/**
 * What a schema says of a value, in a few words, such as `integer, 1 to 65535, default 8080`.
 *
 * @param listed The most values of an `enum` that it names.
 */
export function describeSchema(schema: ManifestSchema, listed = LISTED): string {
  return describeWith(schema, listed, (items) => describeSchema(items, listed));
}

// What a schema says of a value, with `item` saying what each value of a list is.
function describeWith(schema: ManifestSchema, listed: number, item: (items: ManifestSchema) => string): string {
  const parts: string[] = [];
  const options = schema['x-tessere'];
  if (options?.reference !== undefined) {
    parts.push(`a reference to a ${options.reference}, as \`@id\``, ...limitsOf(schema));
  } else if (schema.enum !== undefined) {
    const values = schema.enum.slice(0, listed).map(literal).join(', ');
    parts.push(`one of ${values}${schema.enum.length > listed ? ', …' : ''}`, ...limitsOf(schema));
  } else if (schema.const !== undefined) {
    parts.push(literal(schema.const), ...limitsOf(schema));
  } else {
    parts.push(...describeTypes(schema, item));
  }
  if (schema.default !== undefined) {
    parts.push(`default ${literal(schema.default)}`);
  }
  if (options?.expression === 'instantiation') {
    parts.push('may be an expression, evaluated when the service starts');
  } else if (options?.expression === 'runtime') {
    parts.push('may be an expression, evaluated as it runs');
  }
  if (options?.placeholders === true) {
    parts.push('may be a placeholder, such as `%env(NAME)%`');
  }
  if (options?.events === true) {
    parts.push('names events');
  }
  return parts.join(', ');
}

// What a schema's type says of a value, with its limits. A value of several
// types has each type with the limits that apply to it, and a list last, as
// `string, at least 1 characters, or a list of (string, at least 1 characters), at least 1`.
function describeTypes(schema: ManifestSchema, item: (items: ManifestSchema) => string): string[] {
  const types = [schema.type ?? (schema.items === undefined ? [] : 'array')].flat();
  const name = (type: string): string => {
    if (type !== 'array') {
      return type;
    }
    if (schema.items === undefined) {
      return 'a list';
    }
    const items = item(schema.items);
    return `a list of ${items.includes(', ') || items.includes(' or ') ? `(${items})` : items}`;
  };
  if (types.length <= 1) {
    const kinds = types.length === 1 ? types.map(name) : schema.properties === undefined ? [] : ['object'];
    return [...kinds, ...limitsOf(schema)];
  }
  const ordered = [...types.filter((type) => type !== 'array'), ...types.filter((type) => type === 'array')];
  let described = '';
  let limited = false;
  for (const type of ordered) {
    const limits = limitsOf(schema, type);
    described += `${described === '' ? '' : limited ? ', or ' : ' or '}${[name(type), ...limits].join(', ')}`;
    limited = limits.length > 0;
  }
  return [described];
}

// The limits a schema sets on a value of the type given, or, without one, all of them.
function limitsOf(schema: ManifestSchema, type?: string): string[] {
  const text = type === undefined || type === 'string';
  const number = type === undefined || type === 'number' || type === 'integer';
  const list = type === undefined || type === 'array';
  const { format, minimum, maximum, minLength, maxLength, minItems, maxItems, pattern } = schema;
  const parts: string[] = [];
  if (text && format !== undefined) {
    parts.push(`format ${format}`);
  }
  if (number) {
    if (minimum !== undefined && maximum !== undefined) {
      parts.push(`${minimum} to ${maximum}`);
    } else if (minimum !== undefined) {
      parts.push(`from ${minimum}`);
    } else if (maximum !== undefined) {
      parts.push(`up to ${maximum}`);
    }
  }
  if (text && (minLength !== undefined || maxLength !== undefined)) {
    parts.push(
      minLength !== undefined && maxLength !== undefined
        ? `${minLength} to ${maxLength} characters`
        : minLength !== undefined
          ? `at least ${minLength} characters`
          : `at most ${maxLength ?? 0} characters`,
    );
  }
  if (list && minItems !== undefined && minItems > 0) {
    parts.push(`at least ${minItems}`);
  }
  if (list && maxItems !== undefined) {
    parts.push(`at most ${maxItems}`);
  }
  if (text && pattern !== undefined) {
    parts.push(`matching ${code(pattern)}`);
  }
  return parts;
}

// The schemas a type declares besides its blocks' (CORE-016), each with what it
// is to someone who writes a script, or a test of one.
function fieldTitles({ kind }: ManifestType): [SchemaField, string][] {
  return [
    ['request', 'Request: the options of a ConnectorStep'],
    ['response', 'Response: what the step stores'],
    ['event', `Event: what a test gives the ${kind}`],
    ['reply', `Reply: what the ${kind} gives back`],
  ];
}

const CHOICES = [
  ['exactlyOne', 'exactly one of'],
  ['atMostOne', 'at most one of'],
  ['atLeastOne', 'at least one of'],
] as const;

const LIST = new Intl.ListFormat('en-GB');
const EITHER = new Intl.ListFormat('en-GB', { type: 'disjunction' });

// When an entry of a block, or a key of an object, may be given or must be,
// as the schema it belongs to says with `onlyWhen` and `requiredWhen`
// (CORE-018, DSL-138), such as `only when \`onFailure\` is "skip" or "dead-letter"`.
function conditionsOf(owner: ManifestSchema | undefined, name: string): string[] {
  return dependenciesOf(owner?.['x-tessere'])
    .filter((dependency) => dependency.name === name)
    .map(
      ({ rule, on, values }) =>
        `${rule === 'onlyWhen' ? 'only when' : 'required when'} ${code(on)} is ${EITHER.format(values.map(literal))}`,
    );
}

// What a schema says of an attribute, and when it may or must be given.
function describeAttribute(schema: ManifestSchema, owner: ManifestSchema | undefined, name: string): string {
  return [describeSchema(schema), ...conditionsOf(owner, name)].filter((part) => part !== '').join(', ');
}

// What a schema says of a value, as `describeSchema` says it of an attribute,
// and more, which a hover doesn't: that a value without a type is any value,
// and every value of an enum, its lists' values included.
function describeValue(schema: ManifestSchema): string {
  const typed = typeOfSchema(schema) !== undefined || schema.const !== undefined || schema.items !== undefined;
  return [typed ? '' : 'any value', describeWith(schema, Infinity, describeValue)]
    .filter((part) => part !== '')
    .join(', ');
}

// What a field of those schemas holds, and what the manifest says of it: its
// value, what each key of an object with keys of any name holds, and which of
// its fields an object gives in place of each other.
function describeField(schema: ManifestSchema, conditions: readonly string[] = []): string {
  const { additionalProperties: values, properties = {}, 'x-tessere': options } = schema;
  const takes = [
    describeValue(schema),
    ...conditions,
    typeof values === 'object' ? `each value ${describeValue(values)}` : '',
    values === false && Object.keys(properties).length === 0 ? 'without fields' : '',
    ...CHOICES.map(([rule, words]) => {
      const names = options?.[rule];
      return names === undefined ? '' : `with ${words} ${LIST.format(names.map(code))}`;
    }),
  ];
  return described(takes.filter((part) => part !== '').join(', '), schema);
}

// The fields of an object, or of the objects of a list, as rows, each followed
// by those it holds, at any depth, named by their path, such as `fault.code`
// and `messages[].offset`. An object inside one of the same schema (`around`),
// as a `$ref` to itself gives, doesn't give its fields again.
function fieldRows(schema: ManifestSchema, path = '', around: readonly ManifestSchema[] = []): Row[] {
  if (schema.items !== undefined) {
    return fieldRows(schema.items, `${path}[]`, around);
  }
  if (around.includes(schema)) {
    return [];
  }
  return Object.entries(schema.properties ?? {}).map(([key, property]) => {
    const name = path === '' ? key : `${path}.${key}`;
    return {
      name,
      required: schema.required?.includes(key) === true,
      cells: [describeField(property, conditionsOf(schema, key))],
      nested: fieldRows(property, name, [...around, schema]),
    };
  });
}

// One of those schemas, below its title: a table of its fields, and, above it,
// what is said of the whole, if that is more than that it is an object.
function fieldsText(title: string, schema: ManifestSchema): string {
  const rows = fieldRows(schema);
  const whole = describeField(schema);
  return [`**${title}**`, rows.length > 0 && whole === 'object' ? '' : whole, tableOf(['Fields', 'Description'], rows)]
    .filter((part) => part !== '')
    .join('\n\n');
}

// A type after a colon, as a script writes it (DSL-116).
function typeText(type: TypeExpression | undefined): string | undefined {
  switch (type?.kind) {
    case undefined:
      return undefined;
    case 'word':
      return type.name;
    case 'reference':
      return `@${type.reference.id}`;
    case 'list':
      return `[${typeText(type.items) ?? ''}]`;
    case 'map':
      return `map(${typeText(type.values) ?? ''})`;
    case 'enum':
      return type.values.join(' | ');
  }
}

// A block's header, as written.
function headerOf(node: Node): string {
  if (node.declaration !== undefined && !/^[A-Z]/.test(node.name)) {
    return `${node.name}${node.declaration.optional ? '?' : ''}`;
  }
  return node.id === null ? node.name : `${node.name}(${node.reference ? '@' : ''}${node.id})`;
}

// What the line holds before a position, for completion: the start of an
// import's path, of an id after `Type(@`, of a value after `name =`, or of
// an entry's name, with its indentation and the dash of a list's item.
const IMPORT_PATH = /^ *import\s+(["'])([^"']*)$/;
const HEADER_REFERENCE = /^( *)(-\s+)?([A-Z]\w*)\(@([\w-]*)$/;
const ASSIGNMENT = /^( *)(-\s+)?([A-Za-z_][\w-]*|"[^"\n]*"|'[^'\n]*')\s*=(.*)$/;
const ENTRY_START = /^( *)(-\s+)?([A-Za-z_][\w-]*)?$/;

// Text that a snippet writes as it is, where `$`, `}` and `\` would mean
// something.
function snippetText(text: string): string {
  return text.replace(/[$}\\]/g, '\\$&');
}

// A choice of a snippet's tab stop, where `,` and `|` mean something too.
function choiceText(text: string): string {
  return text.replace(/[$}\\,|]/g, '\\$&');
}

// Numbers a snippet's tab stops in the order they are written.
class Stops {
  private next = 1;

  take(): number {
    return this.next++;
  }
}

// Indents the lines of a snippet after its first by a level, to write it
// below an entry.
function nested(snippet: string): string {
  return snippet.replace(/\n/g, '\n  ');
}

// A value of a schema, as a snippet: a reference's `@`, a choice of its
// values or of true and false, its default, a string's quotes, or a list's
// brackets.
function valueSnippet(schema: ManifestSchema, stops: Stops): string {
  const stop = stops.take();
  if (schema['x-tessere']?.reference !== undefined) {
    return `@$${stop}`;
  }
  const values = schema.enum ?? (schema.const === undefined ? undefined : [schema.const]);
  if (values !== undefined && values.length > 0) {
    return `\${${stop}|${values.map((value) => choiceText(JSON.stringify(value))).join(',')}|}`;
  }
  const types: string[] = [schema.type ?? []].flat();
  if (types.includes('boolean')) {
    return `\${${stop}|true,false|}`;
  }
  if (schema.default !== undefined && (schema.default === null || typeof schema.default !== 'object')) {
    return `\${${stop}:${snippetText(JSON.stringify(schema.default))}}`;
  }
  if (types.includes('string')) {
    return `"$${stop}"`;
  }
  if (types.includes('array') && schema.items?.properties === undefined) {
    return `[$${stop}]`;
  }
  return `$${stop}`;
}

// An attribute, as a snippet: `name = value`, or its name alone with the
// first key of an object, or the first item of a list of objects, below it
// (DSL-128).
function attributeSnippet(name: string, schema: ManifestSchema, stops: Stops): string {
  const { items } = schema;
  if (items !== undefined && (items.properties !== undefined || items.type === 'object')) {
    return `${name}\n  - $${stops.take()}`;
  }
  if (schema.properties !== undefined || schema.type === 'object') {
    return `${name}\n  $${stops.take()}`;
  }
  return `${name} = ${valueSnippet(schema, stops)}`;
}

// What a schema takes, in a word or two, beside an entry in completion.
function typeOfSchema(schema: ManifestSchema): string | undefined {
  const reference = schema['x-tessere']?.reference;
  if (reference !== undefined) {
    return `@${reference}`;
  }
  if (schema.enum !== undefined) {
    return 'one of its values';
  }
  if (schema.type !== undefined) {
    return [schema.type].flat().join(' or ');
  }
  return schema.properties === undefined ? undefined : 'object';
}

// Words beside an entry: what it is, and whether it is required.
function detailOf(...parts: (string | undefined | false)[]): string | undefined {
  const words = parts.filter((part): part is string => typeof part === 'string' && part !== '');
  return words.length === 0 ? undefined : words.join(' · ');
}

// A header with an id, as in `Route(price)` or `Workflow(@price)`, and an
// import or a file placeholder with its path.
// A match starts only at the start of a word, which keeps it from taking time
// quadratic in a long word that no `(` follows.
const HEADER_ID = /(?<!\w)([A-Z]\w*)\((@?)([A-Za-z_][\w-]*)\)/g;
const IMPORT_LINK = /^(\s*import\s+)(["'])((?:(?!\2).)+)\2/;
const FILE_LINK = /%(?:file|json|yaml)\(\s*(["'])((?:(?!\1).)+)\1\s*\)%/g;

// The keys of the objects below a value, at any depth, that are written
// alone on their lines, as their entries are below them.
function keysAlone(value: AttributeValue, found: Attribute[]): void {
  if (value instanceof ObjectValue) {
    for (const entry of value.entries) {
      if (entry.valueLocation === null) {
        found.push(entry);
      }
      keysAlone(entry.value, found);
    }
  } else if (value instanceof ListValue) {
    value.items.forEach((item) => {
      keysAlone(item, found);
    });
  }
}

// Where a location is, for a hover: its line, and its file, as a link that an
// editor opens there, at its line and column, as `#L<line>,<column>` asks,
// when its file's path is absolute, as it is in an editor.
function whereIs({ file, line, column }: SourceLocation): string {
  const text = `line ${line + 1}${file === null ? '' : ` of ${code(basename(file))}`}`;
  return file === null || !isAbsolute(file)
    ? text
    : `[${text}](${pathToFileURL(file).href}#L${line + 1},${column + 1})`;
}

// The blocks of a file, at any depth, with a type's name and an id of their
// own, not a reference: those an alias of the type can stand for.
function blocksNamed(nodes: readonly Node[], name: string, found: Node[] = []): Node[] {
  for (const node of nodes) {
    if (node.kind === NodeKind.Instance && node.name === name && node.id !== null && !node.reference) {
      found.push(node);
    }
    blocksNamed(node.children, name, found);
  }
  return found;
}

// The block with an id in a file, for a hover over a reference to it that the
// script's definitions don't have, such as an alias's handler (DSL-108).
function definedIn(nodes: readonly Node[], id: string): Node | undefined {
  for (const node of nodes) {
    if (node.kind === NodeKind.Instance && node.id === id && !node.reference) {
      return node;
    }
    const inner = definedIn(node.children, id);
    if (inner !== undefined) {
      return inner;
    }
  }
  return undefined;
}

/**
 * What a distribution's scripts can say, for an editor: hover documentation
 * and outlines, from the manifests of its components. Completion is to come.
 */
export class LanguageService {
  private readonly topLevel: Record<string, ManifestType> = {};
  // The package each type, nested types included, comes from.
  private readonly packages = new Map<ManifestType, string>();
  private readonly expressions: ExpressionScans | undefined;
  private readonly roots: readonly string[];

  constructor(options: LanguageServiceOptions) {
    this.expressions = options.expressions;
    this.roots = options.roots ?? [];
    for (const component of options.components) {
      const linked = linkManifest(component.manifest);
      for (const [name, type] of Object.entries(linked.types)) {
        this.topLevel[name] = type;
        if (component.package !== undefined) {
          this.attribute(type, component.package);
        }
      }
    }
  }

  /** The language service of an exported distribution (DIST-005). */
  static fromExport(exported: DistributionExport): LanguageService {
    return new LanguageService({
      components: exported.components,
      expressions: exported.expressions,
      roots: [exported.root, ...(exported.testRoot === undefined ? [] : [exported.testRoot])],
    });
  }

  /**
   * The documentation of a type, in Markdown, as `tessere export components
   * --type` prints it: what a hover over a block of it shows, then the fields of what
   * a connector is given and gives back, and of what a test gives a listener,
   * or a command, and gets back. The type is named by its name, or by its
   * path for one nested in another, such as `HttpListener.Handler`. A name
   * that several have is that of the top-level one, or else of the first
   * nested one, the least nested first, and the others are named at the end.
   * Its id is described with the collections that require one of each block
   * they hold, or refuse one, whatever its type's rule (DSL-109). Undefined
   * for a type that the distribution doesn't have.
   */
  document(name: string): string | undefined {
    const [found, ...others] = this.allTypes().filter(({ path, place }) => path === name || place.name === name);
    if (found === undefined) {
      return undefined;
    }
    const { path, place } = found;
    const shown = path === name ? '' : `This is ${code(path)}. `;
    const paths = LIST.format(others.map((other) => code(other.path)));
    return hoverText(
      [this.describeType(place, undefined, undefined, undefined, this.idRules(place.type))],
      [
        ...fieldTitles(place.type).map(([field, title]) => {
          const schema = fieldSchemaOf(place.type, field);
          return schema === undefined ? '' : fieldsText(title, schema);
        }),
        paths === ''
          ? ''
          : `${shown}Other types are named ${code(name)} too, and ${code('--type')} shows each by its path: ${paths}.`,
      ],
    );
  }

  /**
   * The id at a position, if there is one: the id a block's header gives it,
   * as in `Route(price)`, or one it refers to, as in `Workflow(@price)` or
   * `workflow = @price`.
   */
  idAt(source: string, position: HoverPosition): IdAt | undefined {
    const text = source.split(/\r\n|\n|\r/)[position.line] ?? '';
    for (const match of text.matchAll(HEADER_ID)) {
      const at = match[2] ?? '';
      const id = match[3] ?? '';
      const start = match.index + (match[1] ?? '').length + 1 + at.length;
      if (position.column >= start - at.length && position.column <= start + id.length) {
        return { id, reference: at === '@', type: match[1], start, end: start + id.length };
      }
    }
    const reference = this.referenceAt(source, position);
    return reference === undefined
      ? undefined
      : { id: reference.id, reference: true, type: undefined, start: reference.start + 1, end: reference.end };
  }

  /**
   * The paths of files that a file names, for an editor to link them: those
   * of its imports, and of its file placeholders, but data URLs, which hold
   * their files.
   */
  linksOf(source: string): FileLink[] {
    const lines = source.split(/\r\n|\n|\r/);
    const { inside } = scanLines(lines);
    const links: FileLink[] = [];
    lines.forEach((text, line) => {
      if (inside[line] === true || /^\s*\/\//.test(text)) {
        return;
      }
      const imported = IMPORT_LINK.exec(text);
      if (imported !== null) {
        const start = (imported[1] ?? '').length + 1;
        links.push({ path: imported[3] ?? '', line, start, end: start + (imported[3] ?? '').length });
      }
      for (const match of text.matchAll(FILE_LINK)) {
        const path = match[2] ?? '';
        if (!path.startsWith('data:')) {
          const start = match.index + match[0].indexOf(match[1] ?? '"') + 1;
          links.push({ path, line, start, end: start + path.length });
        }
      }
    });
    return links;
  }

  /**
   * The words of a file that the editor's grammar reads wrong, with what
   * they are: the keys of objects written alone on their lines that start
   * upper-case or are quoted, which are keys rather than blocks or strings
   * (DSL-128).
   */
  semanticTokens(source: string): SemanticToken[] {
    const keys: Attribute[] = [];
    const visit = (node: Node): void => {
      for (const attribute of node.attributes) {
        keysAlone(attribute.value, keys);
      }
      node.children.forEach(visit);
    };
    new Parser(source, this.expressions).parseAll().nodes.forEach(visit);
    return keys.flatMap(({ name, location }) => {
      const length = location?.end === undefined ? name.length : location.end.column - location.column;
      return location === null ||
        !/^[A-Z"']/.test(source.split(/\r\n|\n|\r/)[location.line]?.charAt(location.column) ?? '')
        ? []
        : [{ line: location.line, start: location.column, length, type: 'property' as const }];
    });
  }

  /** The `@id` at a position, as in `workflow = @check` or `Handler(@check)`, if there is one. */
  referenceAt(source: string, position: HoverPosition): { id: string; start: number; end: number } | undefined {
    const text = source.split(/\r\n|\n|\r/)[position.line] ?? '';
    for (const match of text.matchAll(/@([A-Za-z_][\w-]*)/g)) {
      const start = match.index;
      const end = start + match[0].length;
      if (position.column >= start && position.column <= end) {
        return { id: match[1] ?? '', start, end };
      }
    }
    return undefined;
  }

  /**
   * What may be written at a position, from the manifests: the entries of
   * the block there, the required ones first, without those it already has;
   * the types a collection there accepts, and those of a block's inline
   * collections (DSL-126); the values an attribute takes after its `=`; the
   * ids a block can refer to after `Type(@`; and the files an import can
   * name. Empty where nothing is known, such as in a comment or an
   * expression.
   */
  async complete(source: string, position: HoverPosition, context: CompletionContext = {}): Promise<Completion[]> {
    const lines = source.split(/\r\n|\n|\r/);
    const text = lines[position.line];
    const { starts, inside } = scanLines(lines);
    if (text === undefined || inside[position.line] === true) {
      return [];
    }
    // A column past the end of a line, as on an empty one, is its indentation.
    const before = text.padEnd(position.column).slice(0, position.column);
    const after = text.slice(position.column);

    const imported = IMPORT_PATH.exec(before);
    if (imported !== null) {
      return this.completeImport(imported[1] ?? '"', imported[2] ?? '', position.column, after, context);
    }
    const referred = HEADER_REFERENCE.exec(before);
    if (referred !== null) {
      const indent = (referred[1] ?? '').length + (referred[2] ?? '').length;
      const typeName = referred[3] ?? '';
      const partial = referred[4] ?? '';
      return this.completeId(source, lines, starts, position, indent, typeName, partial, after, context);
    }
    const assigned = ASSIGNMENT.exec(before);
    if (assigned !== null) {
      const indent = (assigned[1] ?? '').length + (assigned[2] ?? '').length;
      return this.completeValue(
        lines,
        starts,
        position,
        indent,
        unquote(assigned[3] ?? ''),
        assigned[4] ?? '',
        after,
        context,
      );
    }
    const entry = ENTRY_START.exec(before);
    if (entry !== null) {
      const indent = (entry[1] ?? '').length + (entry[2] ?? '').length;
      const end = position.column + (/^[\w-]*/.exec(after)?.[0].length ?? 0);
      return this.completeEntry(lines, starts, position.line, indent, end);
    }
    return [];
  }

  // The place of an entry written at `indent` on a line, from the lines
  // above it with less indentation, and the line of the block that holds it:
  // an undefined place at the top of a file, and null where the lines above
  // lead to nothing the manifests know. A list's item is indented as its
  // first key is, after its dash, so that the keys below that one are its
  // siblings rather than its entries.
  private placeAt(
    lines: readonly string[],
    starts: readonly boolean[],
    line: number,
    indent: number,
  ): { place: Place | undefined; holder: number | undefined } | null {
    const path: { name: string; line: number }[] = [];
    let current = indent;
    for (let at = line - 1; at >= 0 && current > 0; at -= 1) {
      const above = starts[at] === true ? START.exec(lines[at] ?? '') : null;
      const aboveIndent = above === null ? undefined : (above[1] ?? '').length + (above[2] ?? '').length;
      if (above !== null && aboveIndent !== undefined && aboveIndent < current) {
        path.unshift({ name: unquote(above[3] ?? ''), line: at });
        current = aboveIndent;
      }
    }
    let place: Place | undefined;
    for (const { name } of path) {
      place = place === undefined ? this.top(name) : this.enter(place, name);
      if (place === undefined) {
        return null;
      }
    }
    return { place, holder: path.at(-1)?.line };
  }

  // The names of the entries written at `indent` in the body of the block on
  // the line `holder`, or at the top of the file, but for the one on `line`.
  private present(
    lines: readonly string[],
    starts: readonly boolean[],
    holder: number | undefined,
    indent: number,
    line: number,
  ): Set<string> {
    const names = new Set<string>();
    for (let at = (holder ?? -1) + 1; at < lines.length; at += 1) {
      const match = at === line || starts[at] !== true ? null : START.exec(lines[at] ?? '');
      if (match === null) {
        continue;
      }
      const atIndent = (match[1] ?? '').length + (match[2] ?? '').length;
      if (atIndent < indent) {
        break;
      }
      if (atIndent === indent) {
        names.add(unquote(match[3] ?? ''));
      }
    }
    return names;
  }

  // The entries that may be written on a line at `indent`.
  private completeEntry(
    lines: readonly string[],
    starts: readonly boolean[],
    line: number,
    indent: number,
    end: number,
  ): Completion[] {
    const at = this.placeAt(lines, starts, line, indent);
    if (at === null) {
      return [];
    }
    const { place, holder } = at;
    const range = { start: indent, end };
    if (place === undefined) {
      return this.topCompletions(range);
    }
    const present = this.present(lines, starts, holder, indent, line);
    const completions: Completion[] = [];
    switch (place.kind) {
      case 'opaque':
        return [];
      case 'data':
        Object.entries(place.schema.properties ?? {}).forEach(([name, property], index) => {
          if (!present.has(name)) {
            const required = place.schema.required?.includes(name) === true;
            const entry: Entry = { kind: 'attribute', name, schema: property, required, owner: place.schema };
            completions.push(this.entryCompletion(entry, place, required ? 0 : 1, index, range));
          }
        });
        return completions;
      case 'collection': {
        const items = place.property.items;
        if (items?.['x-tessere']?.schema !== undefined) {
          const stops = new Stops();
          return [
            {
              label: SCHEMA_BLOCK,
              kind: 'schema',
              detail: 'named schema',
              insert: `${SCHEMA_BLOCK}(\${${stops.take()}:id})`,
              ...range,
              order: '1',
              again: false,
              documentation: () => items.description,
            },
          ];
        }
        this.acceptedNames(selectorsOf(items) ?? [], place.tables).forEach((name, index) => {
          const entry = this.entryOf(place, name);
          if (entry !== undefined) {
            completions.push(this.entryCompletion(entry, place, 1, index, range));
          }
        });
        return completions;
      }
      case 'block':
        return this.blockCompletions(place, present, range);
    }
  }

  // The entries of a block that it doesn't have yet, its required ones
  // first, then the blocks of its inline collections, which it may have
  // several of.
  private blockCompletions(
    place: Extract<Place, { kind: 'block' }>,
    present: ReadonlySet<string>,
    range: { start: number; end: number },
  ): Completion[] {
    const { schema } = place.type;
    const completions: Completion[] = [];
    let index = 0;
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      index += 1;
      if (present.has(name) || isInline(property)) {
        continue;
      }
      const entry = this.entryOf(place, name);
      if (entry !== undefined) {
        completions.push(
          this.entryCompletion(entry, place, schema.required?.includes(name) === true ? 0 : 1, index, range),
        );
      }
    }
    for (const [collection, inline] of inlineCollections(schema)) {
      // A required collection that already has a block is no longer missing.
      const members = [...membersOf(inline, place.tables)].sort((a, b) => a.localeCompare(b));
      const missing = schema.required?.includes(collection) === true && !members.some((name) => present.has(name));
      const group = missing ? 0 : 2;
      for (const name of members) {
        index += 1;
        const entry = this.entryOf(place, name);
        if (entry !== undefined) {
          completions.push(this.entryCompletion(entry, place, group, index, range));
        }
      }
    }
    return completions;
  }

  // The blocks that may start a file: the root types first, then any other.
  private topCompletions(range: { start: number; end: number }): Completion[] {
    return Object.keys(this.topLevel)
      .sort((a, b) => a.localeCompare(b))
      .flatMap((name, index) => {
        const entry = this.topEntry(name);
        return entry === undefined
          ? []
          : [this.entryCompletion(entry, undefined, this.roots.includes(name) ? 0 : 1, index, range)];
      });
  }

  // An entry as a completion: what it writes, with the required entries of a
  // block or a child below it, and what is said of it.
  private entryCompletion(
    entry: Entry,
    place: Place | undefined,
    group: number,
    index: number,
    range: { start: number; end: number },
  ): Completion {
    const stops = new Stops();
    const owner = place !== undefined && place.kind !== 'opaque' ? place : undefined;
    let label: string;
    let kind: Completion['kind'];
    let detail: string | undefined;
    let insert: string;
    switch (entry.kind) {
      case 'attribute':
        label = entry.name;
        kind = 'attribute';
        detail = detailOf(typeOfSchema(entry.schema), entry.required && 'required');
        insert = attributeSnippet(entry.name, entry.schema, stops);
        break;
      case 'child':
        label = entry.name;
        kind = 'child';
        detail = detailOf('child', entry.required && 'required');
        insert = this.childSnippet(entry.name, entry.property, stops);
        break;
      case 'collection': {
        label = entry.name;
        kind = 'collection';
        const only = this.only(entry.property.items, entry.tables);
        detail = detailOf(
          only === undefined ? 'collection' : `collection of ${only.name}`,
          entry.required && 'required',
        );
        const ids = entry.property.items?.['x-tessere']?.id === 'required';
        insert =
          only === undefined
            ? `${entry.name}\n  $${stops.take()}`
            : `${entry.name}\n  ${nested(this.blockSnippet(only, ids, stops))}`;
        break;
      }
      case 'schema':
        label = entry.name;
        kind = 'schema';
        detail = 'schema block';
        insert = `${entry.name}\n  $${stops.take()}`;
        break;
      case 'block':
        label = entry.place.name;
        kind = 'block';
        detail = detailOf(entry.place.type.kind, entry.inline !== undefined && `in ${entry.inline}`);
        insert = this.blockSnippet(entry.place, entry.ids !== undefined, stops);
        break;
    }
    return {
      label,
      kind,
      detail,
      insert,
      ...range,
      order: `${group}${String(index).padStart(4, '0')}`,
      again: /^[^\n]*@\$1/.test(insert),
      documentation: () => this.describe(entry, owner),
    };
  }

  // A data child, as a snippet: its name, and its required attributes below
  // it, or a place to write the first.
  private childSnippet(name: string, property: ManifestSchema, stops: Stops): string {
    const keys = (property.required ?? []).filter((key) => property.properties?.[key] !== undefined);
    if (keys.length === 0) {
      return `${name}\n  $${stops.take()}`;
    }
    return [
      name,
      ...keys.map((key) => `  ${nested(attributeSnippet(key, property.properties?.[key] ?? {}, stops))}`),
    ].join('\n');
  }

  // A block, as a snippet: its header, with the id its type or its
  // collection requires (DSL-040, DSL-107, DSL-109), and its required
  // entries below it, the attributes with their values.
  private blockSnippet(place: Extract<Place, { kind: 'block' }>, ids: boolean, stops: Stops): string {
    const { name, type } = place;
    const taken = idTakenBy(type, ids);
    const header =
      taken.kind === 'reference'
        ? `${name}(@$${stops.take()})`
        : taken.kind === 'id' && taken.required
          ? `${name}(\${${stops.take()}:id})`
          : name;
    const lines = [header];
    for (const key of type.schema.required ?? []) {
      const property = type.schema.properties?.[key];
      if (property === undefined || isInline(property)) {
        continue;
      }
      lines.push(`  ${formOf(key, property) === 'attribute' ? nested(attributeSnippet(key, property, stops)) : key}`);
    }
    return lines.join('\n');
  }

  // The values an attribute takes, after its `=`: those its schema allows, a
  // reference to each definition of the kind it refers to, the names of
  // events, and an expression or a placeholder where they may be written.
  private async completeValue(
    lines: readonly string[],
    starts: readonly boolean[],
    position: HoverPosition,
    indent: number,
    name: string,
    written: string,
    after: string,
    context: CompletionContext,
  ): Promise<Completion[]> {
    const at = this.placeAt(lines, starts, position.line, indent);
    const place = at?.place;
    if (place === undefined || place.kind === 'opaque') {
      return [];
    }
    // An attribute that a schema takes without declaring it, such as a key
    // of an open object, is checked by the scope around it, as the validator
    // checks it.
    const entry = this.entryOf(place, name);
    const holder = place.kind === 'block' ? place.type.schema : place.kind === 'data' ? place.schema : undefined;
    const open = entry === undefined && holder !== undefined && formOf(name, undefined) === 'attribute';
    const schema = entry?.kind === 'attribute' ? entry.schema : open && isDeclared(holder, name) ? {} : undefined;
    if (schema === undefined) {
      return [];
    }
    const scope = enterScope(place.scope, schema);
    // The value being written: after the `=`, or after a list's `[` or `,`.
    const token = written.slice(valueStart(written));
    const start = position.column - token.length;
    const end = position.column + (/^[^\s\],]*/.exec(after)?.[0].length ?? 0);
    const space = written === '' ? ' ' : '';
    const completions: Completion[] = [];
    const add = (
      label: string,
      kind: Completion['kind'],
      detail: string | undefined,
      insert: string,
      documentation: () => string | undefined = () => undefined,
    ): void => {
      completions.push({
        label,
        kind,
        detail,
        insert: `${space}${insert}`,
        start,
        end,
        order: String(completions.length).padStart(4, '0'),
        again: false,
        documentation,
      });
    };
    const values = schema.enum ?? (schema.const === undefined ? [] : [schema.const]);
    for (const value of values) {
      add(JSON.stringify(value), 'value', undefined, snippetText(JSON.stringify(value)));
    }
    const types: string[] = [schema.type ?? []].flat();
    if (types.includes('boolean') && values.length === 0) {
      add('true', 'value', undefined, 'true');
      add('false', 'value', undefined, 'false');
    }
    const fallback = schema.default;
    if (fallback !== undefined && values.length === 0 && !types.includes('boolean')) {
      add(JSON.stringify(fallback), 'value', 'default', snippetText(JSON.stringify(fallback)));
    }
    const options = schema['x-tessere'];
    if (options?.reference !== undefined && options.within === undefined) {
      const kind = options.reference;
      for (const definition of (await context.definitions?.()) ?? []) {
        if (definition.kind === kind) {
          add(`@${definition.id}`, 'reference', definition.type, `@${snippetText(definition.id)}`, () =>
            this.describeDefinition(definition),
          );
        }
      }
    }
    if (options?.events === true || schema.items?.['x-tessere']?.events === true) {
      for (const event of [...eventNamesOf(this.topLevel)].sort((a, b) => a.localeCompare(b))) {
        add(JSON.stringify(event), 'value', 'event', snippetText(JSON.stringify(event)));
      }
    }
    if (scope.timing !== undefined) {
      const when = scope.timing === 'instantiation' ? 'evaluated when the service starts' : 'evaluated as it runs';
      add('{{ }}', 'value', `expression, ${when}`, '{{ $1 }}');
    }
    if (scope.placeholders) {
      add('%env()%', 'value', 'environment variable', '%env(${1:NAME})%');
      add('%secret()%', 'value', 'secret', '%secret(${1:NAME})%');
    }
    return completions;
  }

  // The ids a block can refer to, after `Type(@`: the definitions of the kind
  // its type refers to (DSL-107), or, for an alias, those of its own type,
  // in the scripts and in the file (DSL-106, DSL-108).
  private async completeId(
    source: string,
    lines: readonly string[],
    starts: readonly boolean[],
    position: HoverPosition,
    indent: number,
    typeName: string,
    partial: string,
    after: string,
    context: CompletionContext,
  ): Promise<Completion[]> {
    const at = this.placeAt(lines, starts, position.line, indent);
    if (at === null) {
      return [];
    }
    const { place } = at;
    const entry =
      place === undefined
        ? this.topEntry(typeName)
        : place.kind === 'opaque'
          ? undefined
          : this.entryOf(place, typeName);
    if (entry?.kind !== 'block') {
      return [];
    }
    const taken = idTakenBy(entry.place.type);
    const definitions = (await context.definitions?.()) ?? [];
    const candidates = new Map<string, ScriptDefinition>();
    if (taken.kind === 'reference') {
      for (const definition of definitions) {
        if (definition.kind === taken.reference) {
          candidates.set(definition.id, definition);
        }
      }
    } else {
      for (const definition of definitions) {
        if (definition.type === typeName) {
          candidates.set(definition.id, definition);
        }
      }
      for (const node of blocksNamed(new Parser(source, this.expressions).parseAll().nodes, typeName)) {
        const id = node.id ?? '';
        if (!candidates.has(id)) {
          candidates.set(id, this.definitionOf(node));
        }
      }
    }
    const start = position.column - partial.length - 1;
    const end = position.column + (/^[\w-]*/.exec(after)?.[0].length ?? 0);
    const close = after.slice(end - position.column).startsWith(')') ? '' : ')';
    return [...candidates.values()].map((definition, index) => ({
      label: `@${definition.id}`,
      kind: 'reference',
      detail: definition.kind ?? definition.type,
      insert: `@${snippetText(definition.id)}${close}`,
      start,
      end,
      order: String(index).padStart(4, '0'),
      again: false,
      documentation: () => this.describeDefinition(definition),
    }));
  }

  // The files an import can name, after its quote.
  private async completeImport(
    quote: string,
    partial: string,
    column: number,
    after: string,
    context: CompletionContext,
  ): Promise<Completion[]> {
    const files = (await context.importable?.()) ?? [];
    const rest = /^[^"']*/.exec(after)?.[0] ?? '';
    const close = after.slice(rest.length).startsWith(quote) ? '' : quote;
    return files.map((file, index) => ({
      label: file,
      kind: 'file',
      detail: undefined,
      insert: `${snippetText(file)}${close}`,
      start: column - partial.length,
      end: column + rest.length,
      order: String(index).padStart(4, '0'),
      again: false,
      documentation: () => undefined,
    }));
  }

  // A block of the file with an id, as a definition, for one that the
  // script's definitions don't have.
  private definitionOf(node: Node): ScriptDefinition {
    const description = node.attributes.find(({ name }) => name === 'description')?.value;
    return {
      id: node.id ?? '',
      type: node.name,
      kind: findType([this.topLevel], node.name)?.kind,
      location: node.location,
      description: typeof description === 'string' && /^["']/.test(description) ? unquote(description) : undefined,
    };
  }

  // What a reference refers to: the definition, what its description says,
  // and where it is.
  private describeDefinition(definition: ScriptDefinition): string {
    const { id, type, kind, location, description } = definition;
    const heading = [`**@${id}**`, code(`${type}(${id})`), kind].filter((part) => part !== undefined).join(' · ');
    return hoverText([heading, description, location === null ? undefined : `Defined on ${whereIs(location)}.`]);
  }

  /**
   * The blocks of a file that can be read, each with those inside it, for
   * an outline: what each is, from the manifests, and where it is.
   */
  symbols(source: string): OutlineSymbol[] {
    const { nodes } = new Parser(source, this.expressions).parseAll();
    return nodes.flatMap((node) => this.symbolsOf(node, undefined));
  }

  // A block and those inside it, in a place, or at the top of a file. A
  // schema's `-` item is shown as the properties it declares.
  private symbolsOf(node: Node, place: Place | undefined): OutlineSymbol[] {
    const { location } = node;
    if (node.kind !== NodeKind.Instance || location === null) {
      return [];
    }
    if (node.item) {
      return node.children.flatMap((child) => this.symbolsOf(child, place));
    }
    const entry = place === undefined ? this.topEntry(node.name) : this.entryOf(place, node.name);
    const inner = (place === undefined ? this.top(node.name) : this.enter(place, node.name)) ?? { kind: 'opaque' };
    const start = { line: location.line, column: location.column };
    const header = { start, end: location.end ?? start };
    let kind: OutlineSymbol['kind'];
    let detail: string | undefined;
    switch (entry?.kind) {
      case 'block':
        kind = 'block';
        detail = entry.place.type.kind;
        break;
      case 'collection':
      case 'child':
      case 'schema':
        kind = entry.kind;
        break;
      case 'attribute':
      case undefined:
        kind = node.declaration === undefined ? 'unknown' : 'property';
        detail = typeText(node.declaration?.type);
    }
    return [
      {
        name: headerOf(node),
        kind,
        detail,
        start,
        end: node.end ?? header.end,
        header,
        children: node.children.flatMap((child) => this.symbolsOf(child, inner)),
      },
    ];
  }

  /**
   * What the word at a position is, from the manifests: the type of a block,
   * a child, a collection or an attribute. Undefined for anything else, such
   * as a value, or a name that the manifests don't declare there.
   */
  hover(source: string, position: HoverPosition, definitions: readonly ScriptDefinition[] = []): Hover | undefined {
    const lines = source.split(/\r\n|\n|\r/);
    const starts = structural(lines);
    const text = lines[position.line];
    const reference = this.referenceAt(source, position);
    if (reference !== undefined) {
      const node =
        definitions.find(({ id }) => id === reference.id) ??
        (() => {
          const found = definedIn(new Parser(source, this.expressions).parseAll().nodes, reference.id);
          return found === undefined ? undefined : this.definitionOf(found);
        })();
      return node === undefined
        ? undefined
        : { contents: this.describeDefinition(node), line: position.line, start: reference.start, end: reference.end };
    }
    const match = text === undefined || starts[position.line] !== true ? null : START.exec(text);
    if (match === null) {
      return undefined;
    }
    const [, spaces = '', dash = '', word = ''] = match;
    const start = spaces.length + dash.length;
    const end = start + word.length;
    if (position.column < start || position.column > end) {
      return undefined;
    }

    const at = this.placeAt(lines, starts, position.line, start);
    if (at === null) {
      return undefined;
    }
    const { place } = at;
    const name = unquote(word);
    const entry = place === undefined ? this.topEntry(name) : this.entryOf(place, name);
    const contents = entry === undefined ? undefined : this.describe(entry, place);
    return contents === undefined ? undefined : { contents, line: position.line, start, end };
  }

  private attribute(type: ManifestType, name: string): void {
    this.packages.set(type, name);
    for (const nested of Object.values(type.types ?? {})) {
      this.attribute(nested, name);
    }
  }

  // A block written at the start of a file: a script's root block, a test
  // file's, or a block of an imported file, by its name among the
  // distribution's top-level types.
  private topEntry(name: string): Entry | undefined {
    const place = this.top(name);
    return place === undefined ? undefined : { kind: 'block', place };
  }

  private top(name: string): Extract<Place, { kind: 'block' }> | undefined {
    const type = findType([this.topLevel], name);
    if (type === undefined) {
      return undefined;
    }
    const scope = placeOf(type, this.topLevel, new Map());
    return { kind: 'block', name, type, tables: scope.types, scope };
  }

  // A block of a type found in a place's types, as one that nothing around it
  // says more of.
  private placeIn(name: string, type: ManifestType, tables: readonly TypeTable[]): Extract<Place, { kind: 'block' }> {
    const inner = [type.types ?? {}, ...tables];
    return {
      kind: 'block',
      name,
      type,
      tables: inner,
      scope: { ...placeOf(type, this.topLevel, new Map()), types: inner },
    };
  }

  // Every type, with its path: the top-level ones, then those nested in them,
  // such as `HttpListener.Handler`, the least nested first.
  private allTypes(): { readonly path: string; readonly place: Extract<Place, { kind: 'block' }> }[] {
    const found = Object.entries(this.topLevel).map(([name, type]) => ({
      path: name,
      place: this.placeIn(name, type, [this.topLevel]),
    }));
    // The types added on the way are visited too, after those before them.
    for (const { path, place } of found) {
      for (const [name, type] of Object.entries(place.type.types ?? {})) {
        found.push({ path: `${path}.${name}`, place: this.placeIn(name, type, place.tables) });
      }
    }
    return found;
  }

  // The collections that decide the id of a block of a type that they hold,
  // whatever its type's id rule (DSL-109), by their paths, such as
  // `Workflow.Steps`: those that require one, unless its type does, and those
  // that refuse one, unless its type takes none. None for a block that refers
  // to a definition.
  private idRules(type: ManifestType): IdRules {
    const rules: IdRules = { required: [], refused: [] };
    if (isReferenceRule(type.id)) {
      return rules;
    }
    for (const { path, place } of this.allTypes()) {
      for (const [name, property] of Object.entries(place.type.schema.properties ?? {})) {
        const options = property.items?.['x-tessere'];
        const list =
          options?.id === 'required' && type.id !== 'required'
            ? rules.required
            : options?.noId === true && type.id !== 'none'
              ? rules.refused
              : undefined;
        const holds = (): boolean =>
          this.acceptedNames(selectorsOf(property.items) ?? [], place.tables).some(
            (accepted) => findType(place.tables, accepted) === type,
          );
        if (list !== undefined && holds()) {
          list.push(`${path}.${name}`);
        }
      }
    }
    return rules;
  }

  // The place an entry leads into, for the entries below it.
  // Its scope is the validator's there: what the properties around it allow.
  private enter(place: Place, name: string): Place | undefined {
    const entry = this.entryOf(place, name);
    if (entry === undefined || place.kind === 'opaque') {
      return undefined;
    }
    switch (entry.kind) {
      case 'block':
        return entry.place;
      case 'child':
        return {
          kind: 'data',
          name: entry.name,
          schema: entry.property,
          scope: { ...enterScope(place.scope, entry.property), data: true },
        };
      case 'collection':
        return {
          kind: 'collection',
          name: entry.name,
          property: entry.property,
          tables: entry.tables,
          scope: enterScope(place.scope, entry.property),
        };
      case 'attribute': {
        // An object, or a list's items, below an attribute's name (DSL-128).
        const scope = enterScope(place.scope, entry.schema);
        const items = entry.schema.items;
        return items === undefined
          ? { kind: 'data', name: entry.name, schema: entry.schema, scope }
          : { kind: 'data', name: entry.name, schema: items, scope: enterScope(scope, items) };
      }
      case 'schema':
        return { kind: 'opaque' };
    }
  }

  // What an entry of a place is, as the validator reads it (DSL-043, DSL-126).
  private entryOf(place: Place, name: string): Entry | undefined {
    switch (place.kind) {
      case 'opaque':
        return undefined;
      case 'data': {
        const property = propertyOf(place.schema, name);
        if (property === undefined) {
          return undefined;
        }
        const required = place.schema.required?.includes(name) === true;
        return { kind: 'attribute', name, schema: property, required, owner: place.schema };
      }
      case 'collection':
        return this.member(place.property.items, name, place.tables, enterScope(place.scope, place.property.items), {
          name: place.name,
          inline: false,
        });
      case 'block':
        return this.entryOfBlock(place, name);
    }
  }

  private entryOfBlock(place: Extract<Place, { kind: 'block' }>, name: string): Entry | undefined {
    const { schema } = place.type;
    const required = schema.required?.includes(name) === true;
    const declared = schema.properties !== undefined && Object.hasOwn(schema.properties, name);
    const property = declared ? schema.properties?.[name] : undefined;
    const form = formOf(name, property);
    if (property !== undefined) {
      if (form === 'attribute') {
        return { kind: 'attribute', name, schema: property, required, owner: schema };
      }
      if (isSchemaBlock(property)) {
        return { kind: 'schema', name, property };
      }
      if (form === 'collection') {
        return { kind: 'collection', name, property, required, tables: place.tables };
      }
      if (selectorsOf(property) !== undefined) {
        return this.member(property, name, place.tables, enterScope(place.scope, property));
      }
      return { kind: 'child', name, property, required };
    }
    if (form === 'attribute') {
      const open = propertyOf(schema, name);
      return open === undefined ? undefined : { kind: 'attribute', name, schema: open, required: false };
    }
    // A block of an inline collection, written in the body (DSL-126).
    for (const [collection, inline] of inlineCollections(schema)) {
      if (inline.items?.['x-tessere']?.schema !== undefined) {
        if (name === SCHEMA_BLOCK) {
          return { kind: 'schema', name, property: inline.items };
        }
        continue;
      }
      const scope = enterScope(enterScope(place.scope, inline), inline.items);
      const entry = this.member(inline.items, name, place.tables, scope, { name: collection, inline: true });
      if (entry !== undefined) {
        return entry;
      }
    }
    return undefined;
  }

  // A block that a component child or a collection holds, by its type's name.
  // `collection` is the collection's name, and `inline` whether its blocks are
  // written directly in the body.
  // `scope` is the validator's for the block, before its type's own types are
  // added to it.
  private member(
    property: ManifestSchema | undefined,
    name: string,
    tables: readonly TypeTable[],
    scope: Scope,
    collection?: { readonly name: string; readonly inline: boolean },
  ): Entry | undefined {
    if (property?.['x-tessere']?.schema !== undefined) {
      return { kind: 'schema', name, property };
    }
    const selectors = selectorsOf(property);
    const type = findType(tables, name);
    if (selectors === undefined || type === undefined || !acceptedTypes(selectors, tables).has(name)) {
      return undefined;
    }
    const inner = [type.types ?? {}, ...tables];
    return {
      kind: 'block',
      place: { kind: 'block', name, type, tables: inner, scope: { ...scope, types: inner, data: false } },
      inline: collection?.inline === true ? collection.name : undefined,
      ids: collection !== undefined && property?.['x-tessere']?.id === 'required' ? collection.name : undefined,
    };
  }

  private describe(entry: Entry, place: Place | undefined): string {
    const owner = place !== undefined && place.kind !== 'opaque' ? code(place.name) : undefined;
    switch (entry.kind) {
      case 'block':
        return this.describeType(entry.place, owner, entry.inline, entry.ids);
      case 'child': {
        const heading = `**${marked(entry.name, entry.required)}** · child of ${owner ?? 'its block'}`;
        const open = entry.property.properties === undefined ? childTakes(entry.property) : undefined;
        return hoverText([heading, entry.property.description, open], this.tables(entry.property, []));
      }
      case 'collection': {
        const items = entry.property.items;
        const heading = `**${marked(entry.name, entry.required)}** · collection of ${owner ?? 'its block'}`;
        const holds = `Holds ${this.accepted(items, entry.tables)}${this.counts(entry.property)}${eachWithId(entry.property)}.`;
        const only = this.only(items, entry.tables);
        const ids = items?.['x-tessere']?.id === 'required' ? entry.name : undefined;
        const described = only === undefined ? '' : this.describeType(only, undefined, undefined, ids);
        return hoverText([heading, entry.property.description, holds], [described]);
      }
      case 'attribute': {
        const heading = `**${marked(entry.name, entry.required)}** · attribute${owner === undefined ? '' : ` of ${owner}`}`;
        return hoverText([heading, describeAttribute(entry.schema, entry.owner, entry.name), entry.schema.description]);
      }
      case 'schema': {
        const heading = `**${entry.name}** · schema block${owner === undefined ? '' : ` of ${owner}`}`;
        const written =
          "Written in the schema language: each property as `name: type`, and `name?: type` for one that isn't required.";
        return hoverText([heading, entry.property.description, written]);
      }
    }
  }

  // A block's type: what it is, where it is written, what its parentheses
  // take, and its entries.
  private describeType(
    place: Extract<Place, { kind: 'block' }>,
    owner?: string,
    inline?: string,
    ids?: string,
    rules?: IdRules,
  ): string {
    const { name, type } = place;
    const source = this.packages.get(type);
    const heading = [`**${name}**`, type.kind, source === undefined ? undefined : code(source)]
      .filter((part) => part !== undefined)
      .join(' · ');
    const where =
      owner !== undefined && inline !== undefined ? `Written in ${owner}, as one of its ${code(inline)}.` : undefined;
    return hoverText(
      [heading, type.description, where],
      [this.parameters(name, type, ids, rules), ...this.tables(type.schema, place.tables)],
    );
  }

  // What a block's parentheses take, as a table: its id, as its type's id
  // rule says (DSL-040, DSL-107), or as the collection that holds it requires
  // (DSL-109), or, where it isn't known which collection holds it, as each
  // collection that requires or refuses one does. Empty for a block that
  // takes none.
  private parameters(name: string, type: ManifestType, ids: string | undefined, rules?: IdRules): string {
    const required = rules?.required ?? [];
    const refused = rules?.refused ?? [];
    const taken = idTakenBy(type, ids !== undefined || required.length > 0);
    const rows: Row[] = [];
    if (taken.kind === 'reference') {
      rows.push({
        name: '@id',
        required: true,
        cells: [`The id of the ${taken.reference} it refers to, as in ${code(`${name}(@id)`)}`],
      });
    } else if (taken.kind === 'id') {
      const because = ids !== undefined && type.id !== 'required' ? `, which ${code(ids)} requires` : '';
      const where = [
        required.length === 0 ? '' : `required in ${LIST.format(required.map(code))}`,
        refused.length === 0 ? '' : `none in ${LIST.format(refused.map(code))}`,
        // A type that takes none has one only where a collection requires it.
        required.length > 0 && type.id === 'none' ? 'none elsewhere' : '',
      ]
        .filter((part) => part !== '')
        .join(', ');
      rows.push({
        name: 'id',
        // Required only where its type, or the collection known to hold it, requires one.
        required: type.id === 'required' || ids !== undefined,
        cells: [`Its id, as in ${code(`${name}(id)`)}${because}${where === '' ? '' : `: ${where}`}`],
      });
    }
    return tableOf(['Parameters', 'Description'], rows);
  }

  // The entries of a block or a data child, as two tables: its children,
  // collections and schema blocks, each with its form, then its attributes,
  // each with the required ones first, marked as required or not, and
  // described: what it takes and what the manifest says of it.
  private tables(schema: ManifestSchema, tables: readonly TypeTable[]): string[] {
    const children: Row[] = [];
    const attributes: Row[] = [];
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      const required = schema.required?.includes(name) === true;
      const entryForm = formOf(name, property);
      if (entryForm === 'attribute') {
        attributes.push({ name, required, cells: [described(describeAttribute(property, schema, name), property)] });
        continue;
      }
      let form: string;
      let takes: string;
      if (isSchemaBlock(property)) {
        form = 'schema block';
        takes = '';
      } else if (isInline(property)) {
        form = 'blocks in its body';
        takes = this.accepted(property.items, tables);
      } else if (entryForm === 'collection') {
        form = 'collection';
        takes = `${this.accepted(property.items, tables)}${this.counts(property)}${eachWithId(property)}`;
      } else if (selectorsOf(property) !== undefined) {
        form = 'child block';
        takes = this.accepted(property, tables);
      } else {
        form = 'child';
        takes = childTakes(property);
      }
      children.push({ name, required, cells: [form, described(takes, property)] });
    }
    return [tableOf(['Children', 'Form', 'Description'], children), tableOf(['Attributes', 'Description'], attributes)];
  }

  private counts(property: ManifestSchema): string {
    const { minItems, maxItems } = property;
    return [
      minItems !== undefined && minItems > 0 ? `, at least ${minItems}` : '',
      maxItems === undefined ? '' : `, at most ${maxItems}`,
    ].join('');
  }

  // The types that a component child or a collection accepts: by name, or
  // every type of a kind that resolves there.
  private accepted(property: ManifestSchema | undefined, tables: readonly TypeTable[]): string {
    const names = this.acceptedNames(selectorsOf(property) ?? [], tables);
    if (names.length === 0) {
      return '';
    }
    const listed = names.slice(0, LISTED).map(code).join(', ');
    return names.length > LISTED ? `${listed} and ${names.length - LISTED} more` : listed;
  }

  // The one type a collection accepts, if it accepts only one.
  private only(
    property: ManifestSchema | undefined,
    tables: readonly TypeTable[],
  ): Extract<Place, { kind: 'block' }> | undefined {
    const [name, ...others] = this.acceptedNames(selectorsOf(property) ?? [], tables);
    const type = name === undefined || others.length > 0 ? undefined : findType(tables, name);
    return name === undefined || type === undefined ? undefined : this.placeIn(name, type, tables);
  }

  private acceptedNames(selectors: readonly ComponentSelector[], tables: readonly TypeTable[]): string[] {
    const scope = tables.length === 0 ? [this.topLevel] : tables;
    return [...acceptedTypes(selectors, scope)].sort((a, b) => a.localeCompare(b));
  }
}
