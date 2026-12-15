---
description: >-
  Read it before you read or write a PostgreSQL database: queries and the values they take, what a step stores and as
  which type, finding nothing, changes that must happen together, what a constraint does to a workflow, the
  connection, and why a test with a mock doesn't see wrong SQL.
---

# PostgreSQL

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type PostgresConnector` lists its settings, and what a step sends and stores.

```tess
PostgresConnector(library)
  Config
    host = {{ config.pg.host }}
    port = {{ config.pg.port }}
    database = "library"
    user = {{ config.pg.user }}
    password = {{ config.pg.password }}
  Queries
    // Without a text, every tool. The cast says what type a null has.
    Query(find-tools)
      sql = "SELECT id, name, stock, deposit FROM tools WHERE :text::text IS NULL OR name ILIKE '%' || :text || '%' ORDER BY name LIMIT 50"
```

```tess
ConnectorStep(tools)
  connector = @library
  options
    query = @find-tools
    params
      // undefined would fail the step.
      text = {{ params.text ?? null }}

DataStep(result)
  resolver
    tools = {{ state.tools.rows }}
```

A step gives a `query`, or `sql` of its own. Prefer a `Query`: Postgres checks those when the script starts, and a misspelt column stops it there. The `sql` of a step is checked when it first runs. Longer SQL goes in a file: `sql = %file("sql/find-tools.sql")%`.

## Values

- **SQL is never an expression.** Its values are parameters, written `:name`, never `$1`, and without quotes around them: in `'%:text%'` it is plain text.
- **`params` gives exactly the names that the SQL uses.** One too few, one too many or an `undefined` fails the step when it runs. `validate` doesn't compare them.
- A list needs `id = ANY(:ids)`. `id IN (:ids)` passes the check at the start, and fails when it runs.
- Cast a parameter whose type Postgres can't tell, as in `:text::text IS NULL` or `CURRENT_DATE + :days::int`. An object goes into a `jsonb` column as it is.
- A workflow has no clock, so let the SQL use `now()` and `CURRENT_DATE`, which are in UTC.

## What a step stores

`rows`, the first of them as `row`, and `rowCount`.

- **Finding nothing is no failure:** `row` is `null`, so check it before you read from it.
- **A change without `RETURNING` has no rows,** and `row` is `null` also when it changed some. Read `rowCount`, or let the SQL return what it changed.
- **Names are in lower case:** `stock AS inStock` gives `instock`. Use the names of the columns, or quote one, `AS "inStock"`, in a string with `'` around it.
- `numeric` and `bigint`, which `count(*)` and `sum` give, are numbers. **One that JavaScript can't hold exactly fails the step,** so that `avg(stock)` works for some rows and fails for others: write `round(avg(stock), 2)`.
- A `date` is text such as `2026-03-16`, a `timestamptz` such as `2026-03-16T09:30:00.12Z`, and a `timestamp` the same without the `Z`, which a schema's `date-time` refuses. `jsonb` is the data that it holds.
- More than 1000 rows fail the step, rather than be cut off: use `LIMIT`, or raise `maxRows`.
- Two columns of one name fail the step, as `SELECT *` with a `JOIN` often gives. List the columns.

## Changes that belong together

**Each step is a transaction of its own.** When a later step fails, what an earlier one changed stays. So put changes that belong together in one `sql`, with a `;` between the statements. They all happen or none does, and the step stores what the last one gives:

```tess
// Two statements, in one transaction.
Query(remove-member)
  sql = "DELETE FROM loans WHERE member_id = :id; DELETE FROM members WHERE id = :id"
```

A statement that changes no row doesn't stop the next one. Where the second depends on what the first did, write one statement:

```tess
// One statement, so that a loan is added only if a tool was taken.
Query(lend-tool)
  sql = "WITH taken AS (UPDATE tools SET stock = stock - 1 WHERE id = :tool AND stock > 0 RETURNING id) INSERT INTO loans (tool_id, member_id, due) SELECT id, :member, CURRENT_DATE + :days::int FROM taken RETURNING id, due"
// ...
// No row isn't a failure: row is null.
HaltStep(none_left)
  condition = {{ state.loan.row === null }}
  resolver
    outcome = "none-left"
```

This also holds when two calls come at once, where one step that looks at the stock and another that changes it would lend the last one twice.

## What fails the step

A constraint that refuses a change, a value that doesn't fit its type, a timeout and a database that doesn't answer fail the step, and the workflow with it. Nothing can catch that, so where you expect a clash, let the SQL answer instead, with `row` as `null`:

```tess
Query(add-member)
  sql = "INSERT INTO members (email) VALUES (:email) ON CONFLICT (email) DO NOTHING RETURNING id"
```

`retryCount` repeats only what can't have changed anything, such as a connection that couldn't be had, so it is safe for changes too.

## The connection

- Take the password from `%secret(PG_PASSWORD)%` in the root block's `Config`. A whole address, `connectionString = {{ config.database_url }}`, stands in place of `host`, `port`, `database`, `user` and `password`.
- It isn't encrypted unless you say so, which a hosted database often demands: `ssl = "require"`, or `ssl = "verify"` to check the certificate too.
- **With `Queries`, nothing starts without the database,** which checks them then. `verify = false` leaves that to their first run.
- The connector runs only `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE` and `VALUES`. Leave tables to the project's own migrations, and say which ones the script expects.

## Test it

```tess
Connector(@library)
  Call
    times = 1
    // The query and its params, as the step writes them.
    request
      query = @lend-tool
      params
        tool = 4
        member = 7
        days = 14
    // All three, as Postgres would give them.
    response
      rows
        - id = 31
          due = "2026-03-16"
      rowCount = 1
      row
        id = 31
        due = "2026-03-16"
```

**A mock runs no SQL.** A misspelt column or table, a name in `params` that the SQL doesn't use, and a type that Postgres gives otherwise all pass. So give the `request` with all its `params`, and write the `response` with the column names and types above. Tell the user that the SQL itself is untested, and if a database is at hand, run the script against it: the start alone checks each `Query`.

A constraint that refuses is an `error` with the `code` `PG_CONSTRAINT`, and a database that can't be reached one with `PG_CONNECTION`.
