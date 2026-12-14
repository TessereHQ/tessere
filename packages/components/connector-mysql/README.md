# @tessere/connector-mysql

MySQL connector component for Tessere: runs SQL against a MySQL database whose tables exist, with the SQL fixed in the script and the values sent apart from it.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/mysql.md), which builds on [the Postgres connector's](../../../docs/proposals/postgres.md). It works with MySQL 8.0 or later.

## Usage

Declare a `MysqlConnector` once, directly in `Service`, with where the database is and the statements the service runs:

```text
Config
  mysql
    host = %env(MYSQL_HOST, "localhost")%
    user = %env(MYSQL_USER, "shop")%
    password = %secret(MYSQL_PASSWORD)%

MysqlConnector(shop)
  Config
    host = {{ config.mysql.host }}
    database = "shop"
    user = {{ config.mysql.user }}
    password = {{ config.mysql.password }}
    ssl = "require"

  Queries
    Query(order-by-id)
      sql = "SELECT id, status, total, customer_id FROM orders WHERE id = :id"
```

A `ConnectorStep`'s `options` name one of the connector's queries, or give SQL of the step's own, and give the values of its parameters by name:

```text
ConnectorStep(order)
  connector = @shop
  options
    query = @order-by-id
    params
      id = {{ params.id }}
```

The step stores `rows`, as objects keyed by column name; `rowCount`, the rows returned, or for a write the rows it matched; `row`, the first row or `null`; and `insertId`, the id a statement gave a row it inserted, or `null`. [examples/hello-mysql](../../../examples/hello-mysql/index.tess) is a small service to try, with a Compose file that starts its database.

## SQL and parameters

- **A parameter** is written `:name`, and `params` gives its value under that name. `params` must give exactly the names the SQL uses; `null` is SQL's `NULL`, and `undefined` is refused, so write an optional value as `{{ params.status ?? null }}`. `:name` inside a string, a quoted name or a comment is not a parameter. A positional `?` is refused.
- **Only reading and writing**: the connector runs `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH`, `VALUES` and `TABLE`, and refuses anything else before it is sent, since MySQL would prepare a statement that changes a table, which commits on its own. It also refuses `INTO OUTFILE` and `INTO DUMPFILE`, and a comment MySQL runs, `/*! ... */`.
- **Several statements**, separated by `;`, run in one transaction on one connection, and the step stores the last one's result. MySQL has no `RETURNING`, so read an inserted row back with `LAST_INSERT_ID()`:

  ```sql
  INSERT INTO orders (customer_id, total) VALUES (:customer, :total);
  SELECT id, status, created_at FROM orders WHERE id = LAST_INSERT_ID()
  ```

- **Lists and objects** are sent as their JSON, as text: for a `JSON` column, and to match one of a list, as `WHERE id MEMBER OF (CAST(:ids AS JSON))`.
- **Strings** are read as MySQL reads them by default: quoted with `'` or `"`, with backslash escapes. Names are quoted with backticks.

## Safety

- **No SQL injection.** A query's `sql`, and a step's, is a string or a file of the project, never an expression: `tessere validate` refuses `sql = {{ ... }}` and templates. The values in `params` go to MySQL as the parameters of a prepared statement, apart from its text.
- **Checked by MySQL.** When the service starts, MySQL prepares every query's statements, which finds a misspelt table or column without running anything, and the service doesn't start. SQL in a step is checked when it first runs. `verify = false` starts the service without the check.
- **A step that fails has changed nothing.** Each operation runs in a transaction of its own, committed once its rows are read and converted. The one exception is a connection lost while the commit is under way, whose outcome isn't known: the step fails with `MYSQL_CONNECTION`.
- **A statement that runs too long is stopped.** MySQL stops a `SELECT` at `max_execution_time`, which the connector sets to `timeout`; for any other statement, the connector sends `KILL QUERY` before it drops the connection, so that MySQL doesn't keep running it.
- **Nothing silently wrong.** A `BIGINT` or `DECIMAL` that a JavaScript number can't hold exactly fails with `MYSQL_UNSAFE_NUMBER`, rather than be rounded; cast it to text for its digits. A `TIMESTAMP` is ISO 8601 in UTC, a `DATETIME` the same without a time zone, never through a JavaScript `Date`. `BOOLEAN`, which is `TINYINT(1)` in MySQL, gives `0` or `1`.
- **No data in errors or events.** The values MySQL quotes in its messages, as in `Duplicate entry 'ann@example.com'`, are written `'…'`.
- **No files.** The connector tells MySQL it sends no file of the host's (`LOAD DATA LOCAL`), and refuses a connection string with settings after `?`, which could change how the driver behaves.

What a statement may do is up to the script and the database user. Give the user only the privileges the service needs, and set `readOnly = true` for a connector that only reads.

## Config

| Setting                                        | Default   | Meaning                                                                                                                           |
| ---------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `connectionString`                             |           | Where the database is, as `mysql://user:password@host:3306/database`, without `?`                                                 |
| `host`, `port`, `database`, `user`, `password` | port 3306 | Or the parts of one                                                                                                               |
| `ssl`                                          | `disable` | `require`, encrypted without checking the server's certificate; or `verify`, which checks it. MySQL 8 needs one of them, as below |
| `sslCa`                                        |           | The certificate of the authority to trust for `verify`, in PEM                                                                    |
| `readOnly`                                     | `false`   | Whether the database refuses every write of the connector                                                                         |
| `poolSize`                                     | `10`      | How many connections it keeps at most                                                                                             |
| `timeout`                                      | `30000`   | Milliseconds an attempt may take: waiting for a connection, and running its statements                                            |
| `maxRows`                                      | `1000`    | Rows a step may get; a statement that gives more fails, and its connection is dropped                                             |
| `retryCount`, `retryDelay`                     | `0`, `0`  | Retries, only of what can't have changed anything                                                                                 |
| `verify`                                       | `true`    | Whether MySQL checks every query when the service starts                                                                          |
| `applicationName`                              | `tessere` | The connections' `program_name`                                                                                                   |

An operation is tried again only when a connection couldn't be had or was lost before the commit, or after a deadlock (`1213`) or a lock not granted in time (`1205`), whose transaction is rolled back. An operation that timed out is not tried again.

Set `ssl`, also for a local server. Without it, MySQL 8, whose default sign-in is `caching_sha2_password`, refuses a user who hasn't signed in over TLS since the server started. So a service can work in development, and fail with `MYSQL_CONNECTION` after the server restarts. `require` works with the certificate MySQL makes when it first starts. On a network you don't control, use `verify`.

## Failures

A step that fails has one of these codes: `MYSQL_INVALID_REQUEST`, `MYSQL_INVALID_QUERY`, `MYSQL_INVALID_VALUE`, `MYSQL_CONSTRAINT`, `MYSQL_CONFLICT`, `MYSQL_READ_ONLY`, `MYSQL_PERMISSION`, `MYSQL_CONNECTION`, `MYSQL_TIMEOUT`, `MYSQL_TOO_MANY_ROWS`, `MYSQL_UNSAFE_NUMBER` and `MYSQL_ERROR`. The error gives MySQL's error number, `errno`, its SQLSTATE, and the constraint, table and column its message names. The [Reference](../../../docs/reference.md#mysqlconnector) says when each code happens.

## Events

| Event             | Level | When                                                |
| ----------------- | ----- | --------------------------------------------------- |
| `queries.checked` | debug | MySQL checked the queries, when the service started |
| `call.completed`  | debug | An operation completed                              |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat |
| `call.failed`     | warn  | An operation failed                                 |
| `connection.lost` | warn  | An idle connection of the pool failed               |

None holds the value of a parameter or a row.

## Testing

`npm test connector-mysql` runs the connector's unit tests, which need no database. [src/MysqlConnector.test.ts](src/MysqlConnector.test.ts) stands in for `mysql2`, to try every request, statement, value, failure, retry, timeout, lost connection, check and setting. [src/Driver.test.ts](src/Driver.test.ts) runs the connector with the real driver against a stand-in for MySQL's server: a server of the test's own that speaks MySQL's client/server protocol, records what each connection sends, and gives the replies the test scripts, encoded as MySQL encodes them. So it shows what the connector asks of MySQL, on which connection and in which order, and what it makes of the driver's own values and errors.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-mysql
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
