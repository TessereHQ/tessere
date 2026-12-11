/**
 * The types a schema can give a value. A `map` is an object whose keys are
 * data, and whose values all have one schema; `any` accepts any value.
 */
export type SchemaType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'map' | 'any';

/**
 * The shape of a value, as a script writes it in a `Params`, `Result` or
 * `Output` block: the schema language of Tessere (SCH-001). The type is always
 * given here, also where a script leaves it implied, and a named schema a
 * script refers to, as in `type = @address`, is written out in place.
 */
export type Schema = {
  readonly type: SchemaType;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  /** Example values, each of which matches the schema. */
  readonly examples?: readonly unknown[] | undefined;
  /** Whether `null` is accepted too. */
  readonly nullable?: boolean | undefined;
  /** Whether the value holds a secret or personal data, left out of logs and events (WF-024). */
  readonly sensitive?: boolean | undefined;
  /** The values allowed: strings, or integers, all of one type. */
  readonly enum?: readonly (string | number)[] | undefined;
  /** A built-in format, or one of the distribution (SCH-020). */
  readonly format?: string | undefined;
  /** In characters, counted as code points. */
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  /** An ECMAScript regular expression, with the `u` flag, that the whole string matches. */
  readonly pattern?: string | undefined;
  readonly minimum?: number | undefined;
  readonly maximum?: number | undefined;
  readonly exclusiveMinimum?: number | undefined;
  readonly exclusiveMaximum?: number | undefined;
  /** The schema of an array's items. */
  readonly items?: Schema | undefined;
  readonly minItems?: number | undefined;
  readonly maxItems?: number | undefined;
  readonly uniqueItems?: boolean | undefined;
  /** An object's properties, in the order they are written. */
  readonly properties?: readonly SchemaProperty[] | undefined;
  /** Whether an object accepts keys it doesn't declare, unchecked. Objects are closed otherwise. */
  readonly additionalProperties?: boolean | undefined;
  /** The schema of a map's values. */
  readonly values?: Schema | undefined;
};

/** One property of an object schema. */
export type SchemaProperty = {
  readonly name: string;
  readonly schema: Schema;
  /** Whether the property must be given. By default it may be left out. */
  readonly required?: boolean | undefined;
  /**
   * The value the property gets when it is left out. A property has a
   * default when the key is present, even if the default is `null`.
   */
  readonly default?: unknown;
};

/** What is wrong with a value, according to its schema (SCH-030). */
export type Problem = {
  /** Where the value is, as an expression reads it, such as `items[2].quantity`. Empty for the whole value. */
  readonly path: string;
  /** What kind of problem it is, such as `required`, `type` or `minimum`. */
  readonly code: string;
  /** A sentence for people and models, which doesn't show the value. */
  readonly message: string;
};

/**
 * A format a distribution adds, besides the built-in ones (SCH-021): a
 * pattern, or a check in code.
 */
export type SchemaFormat = {
  /** The type of the values it applies to. */
  readonly type: SchemaType;
  readonly description?: string | undefined;
  /** For a pattern-based format, the pattern the whole value matches. */
  readonly pattern?: string | undefined;
  /** Whether a value of the format's type is valid. */
  readonly test: (value: unknown) => boolean;
};

/** The formats of a distribution, by name. */
export type SchemaFormats = Readonly<Record<string, SchemaFormat>>;
