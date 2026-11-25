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
