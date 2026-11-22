// What a step of the Postgres connector stores. It holds no type of Node's
// or of the driver's, so that the package's declarations need none.

/** One row, keyed by column name, each value as JSON data. */
export type PostgresRow = Readonly<Record<string, unknown>>;

/** What a statement gave, or the last of several. */
export type PostgresConnectorResponse = {
  /** The rows it returned, in order. */
  readonly rows: readonly PostgresRow[];
  /** The rows it returned, or for a write without `RETURNING`, the rows it changed. */
  readonly rowCount: number;
  /** The first row, or null when there is none. */
  readonly row: PostgresRow | null;
};
