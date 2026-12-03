# Proposal: the Postgres connector and declared requests

Status: accepted and implemented, 2026-12-03. The specification now holds its requirements: CPG-001 to CPG-013 in the [connector-postgres SPEC](../../packages/components/connector-postgres/SPEC.md); CONN-008, with CONN-005 and CONN-007 amended, in [section 3.3 of SPEC.md](../../SPEC.md#33-connectors); WF-010 in the [workflow SPEC](../../packages/components/workflow/SPEC.md); `request`, `requestOf`, `within`, and keys of objects for `exactlyOne` and `atMostOne`, in the [manifest SPEC](../../packages/components/manifest/SPEC.md); the kind `query` in CORE-019, and the note on CORE-007, in the [Core SPEC](../../packages/core/SPEC.md); DSL-132, with DSL-062 and DSL-112 amended, in the [DSL SPEC](../../packages/components/dsl/SPEC.md); and the open questions of section 15 as [OQ-37](../../SPEC.md#oq-37-queries-as-tools-for-agents) to [OQ-47](../../SPEC.md#oq-47-the-name-query). Where the implementation differs from this text, the specification is authoritative. Accepting it left two of the open questions of section 15 out of the specification's: health is CONN-006, which the connector doesn't meet yet, and the Postgres listener's connection is for [its SPEC](../../packages/components/listener-postgres/SPEC.md) to decide when the listener is designed.

Implementing it changed these details of the first draft, which the text below holds:

- Each statement is sent unnamed, through a cursor, rather than as a prepared statement with a name. Postgres parses it each time it runs, so no plan is kept that a change to the schema could make wrong, and the retry of the first draft for that case (`0A000`) is gone. The connector's own check still runs once for each statement.
- The timeout bounds each attempt of an operation, as the HTTP and MCP connectors' do, rather than the operation with its retries.
- Since every operation runs in a transaction, a connection lost before the commit has changed nothing, so it is tried again; only one lost during the commit is not, except on a `readOnly` connector.
- A value of `params` that is `undefined` fails the step, rather than be sent as `NULL`.
- A connection checked out of the pool has a listener for the error it emits when it is lost, which would otherwise end the process.
- The User Guide's examples of the HTTP connector that left out `method`, which the connector requires, gave it once its request was declared.

This proposal lets workflows read and write a PostgreSQL database whose schema already exists. Two things are designed together:

- `@tessere/connector-postgres` provides `PostgresConnector`, which runs SQL statements against one database. The statements are written in the script, either once on the connector, as `Query` blocks, or in a step, and the values a run gives them are always sent apart from the SQL, as parameters.
- **Declared requests**, a change for every connector: a connector type declares, in its manifest, what a `ConnectorStep` gives it in `options`, and `tessere validate` checks each step's `options` against it. That check is what makes SQL injection impossible here, and it lets a step refer to a query of its connector by reference, `query = @order-by-id`.

The connector meets the SHOULD of CONN-007, which asks the Standard Distribution for further connectors, and declared requests meet CORE-007, which asks for request types specific to each connector.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Reading and writing a database](#2-reading-and-writing-a-database)
3. [Statements and parameters](#3-statements-and-parameters)
4. [Why SQL injection can't happen](#4-why-sql-injection-cant-happen)
5. [What a step gets](#5-what-a-step-gets)
6. [Checked by Postgres](#6-checked-by-postgres)
7. [The connector](#7-the-connector)
8. [Failures](#8-failures)
9. [Declared requests](#9-declared-requests)
10. [References into a connector](#10-references-into-a-connector)
11. [How it works](#11-how-it-works)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

Most services keep their data in a relational database, and PostgreSQL is among the most widely used. Today a script can't reach one: `@tessere/connector-postgres` is a manifest and an empty class.

The proposal adds:

- **`PostgresConnector`**: a pool of connections to one database, and the statements the service runs against it, declared once as `Query` blocks.
- **Steps that run a statement**: a `ConnectorStep`'s `options` name a query of the connector, `query = @order-by-id`, or give the SQL itself, `sql = "..."`, and give the values of its parameters in `params`.
- **No SQL injection**: the SQL is always text written in the script or in a file of the project, never built when the service runs. `tessere validate` refuses an expression in it. Values reach the database only as parameters.
- **Statements checked when the service starts**: Postgres itself checks every `Query` against the database's schema, so a misspelt column stops the service from starting rather than failing a request.
- **Declared requests**: every connector type declares what its steps' `options` hold, and the DSL checks them, as it checks everything else in a script (DSL-012). The HTTP, MCP and filesystem connectors declare theirs, so a mistake such as `operation = "raed"` is found before the service runs.
- **References into a connector**: a reference can name a block inside the definition another attribute refers to, so `query = @order-by-id` must be a query of the step's own connector.
- **Closing connectors after a failed start**: a service that fails to start closes the connectors it had already built (CONN-005), so that an open pool doesn't keep the process alive.

## 2. Reading and writing a database

A connector is declared once, with where the database is and the statements the service runs:

```hcl
Config {
  pg = {
    host = %env(PG_HOST, "localhost")%
    port = %env(PG_PORT, "5432")%
    user = %env(PG_USER, "shop")%
    pass = %secret(PG_PASS)%
  }
}

PostgresConnector(shop-db) {
  description = "The shop's orders and customers"

  Config {
    host = {{ config.pg.host }}
    port = {{ config.pg.port }}
    database = "shop"
    user = {{ config.pg.user }}
    password = {{ config.pg.pass }}
  }

  Queries [
    Query(order-by-id) {
      description = "One order, by its id"
      sql = "SELECT id, status, total, customer_id FROM orders WHERE id = :id"
    }

    Query(add-order) {
      sql = "INSERT INTO orders (customer_id, total) VALUES (:customer, :total) RETURNING id, created_at"
    }

    Query(monthly-sales) {
      sql = %file("sql/monthly-sales.sql")%
    }
  ]
}
```

`Queries` is a collection, written `Queries [ ... ]`, as a listener's `Routes` and a workflow's `Steps` are. Each `Query` has an id, unique among the connector's queries, an optional `description`, and its `sql`: a string, or a file of the project read with `%file(...)%`, which suits a long statement.

A `ConnectorStep` runs one statement. Its `options` name a query of its connector, or give the SQL itself, and give the values of the statement's parameters:

```hcl
Steps [
  ConnectorStep(order) {
    connector = @shop-db
    options = {
      query = @order-by-id
      params = { id = {{ params.id }} }
    }
  }

  ConnectorStep(customer) {
    condition = {{ state.order.row !== null }}
    connector = @shop-db
    options = {
      sql = "SELECT name, email FROM customers WHERE id = :id"
      params = { id = {{ state.order.row.customer_id }} }
    }
  }
]
```

Each step stores what the statement gave: `rows`, a list of objects, one per row, keyed by column name; `rowCount`, the number of rows the statement returned or changed; and `row`, the first row, or `null` when there is none. The steps after it read the order as `state.order.row`, and its status as `state.order.row.status`. A lookup that finds nothing is an answer, not a failure, so the second step runs only when there was an order.

A write is a statement like any other. `RETURNING` gives back what the database filled in:

```hcl
ConnectorStep(new_order) {
  connector = @shop-db
  options = {
    query = @add-order
    params = {
      customer = {{ params.customer }}
      total = {{ params.total }}
    }
  }
}
```

The order's id is then `state.new_order.row.id`.

## 3. Statements and parameters

- **Named parameters.** A parameter is written `:name` in the SQL, and its value is given under that name in `params`. The keys of `params` must be exactly the names the SQL uses: a missing key, or one the SQL doesn't use, fails the step with `PG_INVALID_REQUEST`, which catches a misspelt name. A name used twice in a statement is one parameter. `null` is a value, and is sent as SQL `NULL`; `undefined`, such as an optional parameter that wasn't given, fails the step, so it is written `{{ params.status ?? null }}`. A statement without parameters needs no `params`.
- **One style.** Postgres's own positional parameters, `$1`, are refused, so that a statement never depends on the order of values.
- **What isn't a parameter.** `:name` is a parameter only in the SQL itself, not in a string (`'...'`, `E'...'` or `$tag$...$tag$`), a quoted name (`"..."`) or a comment (`--` or `/* */`). A cast, `::`, is not one either, so `:id::bigint` is the parameter `id` cast to `bigint`.
- **Types.** Postgres infers each parameter's type from where it is used, as in `WHERE id = :id`. Where it can't, as in `SELECT :x`, it takes text, and the SQL casts it: `:x::integer`. A list is sent as a Postgres array, so that `WHERE id = ANY(:ids)` takes `ids = [1, 2, 3]`; a `json` or `jsonb` parameter is sent as JSON, a list included (section 5).
- **Several statements.** A text may hold several statements, separated by `;`. They run in order in one transaction, and the step gets the last one's result. That is how a step makes several changes that must happen together:

  ```sql
  DELETE FROM cart_items WHERE cart_id = :cart;
  DELETE FROM carts WHERE id = :cart
  ```

  Each statement takes the parameters it names, and `params` gives every name any of them uses. A single statement with a data-modifying `WITH` is the other way to make related changes at once.

- **Only reading and writing.** A statement must be a `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE` or `VALUES`, with or without `WITH`: what Postgres's `PREPARE` takes. Postgres itself refuses the others, such as `CREATE TABLE`, `SET` or `BEGIN`, when the statement is checked (section 6), so the connector keeps no list of keywords that would always be incomplete. Transactions are the connector's own (section 7).
- **Writing SQL in a string.** A string literal follows the rules of JavaScript's (DSL-053), so SQL's single quotes need no escape inside double quotes: `"... WHERE status = 'open'"`. A statement that spans lines reads better in a file, with `%file(...)%`.

## 4. Why SQL injection can't happen

SQL injection happens when a value that comes from outside, such as a request's parameter, becomes part of the text of a statement. The connector makes that impossible rather than discouraged:

- **The SQL is fixed when the script is written.** The connector declares `sql` as a plain string, both in a `Query` and in a step's `options`, without `x-tessere.expression`. `tessere validate` therefore refuses an expression or a template in it, with `DSL_NOT_ALLOWED` (DSL-092):

  ```hcl
  options = {
    sql = {{ `SELECT * FROM orders WHERE id = ${params.id}` }}   // refused
  }
  ```

  The only values `sql` takes are a string literal and `%file(...)%`, whose path is itself a literal inside the project (DSL-123). `%env(...)%` and `%secret(...)%` are not allowed either. The whole of `options` can't be an expression, `options = {{ ... }}`, since a declared request allows expressions only where it says (section 9).

- **Values are sent apart from the SQL.** Each statement is sent to Postgres with placeholders, and the values follow separately, in the protocol's own messages. No value is ever written into the text, quoted or not.
- **Names can't come from data.** Tables and columns are part of the SQL, so a run can't choose them.

What the guarantee doesn't cover is what the script's author writes. Script authors are trusted (NFR-003): a statement written to delete every row will do so, and a `SELECT` can call any function the database role may call. What a service can do to the database is decided by that role's privileges. The documentation recommends a role that may do only what the service needs, and `readOnly` for a connector that only reads (section 7).

## 5. What a step gets

| Field      | What it is                                                                 |
| ---------- | -------------------------------------------------------------------------- |
| `rows`     | The rows the statement returned, as objects keyed by column name, in order |
| `rowCount` | The rows returned, or for a write without `RETURNING`, the rows it changed |
| `row`      | The first row, or `null`                                                   |

A statement that returns two columns of the same name, such as `SELECT o.id, c.id FROM ...`, fails with `PG_INVALID_QUERY`, rather than one silently replacing the other. The SQL gives each a name of its own: `c.id AS customer_id`.

What a step stores is data that can be written as JSON: it is logged, checked against the step's `Result` and read by expressions. Each column is given as follows:

| Postgres type                                            | Value                                                                                     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `smallint`, `integer`, `real`, `double precision`, `oid` | A number                                                                                  |
| `bigint`, `numeric`                                      | A number, when it is exact; otherwise the step fails with `PG_UNSAFE_NUMBER`              |
| `boolean`                                                | `true` or `false`                                                                         |
| `json`, `jsonb`                                          | The data it holds                                                                         |
| `date`                                                   | `"2026-11-23"`                                                                            |
| `timestamp`                                              | `"2026-11-23T10:00:00.123"`, without a time zone, as stored                               |
| `timestamptz`                                            | `"2026-11-23T10:00:00.123Z"`, ISO 8601 in UTC                                             |
| `bytea`                                                  | Its bytes in Base64                                                                       |
| An array                                                 | A list of its elements, each given as above                                               |
| Anything else                                            | The text Postgres gives, such as for `text`, `uuid`, enums, `interval`, `time` and ranges |
| `NULL`                                                   | `null`                                                                                    |

- **Numbers are never rounded.** A `bigint` beyond 2^53, or a `numeric` with more digits than a JavaScript number holds, such as `12345678901234567.89`, can't be a number exactly. Rather than give a value that is silently wrong, the step fails with `PG_UNSAFE_NUMBER`, naming the column. The SQL casts such a column to text, `total::text`, to get its digits as a string.
- **Dates are never shifted.** Dates and times are read from the text Postgres sends, never through a JavaScript `Date`, which would put a `timestamp` in the time zone of the host. Every connection sets its time zone to UTC, so a `timestamptz` is given in UTC.
- **Values sent.** A parameter takes what a step's value can hold: a string, a number, a boolean, `null`, a list or an object. Postgres converts it to the parameter's type. A `json` or `jsonb` parameter is sent as the JSON of its value, so that a list stays a JSON list rather than becoming a Postgres array.
- **At most `maxRows` rows.** A step's value is held in memory and logged, so a step gets at most `maxRows` rows, 1000 by default. Rows are read through a cursor, and a statement that gives more fails with `PG_TOO_MANY_ROWS`, without the rest being loaded. A step that needs a large result reads it in pages, with `LIMIT` and `OFFSET` or a key, or lets the database do the work, as with `GROUP BY`.

## 6. Checked by Postgres

A statement can be valid SQL and still be wrong for the database: a table that isn't there, a misspelt column, a value of the wrong type. Only the database can tell, so the connector asks it.

- **When the service starts**, with `verify`, as by default, the connector connects to the database and has Postgres check every statement of every `Query`, with `PREPARE` and then `DEALLOCATE`. Postgres parses and analyses the statement against the database as it is, resolving every table, column, function and type it names, without running it. A statement it refuses stops the service from starting, with an error that names the query, where it is in the script, Postgres's message, and the line and column of the SQL it points at. This is also where a statement other than the six kinds of section 3 is refused.
- **What it learns.** `PREPARE` gives the type Postgres inferred for each parameter, which the connector uses to send `json` and `jsonb` values as JSON (section 5).
- **SQL in a step** is checked in the same way the first time the step runs, and the connector keeps the result. The connector sees a step's `options` only when the step runs, so it can't check them sooner. SQL that should be checked when the service starts is best written as a `Query`.
- **Without `verify`**, `verify = false`, the service starts while the database can't be reached, and every statement is checked the first time it runs. This suits services that must start before their database, at the price of finding a wrong statement later.

## 7. The connector

| Setting            | Default   | Meaning                                                                                                                   |
| ------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------- |
| `connectionString` |           | Where the database is, as `postgresql://user:password@host:port/database`; or the five settings below                     |
| `host`             |           |                                                                                                                           |
| `port`             | `5432`    |                                                                                                                           |
| `database`         |           |                                                                                                                           |
| `user`             |           |                                                                                                                           |
| `password`         |           |                                                                                                                           |
| `ssl`              | `disable` | `disable`; `require`, encrypted without checking the server's certificate; or `verify`, which checks it and its host name |
| `sslCa`            |           | The certificate of the authority to trust for `verify`, in PEM, such as `%file(...)%`                                     |
| `readOnly`         | `false`   | Whether the database refuses every write of this connector                                                                |
| `poolSize`         | `10`      | How many connections the connector keeps at most                                                                          |
| `timeout`          | `30000`   | Milliseconds an attempt of an operation may take before it fails                                                          |
| `maxRows`          | `1000`    | Rows a step may get                                                                                                       |
| `retryCount`       | `0`       | How many times an operation that failed in a way that is safe to repeat is tried again                                    |
| `retryDelay`       | `0`       | Milliseconds to wait before each retry                                                                                    |
| `verify`           | `true`    | Whether every `Query` is checked when the service starts                                                                  |
| `applicationName`  | `tessere` | The name the connections give, which `pg_stat_activity` shows                                                             |

- **Settings.** Like every setting of a connector, each may be an expression evaluated when the service starts, so that it comes from the project's config, and a password from a secret (CONN-004). A connection string and any of the five settings it replaces, together, are an error, and so is a connection string with its own `sslmode` beside `ssl`.
- **One transaction per operation.** Each operation runs in a transaction of its own, which is committed only once its rows have been read and converted. So a step that fails has changed nothing: a write whose result has more than `maxRows` rows, or a number that isn't exact, is rolled back. The one exception is a connection that is lost while the commit is under way, whose outcome the connector can't know; the step then fails with `PG_CONNECTION`. On a `readOnly` connector, where nothing can change, a single statement runs without a transaction of its own.
- **`readOnly`** has every connection set `default_transaction_read_only`, so Postgres itself refuses a write, with `PG_READ_ONLY`, whatever the statement.
- **The timeout** (CONN-002) bounds each attempt: waiting for a free connection, and running its statements. Each connection sets `statement_timeout`, so Postgres stops a statement that runs too long, and the connector drops a connection that doesn't answer in time, which ends its transaction. Each gives `PG_TIMEOUT`.
- **Retries** are off by default (CONN-003). With `retryCount`, an operation is tried again only when it can't have changed anything:
  - a connection that could not be opened;
  - a connection that was lost before the commit, which ended the transaction with it;
  - a transaction Postgres rolled back because it conflicted with another, as a serialization failure (`40001`) or a deadlock (`40P01`).

  An operation whose connection was lost during the commit is never tried again, since it may have committed; on a `readOnly` connector, it is. An operation that timed out is not tried again either, since trying again would add to the load that made it slow.

- **Closing** (CONN-005): when the service stops, the connector ends its connections. A connection that fails while idle in the pool is dropped, and reported as `connection.lost`, and one that is lost while a step uses it fails that step; neither ends the process, as an unhandled error of the driver would.
- **Events**, none of which holds a value of a parameter or a row:

| Event             | Level | When                                                | Data                                                                                                 |
| ----------------- | ----- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `queries.checked` | debug | The queries were checked when the service started   | `count`, `duration`                                                                                  |
| `call.completed`  | debug | An operation completed                              | `query`, the query's id, or `sql`, cut short at 200 characters; `statements`, `rowCount`, `duration` |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat | `query` or `sql`, `attempt`, `sqlState`, `error`                                                     |
| `call.failed`     | warn  | An operation failed                                 | `query` or `sql`, `code`, `sqlState`, `error`, `duration`                                            |
| `connection.lost` | warn  | An idle connection of the pool failed               | `error`                                                                                              |

The SQL of a step is part of the script, not data, so `call.completed` may name it.

## 8. Failures

A step that fails has one of these codes:

| Code                 | When                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PG_INVALID_REQUEST` | `params` misses a name the SQL uses, has one it doesn't use, gives `undefined` for one, or isn't an object                                         |
| `PG_INVALID_QUERY`   | Postgres refuses the statement: its syntax, a table or column that doesn't exist, a statement of a kind not taken, or two columns of the same name |
| `PG_INVALID_VALUE`   | A value doesn't fit its type, such as `"abc"` for an `integer` (Postgres's class `22`)                                                             |
| `PG_CONSTRAINT`      | A constraint refused a change: unique, foreign key, not null, check or exclusion (class `23`), naming it                                           |
| `PG_CONFLICT`        | The transaction conflicted with another, and retries didn't help (`40001`, `40P01`)                                                                |
| `PG_READ_ONLY`       | A write on a `readOnly` connector (`25006`)                                                                                                        |
| `PG_PERMISSION`      | The role may not do it (`42501`)                                                                                                                   |
| `PG_CONNECTION`      | The database can't be reached, refused the credentials (class `28`), or the connection was lost                                                    |
| `PG_TIMEOUT`         | The operation took longer than `timeout`                                                                                                           |
| `PG_TOO_MANY_ROWS`   | The statement gave more than `maxRows` rows                                                                                                        |
| `PG_UNSAFE_NUMBER`   | A `bigint` or `numeric` can't be a number exactly                                                                                                  |
| `PG_ERROR`           | Anything else, with Postgres's code, `sqlState`                                                                                                    |

The error gives Postgres's message, its `sqlState`, and the constraint, table and column it names. It never gives Postgres's `detail` or context, which can hold the values of a row or a parameter, such as `Key (email)=(ann@example.com) already exists`. For a value that doesn't fit its type, whose message quotes the value itself, such as `invalid input syntax for type integer: "abc"`, the connector says what went wrong in its own words. So neither the error nor the events hold data the service was given.

**Answers, not failures.** A workflow can't catch a step that fails yet ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)), so what a workflow must handle is better asked as a question with an answer:

- A lookup that finds nothing gives `row = null`, and the steps after it have a `condition`.
- An insert that may clash with a row that exists says what to do then, and gives `row = null` when nothing was inserted:

  ```sql
  INSERT INTO subscribers (email) VALUES (:email)
  ON CONFLICT (email) DO NOTHING
  RETURNING id
  ```

## 9. Declared requests

What a `ConnectorStep` gives its connector, its request, depends on the connector: an HTTP call has a method and a path, a file operation has a path and a format, and a statement has its SQL and parameters. Today none of it is checked before the service runs. `ConnectorStep` declares `options` as `{ type: object, x-tessere: { expression: runtime } }` ([its manifest](../../packages/components/workflow/manifest.yaml)), so:

- its keys are not checked, and `operation = "raed"` passes `tessere validate`;
- an expression may be written anywhere inside it, since the permission of `x-tessere.expression` holds for every value nested in it (DSL-092), and can't be taken back further down;
- a reference can't be written in it, since no property inside it declares `x-tessere.reference` (DSL-060).

The second is why SQL couldn't be made safe there: nothing could refuse `sql = {{ ... }}`. This section proposes three rules.

- **The request is the step's `options`.** A `ConnectorStep` gives its connector's request in `options`, and only there. Its other entries, `connector`, `description`, `condition`, `Result` and `logLevel`, are its own, whatever the connector, so no connector adds entries to the step.
- **Every connector type declares its request.** A connector type's manifest declares `request`, beside its `schema`: an object schema in the profile of manifests (CORE-029), whose properties may have any option of `x-tessere`, as those of a type's schema do. Postgres declares:

  ```yaml
  request:
    type: object
    properties:
      query:
        description: A query of the step's connector
        x-tessere: { reference: query, within: connector }
      sql:
        type: string
        minLength: 1
        description: The statement, when it isn't one of the connector's queries
      params:
        type: object
        description: The values of the statement's parameters, by name
        x-tessere: { expression: runtime }
    additionalProperties: false
    x-tessere: { exactlyOne: [query, sql] }
  ```

- **The DSL checks `options` against it.** A step's `options` are checked against the request of the type of its connector: their keys, the values written as literals, their references, the entries they require, and where an expression, a template or a placeholder may appear, as the request's own `x-tessere` options say. `options` left out is checked as `{}`, so a request that requires an entry reports it missing. The scope of the expressions is the step's: `params`, `state` and `config`.

How the DSL finds the request: `ConnectorStep`'s `options` becomes `{ type: object, x-tessere: { requestOf: connector } }`. `requestOf`, a new option of `x-tessere` (CORE-018), says that the value's schema is the `request` of the type of the definition its block's attribute `connector` refers to. It replaces `expression: runtime`, so that the request alone says where expressions go. When the connector can't be resolved, or its type isn't known, `options` is left unchecked: the reference's own error is reported.

The DSL already does the parts of this for other values, which the change reuses:

- It looks into the definition another attribute refers to, for `keysOf` (DSL-063) and for `x-tessere.schemas` (DSL-122). Every definition is collected before any block is checked, so the order of a step's entries doesn't matter.
- It checks an object written as a literal against a schema: the keys it requires, as `DSL_MISSING_REQUIRED`, and those it doesn't declare, as `DSL_INVALID_VALUE`, listing those it takes.
- `exactlyOne` and `atMostOne` are checked today only on the entries of a block (CORE-018). The proposal checks them on the keys of an object value too, so that `options` gives a `query` or an `sql`, not both and not neither.

When the service starts, nothing changes in how a step is built. The runtime turns `options` into one resolver, as it does a run-time value: literals stay as they are, a reference is its instance, and each expression is evaluated on every run. `ConnectorStep` calls `connector.do(await options.resolve(context))`, as today. The check of values when the service starts (FW-003) leaves `options` to the DSL, as it does run-time values, and the connector still checks what it is given, since the request it receives is only known when the step runs.

**The existing connectors** declare requests that keep what they take today. Every property allows an expression where one is allowed now, so no script needs to change; what changes is that what is written as a literal is checked before the service runs.

| Connector             | Request                                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HttpConnector`       | `method` (one of its methods) and `path`, both required, as `HttpConnectorRequest` requires them; `query`, `headers` and `body`                                                                               |
| `McpConnector`        | `tool`, required; `arguments`                                                                                                                                                                                 |
| `FilesystemConnector` | `operation`, required, one of its eight; and every argument of any operation: `path`, `from`, `to`, `content`, `format`, `mode`, `createDirectories`, `pattern`, `type`, `limit`, `overwrite` and `recursive` |
| Scaffolds             | `{ type: object, additionalProperties: false }`: the GraphQL, gRPC, Kafka, AMQP, MongoDB and Redis connectors take nothing until each is designed                                                             |

The filesystem connector's request is one flat list, since the profile of manifests has no `oneOf` (CORE-029): which arguments go with which operation is still checked by the connector, when it runs.

**Enforcing it.** A connector type without `request` can't be checked, so:

- the runtime refuses one when it loads a distribution, naming the package, as it already refuses a type whose events break CORE-039;
- the verification of manifests lists the rule (CORE-031), for when it exists (CORE-030 to CORE-032 are not implemented yet);
- until then, a test of the repository checks that each of Tessere's own connector types declares one.

## 10. References into a connector

A reference, `@id`, refers today only to one of the root block's definitions, such as a connector or a workflow (DSL-062). A `Query` is inside its connector, so `query = @order-by-id` needs a reference that looks there.

- **`within`.** A property whose `x-tessere` declares `reference: <kind>` may also declare `within: <attribute>`. Its reference then resolves to a block of that kind, with that id, in the collections of the definition that the attribute of the same block refers to. Postgres's `query` declares `reference: query, within: connector`, so `@order-by-id` is looked for among the `Queries` of the step's connector, `@shop-db`.
- **Checked by `tessere validate`**, against that connector only:
  - An id it doesn't have is `DSL_UNRESOLVED_REFERENCE`: `@shop-db has no query 'order-by-idd'. Available: order-by-id, add-order, monthly-sales`.
  - There is no fallback. A query with the same id in another connector isn't found, nor is a definition of the project with that id, such as a workflow `order-by-id`.
  - A string, `query = "order-by-id"`, is `DSL_INVALID_VALUE`, as for every reference.
  - When `connector` itself can't be resolved, only that is reported.
- **One instance.** In the service model, the reference's target is the `Query` block inside the connector, as an alias's target is the block it stands for (DSL-106). The runtime builds each block once, so the step's `query` is the very query the connector holds, and the connector refuses one that isn't its own.
- **A new kind, `query`.** Core defines the kinds that references and slots name (CORE-019). `query` is added without an interface of Core, as `route` has none: a query's contract belongs to the connector that holds it. The ids of a connector's queries are unique among them (DSL-061), not across the project, so two connectors may each have an `order-by-id`.

This answers part of [OQ-23](../../SPEC.md#oq-23-ids-of-nested-definitions), which notes that nothing refers to a nested definition by its id: a query is the first that something does.

## 11. How it works

```
ConnectorStep ──options──> PostgresConnector.do ──pg.Pool──> PostgreSQL
                                  │
                           PostgresQuery  (one per Query, checked when the service starts)
```

- **`Sql`** reads a statement's text once: it finds the parameters, outside strings, quoted names and comments, and writes `$1`, `$2`, ... in their place, and splits a text into its statements.
- **`PostgresQuery`** is the script type `PostgresConnector/Query`. It reads its SQL when it is built, so that an error in it, such as a `$1`, names its place in the script.
- **`PostgresConnector`** is built with its `Config`, its queries and its events. A call of its manifest, which the runtime awaits while the service starts, checks the queries (section 6). `do(request)` takes a free connection of the pool, runs the statements in a transaction, reads the rows through a cursor, converts them, and commits. `close()` ends the pool.
- **The driver** is [node-postgres](https://node-postgres.com), `pg`, with `pg-cursor`: MIT, written in JavaScript, with no native code, so the Standard Distribution's image needs no binary for it. Each statement is sent unnamed, with its values apart, through a cursor that reads at most `maxRows` + 1 rows. The transaction costs a round trip each to begin and commit; a single statement on a `readOnly` connector saves them.
- **Closing after a failed start.** Today, when one block can't be built, the service stops starting without closing the connectors it had already built ([Builder.ts](../../packages/runtime/src/Builder.ts), [Runtime.ts](../../packages/runtime/src/Runtime.ts)). For a connector that connected while it was built, such as one that checked its queries, that leaves connections open, which can keep the process from ending. The runtime closes them before it reports the failure.

## 12. Changes to existing packages

| Package                                          | Change                                                                                                                                                                         | Files                                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `@tessere/core`                                  | The kind `query`                                                                                                                                                               | `SPEC.md`                                                                                            |
| `@tessere/manifest`                              | `request` on a connector type; `requestOf` and `within` in `x-tessere`; `exactlyOne` and `atMostOne` on object values; the value checker leaves a `requestOf` value to the DSL | `src/Manifest.ts`, `src/Schema.ts`, `SPEC.md`                                                        |
| `@tessere/dsl`                                   | `options` checked against the connector's request; references `within` a definition, in the checks and the service model                                                       | `src/Validator.ts`, `src/ServiceModelBuilder.ts`, `SPEC.md`                                          |
| `@tessere/runtime`                               | A `requestOf` value built as one resolver; a connector type without `request` refused; connectors closed after a failed start                                                  | `src/Builder.ts`, `src/ServiceLocator.ts`                                                            |
| `@tessere/workflow`                              | `ConnectorStep`'s `options` declares `requestOf: connector`                                                                                                                    | `manifest.yaml`, `SPEC.md`                                                                           |
| `@tessere/connector-http`, `-mcp`, `-filesystem` | Their requests                                                                                                                                                                 | `manifest.yaml`, `SPEC.md`                                                                           |
| The scaffold connectors                          | A request that takes nothing                                                                                                                                                   | `manifest.yaml`                                                                                      |
| `@tessere/connector-postgres`                    | Implemented                                                                                                                                                                    | `packages/components/connector-postgres`                                                             |
| `@tessere/tessere`                               | The Standard Distribution includes the Postgres connector                                                                                                                      | `services.yaml`, `package.json`, `tsconfig.json`                                                     |
| Examples                                         | `hello-postgres`, the smallest service with a database; the extended example uses queries, SQL in a step and several statements                                                | `examples/hello-postgres`, `examples/extended`                                                       |
| Documentation                                    | The Reference, the User Guide, the Internals and the logger SPEC's events                                                                                                      | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md` |

`examples/hello-postgres` holds its tables, a role for the service with only the privileges it needs, rows to read, and a Compose file that starts a database with them. The tests of the examples only validate them, so they need no database.

## 13. Alternatives considered

- **Entries of the connector's own on the step**, as in `ConnectorStep(order) { connector = @shop-db; query = @order-by-id }`. A line shorter, but:
  - a block's entries are what its type's schema declares (CORE-028); here they would depend on another definition. Where the DSL looks into another definition today, for `keysOf` (DSL-063) and `x-tessere.schemas` (DSL-122), it shapes a value, never which entries a block has;
  - the constructor's arguments are properties of the type's schema (CORE-020, CORE-031), so the step would need a new way to receive entries it doesn't declare, and the check when the service starts (FW-003) a schema made of two;
  - the step's entries and the connectors' would share one set of names. A connector could take no `condition` or `description` of its own, and an entry the step gains later, such as a timeout or one for errors ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)), could break a connector written elsewhere.
- **Requests that a connector may declare, or not.** A smaller change, with the existing connectors left as they are. But a declared request would have to take back the permission for expressions that `options` gives everything inside it, which no other value can do (DSL-092), and steps of the other connectors would stay unchecked.
- **SQL in `options` as they are.** Nothing could refuse `sql = {{ ... }}`.
- **Only named queries**, no SQL in a step. As safe, but every lookup would need a `Query`, and SQL in a step is as safe under its request: the rule is about how SQL is written, not where.
- **Operations on tables**, such as `operation = "select"`, `table = "orders"`, `where = { status = "open" }`. Shorter for one table, but a second, weaker query language, without joins or aggregates, that every reader would have to learn beside SQL; and its tables and columns could come from data, so they would have to be checked against the database's catalog. Left open (section 15).
- **A step type of the connector's own**, such as `PostgresStep`. It needs no change elsewhere, but it ties a connector package to the workflow component's steps, and gives each connector a step of its own to learn.
- **`Query` as a definition of the project**, `PostgresQuery(order-by-id) { connector = @shop-db ... }`. References would work as they do, but a query would be written apart from its connector, and its id would have to be unique across the project.
- **`Query` blocks written directly in the connector**, without `Queries [ ... ]`, as an inline collection (DSL-126). A line shorter, but only the project's collections are inline; every collection inside a component is written with its name.
- **Positional parameters**, `$1`, as Postgres writes them. Nothing to translate, but a statement's meaning would depend on the order of its values, and a step would give a list, `params = [ ... ]`, whose items say nothing of what they are.
- **The driver `postgres`.** Fast, and safe through tagged templates, `` sql`... ${value}` ``, a form a script can't use. `pg` is the driver most used, with a pool and cursors, and parameters sent apart, which is what the connector needs.
- **JavaScript's `Date` and floating-point numbers for values**, as `pg` gives them by default. Simpler, but a `timestamp` would be shifted to the host's time zone, and a large `bigint` or a `numeric` rounded without a word.
- **Checking statements only when they first run.** The service would start with its database down, but a wrong statement would be found by a request. Offered as `verify = false`.

## 14. Phases

| Phase                        | Contents                                                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Declared requests         | `request`, `requestOf`, `within`, `exactlyOne` on object values and the kind `query`; refusing a connector type without a request; the requests of the existing connectors; closing connectors after a failed start |
| 2. The connector             | `Sql`, `PostgresQuery` and `PostgresConnector`, with tests on a real database (below)                                                                                                                               |
| 3. Distribution and examples | The Standard Distribution includes the connector; `examples/hello-postgres` and the extended example; the Reference, the User Guide, the Internals and the logger SPEC                                              |
| Later                        | Section 15                                                                                                                                                                                                          |

The connector's tests run against Postgres itself, without Docker, so that the pre-commit hook and CI run them as they are: [PGlite](https://pglite.dev), Postgres compiled to WebAssembly, served over Postgres's protocol by `pglite-socket` in a process of its own, so that `pg` connects to it as to any server. When `TESSERE_TEST_PG_URL` names a database, the same tests run against it instead. What PGlite can't show, such as many connections at once, a lost connection and a statement that is cancelled, is tested with a pool that stands in for `pg`'s.

## 15. Open questions

- **Queries as tools for agents.** The connector could be a tool provider (`IToolProvider`), as the MCP connector is, so that an agent could run a connector's queries: `Connector(@shop-db) { include = ["order-by-id"] }`. A query would need a description and a schema of its parameters for the model, and a write would need approval ([OQ-28](../../SPEC.md#oq-28-approving-actions)).
- **The parameters of a query, declared.** A `Query` could declare its parameters, `Params { id = integer }`, so that `tessere validate` checks a step's `params` against them, as `keysOf` checks a workflow's (DSL-063), and so that an agent's tool has a schema.
- **Checking a step's SQL when the service starts.** A connector could be given the part of a step's request known when the service starts, such as its `sql`, through an optional `IConnector.prepare`, so that SQL in a step is checked as a `Query` is. The HTTP connector could check its paths in the same way.
- **Declared responses**, the other half of CORE-007: a connector type could declare what a step gets, so that `tessere validate` checks what later steps read of it, such as `state.order.row`, as it checks a workflow's result (DSL-122). A row's columns would need the query's, which only the database knows.
- **Operations on tables**, for the simplest reads and writes without SQL (section 13).
- **Transactions across steps.** A transaction is one operation today. One that spans steps waits for a workflow that can handle a failed step ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)), and for durability.
- **Health** (CONN-006). The connector could report whether it can reach its database, once the runtime has readiness checks (RT-006).
- **Large results.** A step gets at most `maxRows` rows. Reading a result in pages across steps, or handing it on as a stream, would let a workflow handle more.
- **Changes to the schema while the service runs.** A statement is checked when the service starts, or when it first runs. A change to the database after that is found only by the statements it breaks, when they run.
- **Procedures.** `CALL` isn't one of the statements taken, since `PREPARE` doesn't take it.
- **Other ways to sign in**, such as tokens of a cloud provider's identity service in place of a password.
- **The Postgres listener.** `@tessere/listener-postgres`, a scaffold, is meant to start workflows on Postgres's notifications (`LISTEN` and `NOTIFY`). It could take its connection from a `PostgresConnector`, rather than a connection string of its own.
- **The name `Query`.** A `Query` may also insert, update or delete. `Statement` would be more exact, and `Query` is the word most people use.

## 16. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `CPG-`, is added to the [connector-postgres SPEC](../../packages/components/connector-postgres/SPEC.md). It covers the connector's settings; queries and their SQL; the request of a step; parameters and statements; the checks of Postgres, when the service starts and on first use; transactions, and that a step that fails has changed nothing; values and their types, `maxRows` and exact numbers; the timeout, retries and closing; the failures and their codes; and the events. Ids are given then, since ids are never reused.
- A new requirement, CONN-008, says that every connector type declares its request, and that a step's `options` are checked against it. CORE-007 notes that a declared request meets it.
- WF-010, in the [workflow SPEC](../../packages/components/workflow/SPEC.md), says that a `ConnectorStep` gives its connector's request in `options`, and only there.
- The [manifest SPEC](../../packages/components/manifest/SPEC.md) adds `request` to the fields of a type (CORE-016); `requestOf` and `within` to the options of `x-tessere`, and object values to `exactlyOne` and `atMostOne` (CORE-018); and the rule to the verification of manifests (CORE-031). Core's SPEC adds the kind `query` (CORE-019).
- The [DSL SPEC](../../packages/components/dsl/SPEC.md) amends DSL-062 for references `within` a definition, and adds the rule for checking `options` against a request.
- CONN-005 says that the runtime closes the connectors it built when a service fails to start.
- CONN-007 names `PostgresConnector` among the Standard Distribution's connectors.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the connector's.
- Appendix C notes that SQL is fixed when a script is written, and values sent apart from it, so that data can't change a statement.
- The open questions of section 15 become open questions of the specification.
