// What a step of the Neo4j connector stores. It holds no type of the
// driver's, so that the package's declarations need none.

/** One record, keyed by the names of the query's RETURN, each value as JSON data. */
export type Neo4jRow = Readonly<Record<string, unknown>>;

/** What a query changed. Each is 0 for a query that only reads. */
export type Neo4jCounters = {
  readonly nodesCreated: number;
  readonly nodesDeleted: number;
  readonly relationshipsCreated: number;
  readonly relationshipsDeleted: number;
  readonly propertiesSet: number;
  readonly labelsAdded: number;
  readonly labelsRemoved: number;
};

/** What a query gave. */
export type Neo4jConnectorResponse = {
  /** The records it returned, in order. */
  readonly rows: readonly Neo4jRow[];
  /** How many records it returned. */
  readonly rowCount: number;
  /** The first record, or null when there is none. */
  readonly row: Neo4jRow | null;
  /** What it changed. */
  readonly counters: Neo4jCounters;
};
