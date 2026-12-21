import type { SourceLocation } from '@tessere/core';
import { CypherError, lineAndColumn, parseCypher } from './Cypher';
import type { Cypher } from './Cypher';
import { Neo4jQueryError } from './Errors';

/** What a `Neo4jQuery` may be made without. */
export type Neo4jQueryOptions = {
  /** Where the script defines the query, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * A query that a Neo4j connector runs when a step names it: the script type
 * `Neo4jConnector/Query`. Its Cypher is fixed when the script is written, and
 * read when the query is built, so that an error in it names its place in
 * the script.
 */
export class Neo4jQuery {
  /** The Cypher, read. */
  readonly cypher: Cypher;

  /**
   * @throws Neo4jQueryError if the Cypher holds no query or more than one,
   *   uses what the connector refuses, such as a positional parameter or a
   *   label taken from a value, or has a string, a name in backticks or a
   *   comment that is not closed.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    cypher: string,
    private readonly options: Neo4jQueryOptions = {},
  ) {
    try {
      this.cypher = parseCypher(cypher);
    } catch (error) {
      if (!(error instanceof CypherError)) {
        throw error;
      }
      const { line, column } = lineAndColumn(cypher, error.index);
      throw new Neo4jQueryError(
        `The query '${id}' can't be run: ${error.message}, at line ${line}, column ${column} of its Cypher`,
        id,
        line,
        column,
      );
    }
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getSource(): SourceLocation | undefined {
    return this.options.source;
  }
}
