// What a step of the MongoDB connector stores. It holds no type of Node's or
// of the driver's, so that the package's declarations need none.

/** One document, each value as JSON data. */
export type MongodbDocument = Readonly<Record<string, unknown>>;

/** What an operation gave. */
export type MongodbConnectorResponse = {
  /** The documents it found, in order: for find, aggregate and the findOneAnd operations. */
  readonly documents: readonly MongodbDocument[];
  /** The first of them, or null when there is none. */
  readonly document: MongodbDocument | null;
  /**
   * The documents it found or counted; or for a write, the documents it
   * inserted, matched, inserted by upsert, or deleted.
   */
  readonly count: number;
  /** The `_id` of each document it inserted, by insertOne, insertMany or upsert, in order. */
  readonly insertedIds: readonly unknown[];
  /** The first of them, or null when it inserted none. */
  readonly insertedId: unknown;
};
