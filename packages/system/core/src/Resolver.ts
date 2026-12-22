import type { SourceLocation } from './ServiceModel';

/**
 * The values an expression can read, by name. Which names it holds depends on
 * where the expression is evaluated, as declared in the manifests. It is
 * read-only: an expression can never change it.
 */
export type ExpressionContext = Readonly<Record<string, unknown>>;

/**
 * The expression a resolver evaluates, as the script gives it, so that an
 * error can point at it.
 */
export type ResolverOrigin = {
  /** The text of the expression, without its delimiters. */
  expression: string;
  /** Where the expression is in the script. Undefined when it is not known. */
  location?: SourceLocation | undefined;
};

export interface IResolver {
  resolve(context: ExpressionContext): Promise<unknown>;
  /**
   * The expression the resolver evaluates, for one that is a single
   * expression of a script. Undefined for any other value, such as a literal,
   * a template, or a resolver built in code.
   */
  readonly origin?: ResolverOrigin | undefined;
  /**
   * What the value reads from its context, as the `check` of its
   * expressions' engines gives it: dotted paths such as
   * `state.order.status`, each stopping at the first part only known at run
   * time. Empty for a literal, and, for a template or a value that holds
   * expressions, what they all read. So that a component can tell whether a
   * value it records may hold one that a schema marks `sensitive` (OBS-013,
   * OBS-015). Undefined when it is not known, as for a resolver that isn't
   * built by the runtime's builder.
   */
  readonly reads?: readonly string[] | undefined;
  /**
   * False when an engine can't tell everything an expression of the value
   * reads, as `ExpressionCheck.readsComplete`.
   */
  readonly readsComplete?: boolean | undefined;
}

/**
 * A resolver built in code: it calls a function with the context it is
 * evaluated in, as an expression reads it. Code that creates components
 * without a script (FW-009) gives one where a script writes an expression,
 * such as a DataStep's `resolver = {{ ... }}`. The function may be async; an
 * error it throws rejects the promise `resolve` returns.
 */
export function resolver(read: (context: ExpressionContext) => unknown): IResolver {
  return { resolve: async (context) => await read(context) };
}

export class DataResolver implements IResolver {
  constructor(protected data: unknown) {
    // No initialization needed for this simple resolver
  }

  public resolve(): Promise<unknown> {
    // For now, just return the data as is. In a real implementation, you might want to parse or transform it.
    return Promise.resolve(this.data);
  }
}
