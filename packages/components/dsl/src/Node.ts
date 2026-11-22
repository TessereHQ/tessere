import type { SourceLocation } from '@tessere/core';

export type { SourceLocation };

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
  constructor(
    public source: string,
    public engine: string | null = null,
    public location: SourceLocation | null = null,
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

/** A `[ ... ]` value. */
export class ListValue {
  constructor(public items: AttributeValue[]) {}

  toString(): string {
    return `[${this.items.map((item) => item.toString()).join(', ')}]`;
  }
}

/** A `{ key = value }` value. */
export class ObjectValue {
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
  constructor(
    public name: string,
    public value: AttributeValue,
    public location: SourceLocation | null = null,
  ) {}
}

export class Node {
  public name = '';
  public id: string | null = null;
  public path: string | null = null;
  public location: SourceLocation | null = null;
  public attributes: Attribute[] = [];
  public children: Node[] = [];
  /** True for a block whose id is written as a reference: `Type(@id)`. */
  public reference = false;
  /** False for a reference block written without a body (DSL-105). */
  public hasBody = true;
  /**
   * True for a collection gathered from the blocks written directly in a
   * body, rather than written as `Name [ ... ]` (DSL-126).
   */
  public inline = false;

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
