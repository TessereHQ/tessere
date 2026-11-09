/** Where a piece of a script starts. `line` and `column` are zero-based. */
export interface SourceLocation {
  file: string | null;
  /** The files that led to `file`, nearest importer first. */
  importChain: readonly string[];
  line: number;
  column: number;
}

/**
 * The key that marks a value as something other than plain data (CORE-026).
 * Tessere reserves it: no object in a script or a manifest default may use it.
 */
export const SERVICE_MODEL_VALUE_KEY = '$__value__';

/** A value only known when the service starts: `%env(NAME)%` or `%secret(NAME)%`. */
export interface ServiceModelPlaceholder {
  $__value__: 'placeholder';
  source: 'env' | 'secret';
  name: string;
  /** True for a value from a secret, which must not be logged (NFR-002). */
  secret: boolean;
}

export interface ServiceModelExpression {
  $__value__: 'expression';
  /** The text of the expression. */
  source: string;
  /** The indicator of the expression's engine (DSL-098). */
  engine: string;
  location?: SourceLocation;
}

/** A string made of text and expressions, which produces a string (DSL-091). */
export interface ServiceModelTemplate {
  $__value__: 'template';
  parts: (string | ServiceModelExpression)[];
}

/** A reference to another definition, by the node it resolves to. */
export interface ServiceModelReference {
  $__value__: 'reference';
  id: string;
  target: ServiceModelNode;
}

export interface ServiceModelObject {
  [key: string]: ServiceModelValue;
}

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
export interface ServiceModelNode {
  /** The qualified type name, such as `HttpListener/Route` (DSL-073). */
  type: string;
  /** The kind of the type (CORE-019). */
  kind: string;
  id?: string;
  attributes: Record<string, ServiceModelValue>;
  /** Component children and collections by name, with collections in order. */
  children: Record<string, ServiceModelNode | ServiceModelNode[]>;
  source?: SourceLocation;
}
