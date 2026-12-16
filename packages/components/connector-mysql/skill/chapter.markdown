---
description: >-
  Read it before you read or write a MySQL database: queries and their values, a list, dates and time zones, which types
  come back, the id of a new row, what rowCount counts, changes that must happen together, deadlocks, and why a test
  with a mock doesn't see wrong SQL.
---

# MySQL

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type MysqlConnector` lists its settings, and what a step sends and stores.

```tess
MysqlConnector(campsite)
  Config
    // ...
    database = "campsite"
    user = {{ config.mysql.user }}
    password = {{ config.mysql.password }}
    // Without TLS, MySQL 8 refuses a user's first sign-in.
    ssl = "require"
    // ...
  Queries
    // Without a choice of power, every pitch that is free.
    Query(free-pitches)
      sql = "SELECT id, name, power, price FROM pitches WHERE (:power IS NULL OR power = :power) AND NOT EXISTS (SELECT 1 FROM bookings WHERE pitch_id = pitches.id AND arrives < :departs AND departs > :arrives) ORDER BY price, name LIMIT 50"
```

```tess
ConnectorStep(free)
  connector = @campsite
  options
    query = @free-pitches
    params
      arrives = {{ params.arrives }}
      departs = {{ params.departs }}
      // undefined would fail the step.
      power = {{ params.power ?? null }}

DataStep(result)
  resolver
    // MySQL's boolean is 0 or 1.
    pitches = {{ state.free.rows.map((pitch) => ({ ...pitch, power: pitch.power === 1 })) }}
```

A step gives a `query`, or `sql` of its own. Prefer a `Query`: MySQL checks those when the script starts, and a misspelt column stops it there. The `sql` of a step is checked when it first runs. Longer SQL goes in a file: `sql = %file("sql/free-pitches.sql")%`.

## Values

- **SQL is never an expression.** Its values are parameters, written `:name`, never `?`, and without quotes around them: in `'%:text%'` it is plain text.
- **`params` gives exactly the names that the SQL uses.** One too few, one too many or an `undefined` fails the step when it runs. `validate` doesn't compare them.
- **A list is sent as JSON, so `id IN (:ids)` finds nothing,** and nothing fails. Make rows of it, which also inserts several at once:

```tess
// JSON_TABLE makes rows of the list.
Query(cancel-bookings)
  sql = "DELETE FROM bookings WHERE checked_in IS NULL AND id IN (SELECT wanted.id FROM JSON_TABLE(:ids, '$[*]' COLUMNS (id bigint PATH '$')) AS wanted)"
```

- **A date-time that ends in `Z` can't be stored,** in a `datetime` or in a `timestamp`. Send `{{ params.at.replace("Z", "+00:00") }}`: MySQL converts any offset to UTC. Without an offset it counts as UTC. `NOW()` and `CURDATE()` are in UTC here, whatever the server's time zone.
- `LIMIT :n` can be a parameter too. An object goes into a `json` column as it is.
- **`||` is "or", not a concatenation:** `LIKE '%' || :text || '%'` matches every row. Write `LIKE CONCAT('%', :text, '%')`. With the usual collations, `=`, `LIKE` and a unique index ignore case and accents: `COLLATE utf8mb4_bin` compares exactly. Texts from `JSON_TABLE` have the server's default collation, as its tables do unless made otherwise; to compare one with a column of another collation, such as `utf8mb4_general_ci`, name the column's: `wanted.email COLLATE utf8mb4_general_ci`.

## What a step stores

`rows`, the first of them as `row`, `rowCount` and `insertId`.

- **Finding nothing is no failure:** `row` is `null`, so check it before you read from it.
- **There is no `RETURNING`.** A change has no rows, and `row` is `null` also when it changed some. After an `INSERT`, `insertId` is the new row's `AUTO_INCREMENT` id, the first one if it inserted several.
- **`rowCount` of an `UPDATE` counts the rows that matched,** also those that had the value already. So put the old state in the `WHERE`, as in `AND checked_in IS NULL`, to know that this step changed it.
- A `tinyint(1)` is `0` or `1`, so a `boolean` in a `Result` refuses it: compare with `=== 1`. `true` and `false` can be sent.
- `decimal` and `bigint`, which `COUNT(*)` and `SUM` give, are numbers. One that JavaScript can't hold exactly fails the step: `CAST(id AS CHAR)` gives its digits.
- A `date` is text such as `2027-07-10`, a `timestamp` such as `2027-07-10T09:30:00Z`, and a `datetime` the same without the `Z`, which a schema's `date-time` refuses. `json` is the data that it holds, and bytes are Base64.
- More than 1000 rows fail the step, rather than be cut off: use `LIMIT`, or raise `maxRows`. So do two columns of one name, as `SELECT *` with a `JOIN` often gives.

## Insert or update

```tess
// The second statement gives the id, also of a guest who was there.
Query(save-guest)
  sql = "INSERT INTO guests (email, name) VALUES (:email, :name) ON DUPLICATE KEY UPDATE name = :name; SELECT id FROM guests WHERE email = :email"
```

- The step stores what the last statement gives: here `row.id`, and no `insertId`. Alone, the `INSERT` has a `rowCount` of `1` for a new row, `2` for one that it changed, and `1` for one that had these values already, so it doesn't tell whether the row is new.
- `INSERT IGNORE` gives `rowCount` `0` for a row that is there. It also passes over a missing foreign key and cuts off a text that is too long, without failing, so use it only where a duplicate is all that can go wrong.

## Changes that belong together

**Each step is a transaction of its own.** When a later step fails, what an earlier one changed stays. So put changes that belong together in one `sql`, with a `;` between the statements: they all happen or none does.

**A statement that changes no row doesn't stop the next one,** and a step that looks before another one writes lets two calls at once book the same pitch. MySQL has no change within a `WITH` either. Lock the row first, and let the last statement look and write. When it inserts nothing, `rowCount` is `0`, which is no failure: check it in a `HaltStep`.

```tess
// The first statement locks the pitch, so that bookings of it wait for each other.
Query(book-pitch)
  sql = "SELECT id FROM pitches WHERE id = :pitch FOR UPDATE; INSERT INTO bookings (pitch_id, guest_id, arrives, departs) SELECT id, :guest, :arrives, :departs FROM pitches WHERE id = :pitch AND NOT EXISTS (SELECT 1 FROM bookings WHERE pitch_id = :pitch AND arrives < :departs AND departs > :arrives)"
```

## What fails the step

A constraint that refuses a change, a value that doesn't fit its column, a timeout and a database that doesn't answer fail the step, and the workflow with it. Nothing can catch that, so where you expect a clash, let the SQL answer instead, as above.

**Changes at once may also deadlock, even of different rows,** as bookings of different pitches do here. MySQL then undoes one of them, which fails with `MYSQL_CONFLICT`. Nothing is retried unless the connector's `Config` says so, so give it `retryCount = 3` and a `retryDelay`. That is safe for changes too, since it repeats only what changed nothing.

## The connection

- Take the password from `%secret(MYSQL_PASSWORD)%` in the root block's `Config`. A whole address, `connectionString = {{ config.database_url }}`, stands in place of `host`, `port`, `database`, `user` and `password`. It takes nothing after a `?`.
- **Set `ssl = "require"`, also for a local server,** or `ssl = "verify"` to check the certificate too. Without it, MySQL 8 takes the password only of a user who signed in over TLS since the server started, so a script that works may fail after a restart, with `MYSQL_CONNECTION`. It is for MySQL 8, not MariaDB.
- **With `Queries`, nothing starts without the database,** which checks them then. `verify = false` leaves that to their first run.
- The connector runs only `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH`, `VALUES` and `TABLE`: no `CALL`, `SET` or `START TRANSACTION`. `validate` accepts the others, and the start refuses them. Leave tables to the project's own migrations, and say which ones the script expects.

## Test it

```tess
Call(booking)
  times = 1
  // The query and its params, as the step writes them.
  request
    query = @book-pitch
    params
      pitch = 3
      guest = 7
      arrives = "2027-07-10"
      departs = "2027-07-12"
  // An INSERT has no rows.
  response
    rows = []
    rowCount = 1
    row = null
    insertId = 31
```

**A mock runs no SQL.** A misspelt column, a name in `params` that the SQL doesn't use, a list in `IN` and a `true` where MySQL gives `1` all pass. So give the `request` with all its `params`, and write the `response` with the types above. Tell the user that the SQL itself is untested, and if a database is at hand, run the script against it: the start alone checks each `Query`. A constraint that refuses is an `error` with the `code` `MYSQL_CONSTRAINT`, and a database that can't be reached one with `MYSQL_CONNECTION`.
