# @tessere/connector-postgres

PostgreSQL connector component for Tessere: runs SQL against a database whose tables exist, with the SQL fixed in the script and the values sent apart from it.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/runtime` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/postgres.md).

## Usage

Declare a `PostgresConnector` once, directly in `Project`, with where the database is and the statements the service runs:

```hcl
Config {
  pg = {
    host = %env(PG_HOST, "localhost")%
    user = %env(PG_USER, "shop")%
    password = %secret(PG_PASSWORD)%
  }
}

PostgresConnector(shop) {
  Config {
    host = {{ config.pg.host }}
    database = "shop"
    user = {{ config.pg.user }}
    password = {{ config.pg.password }}
  }

  Queries [
    Query(order-by-id) {
      sql = "SELECT id, status, total, customer_id FROM orders WHERE id = :id"
    }
  ]
}
```

A `ConnectorStep`'s `options` name one of the connector's queries, or give SQL of the step's own, and give the values of its parameters by name:

```hcl
ConnectorStep(order) {
  connector = @shop
  options = {
    query = @order-by-id
    params = {
      id = {{ params.id }}
    }
  }
}

ConnectorStep(customer) {
  condition = {{ state.order.row !== null }}
  connector = @shop
  options = {
    sql = "SELECT name, email FROM customers WHERE id = :id"
    params = {
      id = {{ state.order.row.customer_id }}
    }
  }
}
```

The step stores `rows`, as objects keyed by column name; `rowCount`; and `row`, the first row or `null`. The steps after it read the order as `state.order.row`. [examples/hello-postgres](../../../examples/hello-postgres/index.tess) is a small service to try.

## SQL and parameters

- **A parameter** is written `:name`, and `params` gives its value under that name. `params` must give exactly the names the SQL uses; `null` is SQL's `NULL`, and `undefined` is refused, so write an optional value as `{{ params.status ?? null }}`. `:name` inside a string, a quoted name, a dollar quote or a comment is not a parameter, and `::` is a cast. Positional parameters, `$1`, are refused.
- **Several statements**, separated by `;`, run in one transaction, and the step stores the last one's result.
- **Only reading and writing**: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE` and `VALUES`, with or without `WITH`. Postgres refuses the rest, such as `CREATE TABLE`, when it checks the statement.
- **`query = @order-by-id`** refers to a query of the step's own connector, which `tessere validate` checks.

## Safety

- **No SQL injection.** A query's `sql`, and a step's, is a string or a file of the project, never an expression: `tessere validate` refuses `sql = {{ ... }}` and templates. The values in `params` go to Postgres apart from the SQL.
- **Checked by Postgres.** When the service starts, Postgres checks every query against the database, without running it. A misspelt column stops the start, naming the query and the line and column of its SQL. SQL in a step is checked the first time it runs. `verify = false` starts the service without the check.
- **A step that fails has changed nothing.** Each operation runs in a transaction of its own, committed once its rows are read and converted. The one exception is a connection lost while the commit is under way, whose outcome isn't known: the step fails with `PG_CONNECTION`.
- **Nothing silently wrong.** A `numeric` or `bigint` that a JavaScript number can't hold exactly fails with `PG_UNSAFE_NUMBER`, rather than be rounded; cast it to text for its digits. Times are read from Postgres's text in UTC, never through a JavaScript `Date`. Two columns of the same name fail with `PG_INVALID_QUERY`.
- **No data in errors or events.** They give Postgres's message, code, constraint, table and column, never its detail or context, and the value a type error quotes is written `"…"`.

What a statement may do is up to the script and the database role. Give the role only the privileges the service needs, and set `readOnly = true` for a connector that only reads.

## Config

| Setting                                        | Default   | Meaning                                                                                      |
| ---------------------------------------------- | --------- | -------------------------------------------------------------------------------------------- |
| `connectionString`                             |           | Where the database is, as `postgresql://user:password@host:5432/database`                    |
| `host`, `port`, `database`, `user`, `password` | port 5432 | Or the parts of one                                                                          |
| `ssl`                                          | `disable` | `require`, encrypted without checking the server's certificate; or `verify`, which checks it |
| `sslCa`                                        |           | The certificate of the authority to trust for `verify`, in PEM                               |
| `readOnly`                                     | `false`   | Whether the database refuses every write of the connector                                    |
| `poolSize`                                     | `10`      | How many connections it keeps at most                                                        |
| `timeout`                                      | `30000`   | Milliseconds an attempt may take: waiting for a connection, and running its statements       |
| `maxRows`                                      | `1000`    | Rows a step may get; a statement that gives more fails, without reading the rest             |
| `retryCount`, `retryDelay`                     | `0`, `0`  | Retries, only of what can't have changed anything                                            |
| `verify`                                       | `true`    | Whether Postgres checks every query when the service starts                                  |
| `applicationName`                              | `tessere` | The name the connections give, which `pg_stat_activity` shows                                |

An operation is tried again only when a connection couldn't be had or was lost before the commit, or when Postgres rolled the transaction back as a conflict (`40001`, `40P01`). An operation that timed out is not tried again.

## Failures

A step that fails has one of these codes: `PG_INVALID_REQUEST`, `PG_INVALID_QUERY`, `PG_INVALID_VALUE`, `PG_CONSTRAINT`, `PG_CONFLICT`, `PG_READ_ONLY`, `PG_PERMISSION`, `PG_CONNECTION`, `PG_TIMEOUT`, `PG_TOO_MANY_ROWS`, `PG_UNSAFE_NUMBER` and `PG_ERROR`. The [Reference](../../../docs/reference.md#postgresconnector) says when each happens.

A workflow can't catch a step that fails yet, so ask for an answer where you can: a lookup that finds nothing gives `row = null`, and `INSERT ... ON CONFLICT (email) DO NOTHING RETURNING id` gives `row = null` when it inserted nothing.

## Events

| Event             | Level | When                                                   |
| ----------------- | ----- | ------------------------------------------------------ |
| `queries.checked` | debug | Postgres checked the queries, when the service started |
| `call.completed`  | debug | An operation completed                                 |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat    |
| `call.failed`     | warn  | An operation failed                                    |
| `connection.lost` | warn  | An idle connection of the pool failed                  |

None holds the value of a parameter or a row.

## Testing

The tests run against Postgres itself: [PGlite](https://pglite.dev), Postgres compiled to WebAssembly, served over Postgres's protocol by [test/pglite-server.mjs](test/pglite-server.mjs), so they need no Docker. With `TESSERE_TEST_PG_URL` set to a database's connection string, they run against it instead, and replace its tables `orders`, `customers`, `kinds` and `subscribers`. PGlite serves every connection from one session, so a setting one connection makes is seen by all, and it doesn't stop a statement at `statement_timeout`; the tests allow for both.

## Installation

```bash
npm install @tessere/connector-postgres
```

Requires Node.js 24 or later.

## License

[GPL-3.0-only](LICENSE)
