/** Where a piece of a script starts. `line` and `column` are zero-based. */
export type SourceLocation = {
  file: string | null;
  /** The files that led to `file`, nearest importer first. */
  importChain: readonly string[];
  line: number;
  column: number;
};

/**
 * The key that marks a value as something other than plain data (CORE-026).
 * Tessere reserves it: no object in a script or a manifest default may use it.
 */
export const SERVICE_MODEL_VALUE_KEY = '$__value__';

/**
 * A value only known when the service starts: `%env(NAME)%`,
 * `%env(NAME, "default")%`, `%secret(NAME)%`, or a file, read as text with
 * `%file("path")%`, or as data with `%json("path")%` or `%yaml("path")%`
 * (DSL-052). For a file, `name` is its path, relative to the directory of the
 * script that `location` names.
 */
export type ServiceModelPlaceholder = {
  [SERVICE_MODEL_VALUE_KEY]: 'placeholder';
  source: 'env' | 'secret' | 'file' | 'json' | 'yaml';
  name: string;
  /**
   * The value if the variable is not set. Absent if it must be set. Only an
   * env placeholder can have one.
   */
  default?: string;
  /** True for a value from a secret, which must not be logged (NFR-002). */
  secret: boolean;
  /** Where the script reads it, for the error if it is not set (CORE-027). */
  location?: SourceLocation;
};

export type ServiceModelExpression = {
  [SERVICE_MODEL_VALUE_KEY]: 'expression';
  /** The text of the expression. */
  source: string;
  /** The indicator of the expression's engine (DSL-098). */
  engine: string;
  location?: SourceLocation;
};

/** A string made of text and expressions, which produces a string (DSL-091). */
export type ServiceModelTemplate = {
  [SERVICE_MODEL_VALUE_KEY]: 'template';
  parts: (string | ServiceModelExpression)[];
};

/** A reference to another definition, by the node it resolves to. */
export type ServiceModelReference = {
  [SERVICE_MODEL_VALUE_KEY]: 'reference';
  id: string;
  target: ServiceModelNode;
};

export type ServiceModelObject = {
  [key: string]: ServiceModelValue;
};

/**
 * An attribute's value (CORE-026). Plain data is plain JSON, and may contain the
 * other kinds of value at any depth. Those are told apart by `$__value__`.
 */
export type ServiceModelValue =
  | string
  | number
  | boolean
  | null
  | ServiceModelValue[]
  | ServiceModelObject
  | ServiceModelPlaceholder
  | ServiceModelExpression
  | ServiceModelTemplate
  | ServiceModelReference;

/** A component the script configures (CORE-025). The root node is the model. */
export type ServiceModelNode = {
  /** The qualified type name, such as `HttpListener/Route` (DSL-073). */
  type: string;
  /** The kind of the type (CORE-019). */
  kind: string;
  id?: string;
  attributes: Record<string, ServiceModelValue>;
  /** Component children and collections by name, with collections in order. */
  children: Record<string, ServiceModelNode | ServiceModelNode[]>;
  /**
   * For an alias, written `Type(@id)` without a body (DSL-106): the
   * definition it stands for, which is built once for both. An alias has no
   * attributes or children of its own.
   */
  alias?: ServiceModelReference;
  /**
   * For a block whose id is a reference, written `Type(@id) { ... }`
   * (DSL-107): the definition its id refers to.
   */
  target?: ServiceModelReference;
  source?: SourceLocation;
};
