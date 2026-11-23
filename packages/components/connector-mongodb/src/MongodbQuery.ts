import { DocumentError } from './Documents';
import { MongodbQueryError } from './Errors';
import { readOperation } from './Operation';
import type { Operation } from './Operation';

/**
 * An operation that a MongoDB connector runs when a step names it: the script
 * type `MongodbConnector/Query`. Its documents are fixed when the script is
 * written, and read when the query is built, so that an error in one names
 * its place in the query.
 */
export class MongodbQuery {
  /** The operation, read into its documents and parameters. */
  readonly operation: Operation;
  private readonly description: string | undefined;

  /**
   * @param attributes The block's attributes: its `collection`, its
   *   `operation`, and the documents the operation takes.
   * @throws MongodbQueryError if the operation misses a document it needs,
   *   gives one it doesn't take, or one MongoDB wouldn't take, such as a
   *   parameter where a name must be.
   */
  constructor(
    private readonly id: string,
    attributes: Readonly<Record<string, unknown>>,
  ) {
    const { description, ...spec } = attributes;
    this.description = typeof description === 'string' ? description : undefined;
    try {
      this.operation = readOperation(spec);
    } catch (error) {
      if (!(error instanceof DocumentError)) {
        throw error;
      }
      throw new MongodbQueryError(`The query '${id}' can't be read: ${error.message}`, id, error.path);
    }
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }
}
