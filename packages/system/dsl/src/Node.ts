import type { SourceLocation as ModelLocation } from '@tessere/core';

/** A position in a script, from 0: its line, and its column in UTF-16 code units. */
export type Position = { readonly line: number; readonly column: number };

/**
 * Where a piece of syntax is: its file, the files that imported it and where
 * it starts, as the service model records it, and where it ends, past its
 * last character, for an editor (DSL-100). The end is undefined where it
 * isn't known, as for a block that the DSL wrote itself.
 */
export type SourceLocation = ModelLocation & { readonly end?: Position | undefined };

/** A location as the service model records it, without its end. */
export function modelLocation({ file, importChain, line, column }: SourceLocation): ModelLocation {
  return { file, importChain, line, column };
}

export enum NodeKind {
  Instance = 'Instance',
  Collection = 'Collection',
  Import = 'Import',
}

/** The file a piece of syntax came from. */
export type SourceOrigin = Pick<SourceLocation, 'file' | 'importChain'>;

/**
 * A `{{ ... }}` or `(engine){{ ... }}` value. `source` is the text between the
 * delimiters. `engine` is null when the expression uses the default engine.
 */
export class Expression {
  /**
   * @param sourceStart Where `source` starts in the script, after `{{` and
   *   any spaces: the positions an engine gives are relative to it.
   */
  constructor(
    public source: string,
    public engine: string | null = null,
    public location: SourceLocation | null = null,
    public sourceStart: Position | null = null,
  ) {}

  toString(): string {
    const selector = this.engine === null ? '' : `(${this.engine})`;
    return `${selector}{{ ${this.source} }}`;
  }
}

/**
 * A string containing `{{ ... }}`. Its text parts are as written in the script,
 * escapes included, as every string in the AST is.
 */
export class Template {
  constructor(
    public raw: string,
    public parts: (string | Expression)[],
  ) {}

  toString(): string {
    return this.raw;
  }
}

/** A `%env(NAME)%` or `%env(NAME, "default")%` value. */
export class EnvPlaceholder {
  /** @param defaultValue Undefined if the variable must be set. */
  constructor(
    public name: string,
    public defaultValue?: string,
    public location: SourceLocation | null = null,
  ) {}

  toString(): string {
    return this.defaultValue === undefined
      ? `%env(${this.name})%`
      : `%env(${this.name}, ${JSON.stringify(this.defaultValue)})%`;
  }
}

/** A `%secret(NAME)%` value. */
export class SecretPlaceholder {
  constructor(
    public name: string,
    public location: SourceLocation | null = null,
  ) {}

  toString(): string {
    return `%secret(${this.name})%`;
  }
}

/**
 * How a file placeholder reads its file: `file` as text, `json` and `yaml` as
 * the data the file holds.
 */
export type FileSource = 'file' | 'json' | 'yaml';

/**
 * A `%file("path")%`, `%json("path")%` or `%yaml("path")%` value: a file
 * beside the script, read when the service starts.
 */
export class FilePlaceholder {
  /** @param path Relative to the directory of the script that holds it. */
  constructor(
    public path: string,
    public location: SourceLocation | null = null,
    public source: FileSource = 'file',
  ) {}

  toString(): string {
    return `%${this.source}(${JSON.stringify(this.path)})%`;
  }
}

/** An `@id` value: refers to the id of a `Type(id)` block elsewhere. */
export class IdReference {
  constructor(
    public id: string,
    public location: SourceLocation | null = null,
  ) {}

  toString(): string {
    return `@${this.id}`;
  }
}

/** A list value: `[ ... ]`, or `- ` items below its name. */
export class ListValue {
  /** True for a list an item of which couldn't be read (DSL-101). */
  public incomplete = false;

  constructor(public items: AttributeValue[]) {}

  toString(): string {
    return `[${this.items.map((item) => item.toString()).join(', ')}]`;
  }
}

/** A `{ key = value }` value. */
export class ObjectValue {
  /** True for an object an entry of which couldn't be read (DSL-101). */
  public incomplete = false;

  constructor(public entries: Attribute[]) {}

  toString(): string {
    const entries = this.entries.map(({ name, value }) => `${name} = ${value.toString()}`);
    return `{ ${entries.join(', ')} }`;
  }
}

export type AttributeValue =
  | string
  | Expression
  | Template
  | EnvPlaceholder
  | SecretPlaceholder
  | FilePlaceholder
  | IdReference
  | ListValue
  | ObjectValue;

export class Attribute {
  /**
   * True for an attribute that the DSL wrote itself, from the notation of a
   * schema, such as the `type` of `name: string` (DSL-116), rather than one
   * the script gives.
   */
  public synthetic = false;
  /** Where its value is written, after `=`. Null for one whose entries are below its name. */
  public valueLocation: SourceLocation | null = null;
  /** Where the entry ends, the entries below its name included. */
  public end: Position | null = null;

  constructor(
    public name: string,
    public value: AttributeValue,
    public location: SourceLocation | null = null,
  ) {}
}

/**
 * The type of a property, or of a schema block, as a script writes it after
 * a colon (DSL-116): a word, such as `string` or `email`; a named schema,
 * `@address`; a list of a type, `[string]`; a map of one, `map(number)`; or
 * the values of an enum, `"NL" | "DE"`, as written, quotes included.
 */
export type TypeExpression = (
  | { kind: 'word'; name: string }
  | { kind: 'reference'; reference: IdReference }
  | { kind: 'list'; items: TypeExpression }
  | { kind: 'map'; values: TypeExpression }
  | { kind: 'enum'; values: string[] }
) & { location: SourceLocation | null };

/**
 * What a `name: type` entry declares, or the type a block's header gives
 * after a colon, as in `Params: string`: whether it may be left out, `?`, its
 * type and its default, `= value`. Each is undefined when it is not written.
 */
export type Declaration = {
  optional: boolean;
  type: TypeExpression | undefined;
  defaultValue: AttributeValue | undefined;
};

export class Node {
  public name = '';
  public id: string | null = null;
  public path: string | null = null;
  /** Where its header is: its type and id, or an import's path. */
  public location: SourceLocation | null = null;
  /** Where its id is written in its header, without the `@` of a reference. */
  public idLocation: SourceLocation | null = null;
  /**
   * Where the block ends, past its last line: its body, or its header for a
   * block without one. Null for a block the DSL wrote itself.
   */
  public end: Position | null = null;
  /**
   * True for a block an entry of which couldn't be read, such as one with a
   * syntax error, or an import that failed (DSL-101): what it holds is
   * checked, but not what it lacks.
   */
  public incomplete = false;
  public attributes: Attribute[] = [];
  public children: Node[] = [];
  /** True for a block whose id is written as a reference: `Type(@id)`. */
  public reference = false;
  /** False for a reference block written without a body (DSL-105). */
  public hasBody = true;
  /**
   * True for a collection gathered from the blocks written directly in a
   * body, rather than under its name (DSL-126).
   */
  public inline = false;
  /**
   * What a `name: type` entry, or a header such as `Params: string`,
   * declares. The block's name is the property's (DSL-116). Undefined for any
   * other block, and for one whose declaration the DSL has read into the
   * entries of a schema.
   */
  public declaration: Declaration | undefined = undefined;
  /**
   * True for a `-` item written in a block, which in a schema gives the
   * schema of a list's items. The DSL reads it into an `Items` block.
   */
  public item = false;
  /**
   * True for a block the DSL wrote itself, from the notation of a schema,
   * such as the `Property` of `name: string`, rather than one the script
   * gives.
   */
  public synthetic = false;
  /** True for a property written with a `?`, which may be left out. */
  public optional = false;

  constructor(public kind: NodeKind) {}

  static createInstance(typeName: string, id: string | null = null): Node {
    const node = new Node(NodeKind.Instance);
    node.name = typeName;
    node.id = id;
    return node;
  }

  static createCollection(name: string): Node {
    const node = new Node(NodeKind.Collection);
    node.name = name;
    return node;
  }

  static createImport(path: string): Node {
    const node = new Node(NodeKind.Import);
    node.path = path;
    return node;
  }

  addAttribute(attribute: Attribute): void {
    this.attributes.push(attribute);
  }

  addChild(child: Node): void {
    this.children.push(child);
  }
}
