import { linkManifest, propertyOf, selectorsOf } from '@tessere/manifest';
import type { ComponentSelector, Manifest, ManifestSchema, ManifestType, TypeTable } from '@tessere/manifest';
import { findType, isAccepted, isReferenceRule } from './Definitions';
import type { DistributionExport } from './Export';
import { inlineCollections, isInline, SCHEMA_BLOCK } from './Inline';

// Hover documentation for scripts: what a block's type, a child, a
// collection or an attribute is, from the distribution's manifests. The block
// under the cursor is found from the indentation of the lines above it, which
// is a script's structure (DSL-032), so that a hover works in a script that
// doesn't parse, as one being written often doesn't. Types are looked up as
// the validator looks them up (DSL-070, DSL-071, DSL-126).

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
};

// Where an entry is, as the lines above it lead to it.
type Place =
  | {
      readonly kind: 'block';
      readonly name: string;
      readonly type: ManifestType;
      readonly tables: readonly TypeTable[];
    }
  | { readonly kind: 'data'; readonly name: string; readonly schema: ManifestSchema }
  | {
      readonly kind: 'collection';
      readonly name: string;
      readonly property: ManifestSchema;
      readonly tables: readonly TypeTable[];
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
  | { readonly kind: 'attribute'; readonly name: string; readonly schema: ManifestSchema; readonly required: boolean }
  | { readonly kind: 'schema'; readonly name: string; readonly property: ManifestSchema };

// The start of a line: its indentation, the dash of a list's item, and its
// first name, an identifier or a quoted key.
const START = /^( *)(-\s+)?([A-Za-z_][\w-]*|"[^"\n]*"|'[^'\n]*')/;

// The most types of a kind that an entry names, before it says how many more.
const LISTED = 8;

// Whether each line starts a structural line: not blank, not a comment, and
// not inside a comment or an expression that an earlier line opened.
function structural(lines: readonly string[]): boolean[] {
  const result: boolean[] = [];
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
  }
  return result;
}

function isUpper(name: string): boolean {
  return /^[A-Z]/.test(name);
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

// Text that goes in a cell of a Markdown table.
function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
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

// A row of an entries' table: the entry, and its cells after its name.
type Row = { readonly name: string; readonly required: boolean; readonly cells: readonly string[] };

// A Markdown table of entries, the required ones first, each group in the
// order the manifest declares them, with every column aligned left, since a
// hover would center the headings otherwise, and the names in bold code.
// Empty for no entries.
function tableOf(headings: readonly string[], rows: readonly Row[]): string {
  if (rows.length === 0) {
    return '';
  }
  const ordered = [...rows.filter(({ required }) => required), ...rows.filter(({ required }) => !required)];
  return [
    `| ${headings.join(' | ')} |`,
    `| ${headings.map(() => ':---').join(' | ')} |`,
    ...ordered.map(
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

function isCollection(property: ManifestSchema): boolean {
  return property.type === 'array' || property.items !== undefined;
}

function isSchemaBlock(property: ManifestSchema): boolean {
  return property['x-tessere']?.schema !== undefined || property.items?.['x-tessere']?.schema !== undefined;
}

/** What a schema says of a value, in a few words, such as `integer, 1 to 65535, default 8080`. */
export function describeSchema(schema: ManifestSchema): string {
  const parts: string[] = [];
  const options = schema['x-tessere'];
  if (options?.reference !== undefined) {
    parts.push(`a reference to a ${options.reference}, as \`@id\``);
  } else if (schema.enum !== undefined) {
    const values = schema.enum.slice(0, LISTED).map(literal).join(', ');
    parts.push(`one of ${values}${schema.enum.length > LISTED ? ', …' : ''}`);
  } else if (schema.const !== undefined) {
    parts.push(literal(schema.const));
  } else if (schema.type === 'array' || schema.items !== undefined) {
    parts.push(schema.items === undefined ? 'a list' : `a list of ${describeSchema(schema.items)}`);
  } else if (schema.type !== undefined) {
    parts.push([schema.type].flat().join(' or '));
  } else if (schema.properties !== undefined) {
    parts.push('object');
  }
  if (schema.format !== undefined) {
    parts.push(`format ${schema.format}`);
  }
  const { minimum, maximum, minLength, maxLength, minItems, maxItems } = schema;
  if (minimum !== undefined && maximum !== undefined) {
    parts.push(`${minimum} to ${maximum}`);
  } else if (minimum !== undefined) {
    parts.push(`from ${minimum}`);
  } else if (maximum !== undefined) {
    parts.push(`up to ${maximum}`);
  }
  if (minLength !== undefined || maxLength !== undefined) {
    parts.push(
      minLength !== undefined && maxLength !== undefined
        ? `${minLength} to ${maxLength} characters`
        : minLength !== undefined
          ? `at least ${minLength} characters`
          : `at most ${maxLength ?? 0} characters`,
    );
  }
  if (minItems !== undefined && minItems > 0) {
    parts.push(`at least ${minItems}`);
  }
  if (maxItems !== undefined) {
    parts.push(`at most ${maxItems}`);
  }
  if (schema.pattern !== undefined) {
    parts.push(`matching ${code(schema.pattern)}`);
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

/**
 * What a distribution's scripts can say, for an editor: hover documentation
 * from the manifests of its components. Completion is to come.
 */
export class LanguageService {
  private readonly topLevel: Record<string, ManifestType> = {};
  // The package each type, nested types included, comes from.
  private readonly packages = new Map<ManifestType, string>();

  constructor(options: LanguageServiceOptions) {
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
    return new LanguageService({ components: exported.components });
  }

  /**
   * What the word at a position is, from the manifests: the type of a block,
   * a child, a collection or an attribute. Undefined for anything else, such
   * as a value, or a name that the manifests don't declare there.
   */
  hover(source: string, position: HoverPosition): Hover | undefined {
    const lines = source.split(/\r\n|\n|\r/);
    const starts = structural(lines);
    const text = lines[position.line];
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

    // The entries that lead to the line, from the root block down. A list's
    // item is indented as its first key is, after its dash, so that the keys
    // below that one are its siblings rather than its entries.
    const path: string[] = [];
    let indent = start;
    for (let line = position.line - 1; line >= 0 && indent > 0; line -= 1) {
      const above = starts[line] === true ? START.exec(lines[line] ?? '') : null;
      const aboveIndent = above === null ? undefined : (above[1] ?? '').length + (above[2] ?? '').length;
      if (above !== null && aboveIndent !== undefined && aboveIndent < indent) {
        path.unshift(unquote(above[3] ?? ''));
        indent = aboveIndent;
      }
    }

    let place: Place | undefined;
    for (const name of path) {
      place = place === undefined ? this.top(name) : this.enter(place, name);
      if (place === undefined) {
        return undefined;
      }
    }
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
    return type === undefined ? undefined : { kind: 'block', name, type, tables: [type.types ?? {}, this.topLevel] };
  }

  // The place an entry leads into, for the entries below it.
  private enter(place: Place, name: string): Place | undefined {
    const entry = this.entryOf(place, name);
    switch (entry?.kind) {
      case 'block':
        return entry.place;
      case 'child':
        return { kind: 'data', name: entry.name, schema: entry.property };
      case 'collection':
        return { kind: 'collection', name: entry.name, property: entry.property, tables: entry.tables };
      case 'attribute': {
        // An object, or a list's items, below an attribute's name (DSL-128).
        const schema = entry.schema.items ?? entry.schema;
        return { kind: 'data', name: entry.name, schema };
      }
      case 'schema':
        return { kind: 'opaque' };
      case undefined:
        return undefined;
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
        return { kind: 'attribute', name, schema: property, required: place.schema.required?.includes(name) === true };
      }
      case 'collection':
        return this.member(place.property.items, name, place.tables, { name: place.name, inline: false });
      case 'block':
        return this.entryOfBlock(place, name);
    }
  }

  private entryOfBlock(place: Extract<Place, { kind: 'block' }>, name: string): Entry | undefined {
    const { schema } = place.type;
    const required = schema.required?.includes(name) === true;
    const declared = schema.properties !== undefined && Object.hasOwn(schema.properties, name);
    const property = declared ? schema.properties?.[name] : undefined;
    if (property !== undefined) {
      if (!isUpper(name)) {
        return { kind: 'attribute', name, schema: property, required };
      }
      if (isSchemaBlock(property)) {
        return { kind: 'schema', name, property };
      }
      if (isCollection(property)) {
        return { kind: 'collection', name, property, required, tables: place.tables };
      }
      if (selectorsOf(property) !== undefined) {
        return this.member(property, name, place.tables);
      }
      return { kind: 'child', name, property, required };
    }
    if (!isUpper(name)) {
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
      const entry = this.member(inline.items, name, place.tables, { name: collection, inline: true });
      if (entry !== undefined) {
        return entry;
      }
    }
    return undefined;
  }

  // A block that a component child or a collection holds, by its type's name.
  // `collection` is the collection's name, and `inline` whether its blocks are
  // written directly in the body.
  private member(
    property: ManifestSchema | undefined,
    name: string,
    tables: readonly TypeTable[],
    collection?: { readonly name: string; readonly inline: boolean },
  ): Entry | undefined {
    if (property?.['x-tessere']?.schema !== undefined) {
      return { kind: 'schema', name, property };
    }
    const selectors = selectorsOf(property);
    const type = findType(tables, name);
    if (selectors === undefined || type === undefined || !isAccepted(selectors, name, type)) {
      return undefined;
    }
    return {
      kind: 'block',
      place: { kind: 'block', name, type, tables: [type.types ?? {}, ...tables] },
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
        return hoverText([heading, describeSchema(entry.schema), entry.schema.description]);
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
      [this.parameters(name, type, ids), ...this.tables(type.schema, place.tables)],
    );
  }

  // What a block's parentheses take, as a table: its id, as its type's id
  // rule says (DSL-040, DSL-107), or as the collection that holds it requires
  // (DSL-109). Empty for a block that takes none.
  private parameters(name: string, type: ManifestType, ids: string | undefined): string {
    const { id } = type;
    const rows: Row[] = [];
    if (isReferenceRule(id)) {
      rows.push({
        name: '@id',
        required: true,
        cells: [`The id of the ${id.reference} it refers to, as in ${code(`${name}(@id)`)}`],
      });
    } else if (id !== 'none' || ids !== undefined) {
      const because = ids !== undefined && id !== 'required' ? `, which ${code(ids)} requires` : '';
      rows.push({
        name: 'id',
        required: id === 'required' || ids !== undefined,
        cells: [`Its id, as in ${code(`${name}(id)`)}${because}`],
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
      const describe = (takes: string): string =>
        [takes, property.description].filter((part) => part !== undefined && part !== '').join(' — ');
      if (!isUpper(name)) {
        attributes.push({ name, required, cells: [describe(describeSchema(property))] });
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
      } else if (isCollection(property)) {
        form = 'collection';
        takes = `${this.accepted(property.items, tables)}${this.counts(property)}${eachWithId(property)}`;
      } else if (selectorsOf(property) !== undefined) {
        form = 'child block';
        takes = this.accepted(property, tables);
      } else {
        form = 'child';
        takes = childTakes(property);
      }
      children.push({ name, required, cells: [form, describe(takes)] });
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
    return name === undefined || type === undefined
      ? undefined
      : { kind: 'block', name, type, tables: [type.types ?? {}, ...tables] };
  }

  private acceptedNames(selectors: readonly ComponentSelector[], tables: readonly TypeTable[]): string[] {
    const names: string[] = [];
    const scope = tables.length === 0 ? [this.topLevel] : tables;
    for (const table of scope) {
      for (const [name, type] of Object.entries(table)) {
        // A nearer type hides one further out of the same name (DSL-070).
        if (!names.includes(name) && findType(scope, name) === type && isAccepted(selectors, name, type)) {
          names.push(name);
        }
      }
    }
    return names.sort((a, b) => a.localeCompare(b));
  }
}
