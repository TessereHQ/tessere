/**
 * The values an expression can read, by name. Which names it holds depends on
 * where the expression is evaluated, as declared in the manifests. It is
 * read-only: an expression can never change it.
 */
export type ExpressionContext = Readonly<Record<string, unknown>>;

export interface IResolver {
  resolve(context: ExpressionContext): Promise<unknown>;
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
