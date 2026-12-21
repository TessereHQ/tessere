import type { SourceLocation } from '@tessere/core';

/** What a `GraphqlQuery` may be made without. */
export type GraphqlQueryOptions = {
  readonly description?: string | undefined;
  /** Where the script defines the query, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * A GraphQL document that steps send by its id, as `query = @product`: the
 * script type `GraphqlConnector/Query`. Its connector parses it, and
 * validates it against its schema, if it has one, when the service starts.
 */
export class GraphqlQuery {
  /**
   * @param document The document, a query or a mutation, as the script, or
   *   a file it reads, writes it.
   */
  constructor(
    private readonly id: string,
    readonly document: string,
    private readonly options: GraphqlQueryOptions = {},
  ) {}

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }
}
