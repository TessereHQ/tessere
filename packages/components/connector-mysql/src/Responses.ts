// What a step of the MySQL connector stores. It holds no type of Node's or
// of the driver's, so that the package's declarations need none.

/** One row, keyed by column name, each value as JSON data. */
export type MysqlRow = Readonly<Record<string, unknown>>;

/** What a statement gave, or the last of several. */
export type MysqlConnectorResponse = {
  /** The rows it returned, in order. */
  readonly rows: readonly MysqlRow[];
  /** The rows it returned, or for a write, the rows it matched. */
  readonly rowCount: number;
  /** The first row, or null when there is none. */
  readonly row: MysqlRow | null;
  /**
   * The id the statement gave a row it inserted, for an `AUTO_INCREMENT`
   * column, the first of several; or null when it gave none. MySQL has no
   * `RETURNING`, so this is how a step learns it.
   */
  readonly insertId: number | null;
};
