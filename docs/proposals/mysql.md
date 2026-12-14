# Proposal: the MySQL connector

Status: draft, 2026-11-23. Implemented, and unit tested without a database: around a stand-in for the driver, and with the real driver against a stand-in for MySQL's server that speaks its client/server protocol. By hand, it first ran against MySQL 8.4 on 2026-12-15; `npm run test:systems mysql` tests it against MySQL end to end (NFR-024). The specification's requirements wait for the proposal to be accepted (section 9).

This proposal adds `@tessere/connector-mysql`, which provides `MysqlConnector`: the [Postgres connector](postgres.md) for MySQL. It follows the same principles, and reuses what that proposal adds to the platform, declared requests and references into a connector, without changing either. This proposal describes only where MySQL makes the connector differ, and why.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 9 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Reading and writing a database](#2-reading-and-writing-a-database)
3. [What stays the same](#3-what-stays-the-same)
4. [Where MySQL differs](#4-where-mysql-differs)
5. [The connector](#5-the-connector)
6. [Changes to existing packages](#6-changes-to-existing-packages)
7. [Alternatives considered](#7-alternatives-considered)
8. [Open questions](#8-open-questions)
9. [Accepting the proposal](#9-accepting-the-proposal)

## 1. Summary

- **`MysqlConnector`**, with `Query` blocks, for MySQL 8.0 or later, through the driver [mysql2](https://sidorares.github.io/node-mysql2/docs): MIT, written in JavaScript.
- **The same script**: a step gives `query = @order-by-id` or `sql = "..."` in `options`, with `params` by name, and `tessere validate` checks them against the connector's request, which declares `sql` without an expression.
- **The same guarantees**: SQL fixed in the script, values sent apart from it, statements checked by the database when the service starts, one transaction per operation, numbers never rounded, no data in errors or events.
- **What MySQL needs besides**: a list of the statements the connector runs, since MySQL prepares statements that change tables and commit on their own; `insertId`, since MySQL has no `RETURNING`; and stopping a statement that runs too long with `KILL QUERY`, since MySQL has no time limit of its own for a write.

## 2. Reading and writing a database

```hcl
MysqlConnector(shop) {
  Config {
    host = {{ config.mysql.host }}
    database = "shop"
    user = {{ config.mysql.user }}
    password = {{ config.mysql.password }}
  }

  Queries [
    Query(order-by-id) {
      sql = "SELECT id, status, total, customer_id FROM orders WHERE id = :id"
    }

    // MySQL has no RETURNING: the second statement reads back what the
    // first inserted, in the same transaction.
    Query(add-order) {
      sql = "INSERT INTO orders (customer_id, total) VALUES (:customer, :total); SELECT id, status, created_at FROM orders WHERE id = LAST_INSERT_ID()"
    }
  ]
}

ConnectorStep(order) {
  connector = @shop
  options = {
    query = @order-by-id
    params = {
      id = {{ params.id }}
    }
  }
}
```

A step stores `{ rows, rowCount, row, insertId }`. `insertId` is the id a statement gave a row it inserted, for an `AUTO_INCREMENT` column, the first of several, or `null`. [examples/hello-mysql](../../examples/hello-mysql/index.tess) is the same service as `hello-postgres`, with a Compose file that starts MySQL with its tables, a user with only the privileges the service needs, and rows to read.

## 3. What stays the same

Everything in sections 3 to 8 of [the Postgres proposal](postgres.md#3-statements-and-parameters) holds, with these words changed:

- **Parameters** are named, `:name`, and `params` gives exactly the names the SQL uses; `undefined` fails the step. A positional `?` is refused, as `$1` is for Postgres.
- **Injection**: `sql` can't be an expression, and values go to MySQL as the parameters of a prepared statement, apart from its text.
- **Checked by MySQL**: when the service starts, with `verify`, MySQL prepares every statement of every query, which reads it and resolves every table and column it names without running it. A step's SQL is checked when it first runs.
- **One transaction per operation**, committed once its rows are read and converted; a single statement on a `readOnly` connector runs without one.
- **Values** are JSON data, and a number is a number only when it is exact.
- **Failures** have codes, `MYSQL_` where Postgres's are `PG_`, and never hold a value: MySQL quotes values in its messages, as in `Duplicate entry 'ann@example.com' for key 'customers.email'`, so what follows `entry` or `value` is written `'…'`.
- **Retries**, only of what can't have changed anything; the timeout bounds each attempt; and the same events, with MySQL's error number, `errno`, where Postgres's give `sqlState`.

## 4. Where MySQL differs

- **The statements the connector runs.** Postgres's `PREPARE` takes only statements that read and write rows, so the Postgres connector leaves the choice to Postgres. MySQL prepares almost anything, `CREATE TABLE` and `DROP TABLE` included, and a statement that changes a table commits the transaction it is in, which would break the guarantee that a step that fails has changed nothing. So the connector reads the first word of each statement, outside quotes and comments, and runs only `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH`, `VALUES` and `TABLE`. It also refuses `INTO OUTFILE` and `INTO DUMPFILE`, which write a file on the database's host, and a comment MySQL runs, `/*! ... */`, whose SQL the connector wouldn't see. Anything else is `MYSQL_INVALID_QUERY`, before anything is sent.
- **SQL as MySQL writes it.** Strings are quoted with `'` or `"`, and take backslash escapes, as MySQL reads them by default; names are quoted with backticks; comments start with `#`, `-- ` with a space, or `/*`, which don't nest. `:name` is a parameter nowhere inside them.
- **No `RETURNING`.** A write gives `rowCount`, the rows it matched, and `insertId`. Several statements run in one transaction on one connection, so `LAST_INSERT_ID()` in the next reads the row back.
- **No arrays.** A list or an object is sent as its JSON, as text, which MySQL takes for a `JSON` column and in JSON functions. To match one of a list: `WHERE id MEMBER OF (CAST(:ids AS JSON))`, in MySQL 8.0.17 or later.
- **No boolean type.** `BOOLEAN` is `TINYINT(1)`, and gives `0` or `1`. A `BIT` column gives the number its bits make.
- **Times.** Every connection sets its time zone to UTC, so a `TIMESTAMP`, which MySQL stores in UTC, is given as ISO 8601 with `Z`. A `DATETIME` has no time zone, and is given without one. A `FLOAT` is given as the shortest decimal that is it, `0.1` rather than `0.10000000149011612`.
- **Stopping a statement.** MySQL stops a `SELECT` that runs longer than the session's `max_execution_time`, which the connector sets to `timeout`, but has no such limit for a write. A statement whose connection is dropped keeps running until it ends, and is then rolled back. So when an attempt runs out of time, the connector sends `KILL QUERY` for its statement, from a connection of its own, before it drops the connection. A user may stop its own statements, so this needs no privilege.
- **The driver** refuses to send a file a server asks for, `LOAD DATA LOCAL`, unless it is given a way to read one, which the connector doesn't give; the connector also tells the server it takes no such request, by turning off the driver's `LOCAL_FILES`, so that a server that isn't the one the script meant can't ask the host for its files. A connection string's query string would set any of the driver's options, such as running several statements at once, so a connection string with one is refused: its settings are the connector's own.

## 5. The connector

Its settings are the Postgres connector's, with port `3306`, and `applicationName` given as the connection's `program_name`. Codes: `MYSQL_INVALID_REQUEST`, `MYSQL_INVALID_QUERY`, `MYSQL_INVALID_VALUE`, `MYSQL_CONSTRAINT`, `MYSQL_CONFLICT`, `MYSQL_READ_ONLY`, `MYSQL_PERMISSION`, `MYSQL_CONNECTION`, `MYSQL_TIMEOUT`, `MYSQL_TOO_MANY_ROWS`, `MYSQL_UNSAFE_NUMBER` and `MYSQL_ERROR`, from MySQL's error numbers rather than its SQLSTATE, which is too coarse: `23000` covers every constraint, `HY000` much else. A deadlock (`1213`) and a lock not granted in time (`1205`) are the conflicts that are tried again, since the connector rolls the transaction back. The events are `queries.checked`, `call.completed`, `call.retried`, `call.failed` and `connection.lost`.

## 6. Changes to existing packages

| Package                    | Change                                                                                     | Files                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `@tessere/connector-mysql` | New                                                                                        | `packages/components/connector-mysql`                                                                |
| `@tessere/tessere`         | The Standard Distribution includes it                                                      | `services.yaml`, `package.json`, `tsconfig.json`                                                     |
| Examples                   | `hello-mysql`, with its Compose file; the extended example reads loyalty points from MySQL | `examples/hello-mysql`, `examples/extended`                                                          |
| Documentation              | The Reference, the User Guide, the Internals and the logger SPEC's events                  | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md` |

Nothing changes in the platform: the declared request and the reference into a connector of [the Postgres proposal](postgres.md#9-declared-requests) serve as they are. Both connectors' queries are of the kind `query`, and a step's reference finds only its own connector's.

## 7. Alternatives considered

- **One connector for both**, `SqlConnector`, with a dialect. One block to learn, but the two differ where it matters: what each runs, how its strings are written, what a write gives back. A script names the database it works with, and its errors would still be the database's own.
- **A lexer shared with the Postgres connector.** The rules of quoting and comments differ, and so would every branch; and a component that depended on another for it would tie their releases together.
- **Leaving the choice of statements to MySQL**, as the Postgres connector leaves it to Postgres. MySQL prepares statements that commit on their own, so a list is the only way to keep a step that fails from having changed something.
- **`?` as MySQL writes parameters.** Its meaning depends on the order of the values, and a script would give a list whose items say nothing of what they are.
- **The driver `mysql`**, the older one. It has no prepared statements, so values would be written into the text of the SQL, escaped: the very thing the connector exists to avoid.
- **Returning `insertId` only when a step asks for it.** One shape of response for every step is simpler to check against a `Result`.

## 8. Open questions

- **MariaDB.** `mysql2` speaks to it, but MariaDB has no `max_execution_time`, takes `RETURNING`, and reports JSON as text. A `MariadbConnector`, or a setting, would be needed.
- **End-to-end tests against MySQL itself.** The unit tests need no database: they stand in for the driver, and for MySQL's server. What only MySQL can show, such as how it runs a statement, rolls back a transaction or stops a statement with `KILL QUERY`, belongs in end-to-end tests. Answered: `npm run test:systems mysql` runs them, with scripts of their own (NFR-018, NFR-024).
- **`LIMIT :n`.** MySQL takes an integer for `LIMIT`, and the driver sends a number as a double unless MySQL tells it the parameter's type, which recent versions do. A literal in the SQL always works.
- **SQL modes.** The connector reads strings with backslash escapes, MySQL's default. A server with `NO_BACKSLASH_ESCAPES` reads `'\'` as a whole string, so the connector could find a parameter where MySQL sees text. Reading the session's `sql_mode` would settle it.
- The open questions of [the Postgres proposal](postgres.md#15-open-questions), such as agent tools and declared responses, which apply to both.

## 9. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `CMY-`, is added to the [connector-mysql SPEC](../../packages/components/connector-mysql/SPEC.md), as `CPG-` is for Postgres, with section 4's differences.
- CONN-007 names `MysqlConnector` among the Standard Distribution's connectors, and section 1.4 lists the package.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the connector's.
- The open questions of section 8 become open questions of the specification.
