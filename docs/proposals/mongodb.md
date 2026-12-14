# Proposal: the MongoDB connector

Status: draft, 2026-11-23. Implemented, and unit tested without a database: around a stand-in for the driver's client, and with the real driver against a stand-in for MongoDB's server that speaks its wire protocol. By hand, it first ran against MongoDB 8.0 on 2026-12-15; `npm run test:systems mongodb` tests it against MongoDB end to end (NFR-024). The specification's requirements wait for the proposal to be accepted (section 13).

This proposal adds `@tessere/connector-mongodb`, which provides `MongodbConnector`: a connector that reads and writes the documents of a MongoDB database. It follows the principles of [the Postgres connector](postgres.md), and reuses what that proposal adds to the platform, declared requests and references into a connector, without changing either. Where the SQL connectors fix the text of a statement in the script, this one fixes the documents of an operation: its filter, its update or its pipeline. The design of those documents, and of where a value a run gives may go in them, is most of what is new here.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 13 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Reading and writing documents](#2-reading-and-writing-documents)
3. [Operations](#3-operations)
4. [Parameters](#4-parameters)
5. [Why data can't change an operation](#5-why-data-cant-change-an-operation)
6. [What a step gets](#6-what-a-step-gets)
7. [Checked when the service starts](#7-checked-when-the-service-starts)
8. [The connector](#8-the-connector)
9. [Failures](#9-failures)
10. [Changes to existing packages](#10-changes-to-existing-packages)
11. [Alternatives considered](#11-alternatives-considered)
12. [Open questions](#12-open-questions)
13. [Accepting the proposal](#13-accepting-the-proposal)

## 1. Summary

- **`MongodbConnector`**, with `Query` blocks, for MongoDB 4.4 or later, the versions its driver supports, through MongoDB's own driver for Node.js, [`mongodb`](https://www.mongodb.com/docs/drivers/node/current/): Apache-2.0, written in JavaScript, with no native code. Its example runs MongoDB 8.0.
- **Operations written in the script**: a `Query`, or a step's `options`, names a collection, an operation, such as `find` or `updateOne`, and its documents, which are literals or files of the project, never expressions. `tessere validate` checks them against the connector's request, as it checks a step's SQL.
- **Parameters**: a value a run gives is written as the whole string `":name"` where the value goes, and given in `params`, as for the SQL connectors.
- **No operator injection**: the connector reads each document as MongoDB does, and sends each parameter so that MongoDB can only read it as a value. A value that holds an operator, such as `{ "$ne": null }`, is refused; in an aggregation expression, where `"$total"` would be a field, a parameter is sent inside `$literal`; and a parameter can't stand where MongoDB reads names or conditions, such as a whole filter.
- **Types JSON lacks** are named in the document, as `{ "$oid" = ":id" }`, MongoDB's own Extended JSON, never chosen by the value.
- **The same care for values out**: numbers never rounded, an ObjectId as its digits, a date as ISO 8601 in UTC, at most `maxDocuments` documents, and no data in errors or events.
- **What MongoDB needs besides**: collections that are checked to exist, since MongoDB makes a collection on the first insert into it, misspelt or not; and an honest account of what is atomic, since each operation is one command, not a transaction.

## 2. Reading and writing documents

```hcl
MongodbConnector(shop) {
  Config {
    uri = {{ config.mongodb.uri }}
    database = "shop"
  }

  Queries [
    Query(order-by-id) {
      collection = "orders"
      operation = "find"
      filter = { _id = { "$oid" = ":id" } }
      projection = {
        status = 1
        total = 1
      }
    }

    Query(cancel-order) {
      collection = "orders"
      operation = "updateOne"
      filter = {
        _id = { "$oid" = ":id" }
        status = "open"
      }
      update = { "$set" = { status = "cancelled" } }
    }

    Query(monthly-sales) {
      collection = "orders"
      operation = "aggregate"
      pipeline = %json("queries/monthly-sales.json")%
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

A document is written as an object of the script, whose keys may be quoted, as `"$set"` (DSL-036), or read from a file of the project with `%json(...)%`, which suits a long pipeline. A step stores `{ documents, document, count, insertedIds, insertedId }` (section 6): the order is `state.order.document`, or `null`. A step may also give an operation of its own, with `collection`, `operation` and its documents in `options` instead of `query`. [examples/hello-mongodb](../../examples/hello-mongodb/index.tess) is the shop of `hello-postgres` in MongoDB, with a Compose file that starts MongoDB with its collections, a user with only the privileges the service needs, and documents to read. MongoDB has no foreign keys, so its workflow that adds an order looks the customer up first.

## 3. Operations

| Operation                               | Needs                                   | Takes besides                                   | The step gets                                                    |
| --------------------------------------- | --------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------- |
| `find`                                  |                                         | `filter`, `projection`, `sort`, `skip`, `limit` | The documents found                                              |
| `count`                                 |                                         | `filter`                                        | How many documents match, as `count`                             |
| `aggregate`                             | `pipeline`                              |                                                 | The documents the pipeline gives                                 |
| `insertOne`, `insertMany`               | `document`, `documents`                 |                                                 | The `_id` of each document inserted                              |
| `updateOne`, `updateMany`               | `filter`, `update`                      | `upsert`                                        | The documents matched, and the `_id` of one inserted by `upsert` |
| `replaceOne`                            | `filter`, `replacement`                 | `upsert`                                        | The same                                                         |
| `deleteOne`, `deleteMany`               | `filter`                                |                                                 | The documents deleted                                            |
| `findOneAndUpdate`, `findOneAndReplace` | `filter`, and `update` or `replacement` | `projection`, `sort`, `upsert`                  | The document after the change, or `null`                         |
| `findOneAndDelete`                      | `filter`                                | `projection`, `sort`                            | The document deleted, or `null`                                  |

- **One flat list.** The profile of manifests has no `oneOf` (CORE-029), so the request declares every document of every operation, as the filesystem connector's does, and the connector checks which go with which: when a query is built, so that the error names it, and for a step's own operation the first time it runs.
- **A write needs a filter.** `updateMany`, `deleteMany` and the others refuse to run without one; `filter = {}` matches every document, written on purpose.
- **An update** is a document of update operators, such as `{ "$set" = { ... } }`, or a pipeline, a list of stages; a key that isn't an operator is refused, since `replaceOne` replaces a document. A replacement may hold no operator.
- **What is left out**: `distinct`, `bulkWrite` and the estimated count, which `aggregate` and several steps cover; and aggregations of a database rather than a collection (section 12).

## 4. Parameters

- **Written as a whole string**, `":name"`: a colon, then a letter or `_`, then letters, digits and `_`. Any other string is itself, so `"a :b"` and `"::b"` are text. A parameter is a whole value, never part of a string: a workflow that needs `"order-" + id` gives it as a value. To match the text `":id"` itself, give it as the value of a parameter.
- **`params` gives exactly the names** the documents use, as for the SQL connectors: a missing name, or one the documents don't use, fails the step with `MONGODB_INVALID_REQUEST`. A name used twice is one parameter. `null` is a value, MongoDB's `null`; `undefined` fails the step, so an optional parameter is written `{{ params.status ?? null }}`.
- **Values are JSON data**: a string, a number, a boolean, `null`, a list or an object. Anything else, such as a JavaScript `Date`, fails with `MONGODB_INVALID_VALUE`. A value is copied before it is sent, so that what the driver adds to it, such as an inserted document's `_id`, doesn't change the workflow's state.
- **Types JSON lacks** are named in the document, by MongoDB's Extended JSON, as an object of one key around the parameter or a literal:

  | Written                           | Takes                                                                                                        | Sent as                  |
  | --------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------ |
  | `{ "$oid" = ":id" }`              | 24 hexadecimal digits                                                                                        | ObjectId                 |
  | `{ "$date" = ":at" }`             | ISO 8601 with its offset, as `2026-11-23T10:00:00Z`; a day, `2026-11-23`, in UTC; or milliseconds since 1970 | date                     |
  | `{ "$numberLong" = ":n" }`        | A whole number, or its digits as text                                                                        | 64-bit integer           |
  | `{ "$numberDecimal" = ":total" }` | A number, or its digits as text, of at most 34 digits                                                        | decimal                  |
  | `{ "$uuid" = ":key" }`            | A UUID's text                                                                                                | UUID (binary, subtype 4) |

  A time without an offset is refused, since it would be read in the host's time zone. A literal, such as `{ "$oid" = "6b02bd200000000000000001" }`, is converted when the query is built. A number that is a whole number within 32 bits is sent as MongoDB's 32-bit integer, and any other as a double, as the driver does; MongoDB compares numbers of every type with each other.

## 5. Why data can't change an operation

In SQL, injection is a value that becomes part of a statement's text. MongoDB has no text: an operation is documents, and MongoDB decides what a value means by where it is and what it holds. A key of a filter is a field, and an object whose keys start with `$` is an operator, so a filter `{ email: <value> }` whose value is `{ "$ne": null }` matches every document. In an aggregation expression, a string that starts with `$` is a field, so `{ $eq: ["$status", <value>] }` whose value is `"$status"` is always true. And `$where` runs JavaScript on the server. The connector makes these impossible rather than discouraged:

- **The documents are fixed when the script is written.** The request declares every document without `x-tessere.expression`, so `tessere validate` refuses `filter = {{ ... }}`, and an expression anywhere inside one, with `DSL_NOT_ALLOWED`, as it refuses SQL that is an expression (section 4 of [the Postgres proposal](postgres.md#4-why-sql-injection-cant-happen)). Only `params` is evaluated when a step runs.
- **A value can't hold an operator.** A value of `params` whose object has a key that starts with `$`, at any depth, is refused with `MONGODB_INVALID_VALUE`, wherever it is to go. So a value is never an operator, nor a type it chose itself, such as `{ "$oid": ... }`.
- **The connector reads each document as MongoDB does**, once, and sends each parameter by where it is:

  | Where the parameter is                                                                                                       | How its value is sent                                                     |
  | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
  | The value of a field of a filter, or of a query operator such as `$gt`, `$in` or `$regex`                                    | As it is: MongoDB reads it as a value                                     |
  | An aggregation expression: in `$expr`, in a projection, and in the stages of a pipeline but those below                      | Inside `$literal`, so that `"$status"` is text and `{ ... }` a document   |
  | What `$literal` holds                                                                                                        | As it is                                                                  |
  | A value an update operator sets, as in `$set`, `$inc` or `$push`                                                             | As it is                                                                  |
  | A value of `$pull`                                                                                                           | As it is, but not a document, whose keys `$pull` would read as conditions |
  | A find's `skip` and `limit`, and the stages `$limit` and `$skip`                                                             | A whole number, 0 or more                                                 |
  | A document to insert or replace, a value in one, or a list of them to insert                                                 | As it is                                                                  |
  | `$match`, `$geoNear`'s `query`, `$graphLookup`'s `restrictSearchWithMatch`, `$vectorSearch`'s `filter`                       | As in a filter                                                            |
  | `$geoNear`'s `near` and distances; `$vectorSearch`'s `queryVector`, `limit` and `numCandidates`; `$search` and `$searchMeta` | As it is                                                                  |

- **A parameter can't stand where MongoDB reads names or conditions**: a whole filter, or one of `$and`, `$or`, `$nor` or `$elemMatch`; a whole update, or what an update operator holds; a pipeline or a stage; a sort; the new name of `$rename`; and the names of `$lookup`, `$unwind`, `$count` and the like. Each would let data choose a field, a collection or a condition. Such a query fails to build, naming the place, as `sort.total`, and a step's own operation fails with `MONGODB_INVALID_QUERY`, before anything is sent. Names come from the script, as tables and columns do from SQL.
- **What the connector doesn't send**: `$where`, `$function` and `$accumulator`, which run JavaScript on the server, and which MongoDB 8.0 deprecates; and in `aggregate`, `$out` and `$merge`, which write to a collection, so that `aggregate` only reads, `readOnly` holds without a list of stages, and `maxDocuments` bounds what a pipeline does.
- **Fails closed.** Where a stage takes a value that MongoDB doesn't read as an expression, and that the table doesn't name, such as `$bucket`'s `boundaries`, the connector sends a parameter inside `$literal`, which MongoDB refuses there. The step fails; it never sends a value MongoDB could read as more than a value. The connector takes such a stage's parameters once it knows the stage (section 12).

What the guarantee doesn't cover is what the script's author writes. Script authors are trusted (NFR-003): an `updateMany` with `filter = {}` changes every document, and a `$regex` whose pattern is a parameter matches what a caller asks, as slowly as the pattern makes it, until `timeout`. What a service can do to the database is decided by its user's roles; the documentation recommends a user that may do only what the service needs, and `readOnly` for a connector that only reads.

## 6. What a step gets

| Field         | What it is                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| `documents`   | The documents found, in order: for `find`, `aggregate` and the `findOneAnd` operations; otherwise `[]`       |
| `document`    | The first of them, or `null`                                                                                 |
| `count`       | The documents found or counted; or for a write, those it inserted, matched, inserted by `upsert`, or deleted |
| `insertedIds` | The `_id` of each document inserted, by `insertOne`, `insertMany` or `upsert`, in order                      |
| `insertedId`  | The first of them, or `null`                                                                                 |

Every operation gives the same shape, so that a `Result` can be checked against it. A lookup that finds nothing is an answer: `document = null`, as `row = null` is for SQL. An update counts the documents it matched, whether or not they changed, as MySQL counts the rows it matched, so `count = 0` says the filter matched nothing, such as an order that wasn't open.

Each value is given as JSON data:

| BSON type                                                  | Value                                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Double, 32-bit integer                                     | A number; a double that is `NaN` or infinite fails with `MONGODB_UNSAFE_NUMBER`      |
| 64-bit integer, decimal                                    | A number, when it is exact; otherwise the step fails with `MONGODB_UNSAFE_NUMBER`    |
| String, boolean, null                                      | As it is                                                                             |
| ObjectId                                                   | Its 24 hexadecimal digits, `"6b02bd200000000000000001"`                              |
| Date                                                       | ISO 8601 in UTC, `"2026-11-23T10:00:00.123Z"`                                        |
| UUID (binary, subtype 4)                                   | Its text, `"0f8fad5b-d9cb-469f-a165-70867728950e"`                                   |
| Other binary                                               | Its bytes in Base64                                                                  |
| Array, document                                            | A list, an object, each value given as here                                          |
| Anything else, such as a timestamp or a regular expression | As MongoDB's relaxed Extended JSON writes it, `{ "$timestamp": { "t": 1, "i": 1 } }` |

- **Numbers are never rounded.** The driver reads every 64-bit integer as a `bigint`, and the connector gives it as a number only within 2^53; a decimal only when its digits are those of a JavaScript number. Otherwise the step fails, naming the field, as `items.0.price`; the query converts it to text, with `$toString` in a projection.
- **Dates are instants.** A BSON date is milliseconds since 1970 in UTC, so it is given in UTC, and no host's time zone can shift it.
- **At most `maxDocuments` documents**, 1000 by default. A `find` asks MongoDB for one more than that, or fewer if its own `limit` is less; a pipeline gets a `$limit` stage at its end that keeps one more. A result with more fails with `MONGODB_TOO_MANY_DOCUMENTS`, without the rest being read. `limit = 0` is MongoDB's "no limit", and `maxDocuments` still holds.

## 7. Checked when the service starts

MongoDB checks a query only when it runs it, and there is no `PREPARE` to ask it sooner. What a service most often gets wrong without knowing is a collection: a `find` on `ordrs` finds nothing, and an insert into it makes a new collection.

- **When the service starts**, with `verify`, as by default, the connector asks MongoDB for the collections of its queries, once, and a query whose collection doesn't exist stops the service from starting, naming the query; so does a database that can't be reached. It asks with `authorizedCollections`, so the user needs no right to list the database's collections, only rights on its own.
- **A step's own operation** has its collection checked the first time it runs, and fails with `MONGODB_INVALID_QUERY` if it doesn't exist, before anything is sent. A collection found is not checked again.
- **What the connector checks itself**, when a query is built: that the operation takes the documents it is given, that each is of the form MongoDB takes, and every rule of section 5. Unknown operators, misspelt stages and the types of fields are MongoDB's to check, when the operation runs: its error is `MONGODB_INVALID_QUERY`, with its message.
- **Without `verify`**, `verify = false`, no collection is checked: the service starts while the database can't be reached, and an insert into a collection that doesn't exist makes it.

## 8. The connector

| Setting           | Default   | Meaning                                                                                                                            |
| ----------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `uri`             |           | Required. Where the deployment is, `mongodb://host:27017` or `mongodb+srv://cluster.example.com`, with MongoDB's options after `?` |
| `database`        |           | Required. The database the connector works in                                                                                      |
| `user`            |           | The user it signs in as, when the uri doesn't say                                                                                  |
| `password`        |           | Its password                                                                                                                       |
| `tlsCa`           |           | The certificate of the authority to trust, in PEM, such as `%file("ca.pem")%`; it turns TLS on                                     |
| `readOnly`        | `false`   | Whether the connector refuses every write                                                                                          |
| `poolSize`        | `10`      | How many connections it keeps at most                                                                                              |
| `timeout`         | `30000`   | Milliseconds an attempt of an operation may take before it fails                                                                   |
| `maxDocuments`    | `1000`    | Documents a step may get                                                                                                           |
| `retryCount`      | `0`       | How many times an operation that failed in a way that is safe to repeat is tried again                                             |
| `retryDelay`      | `0`       | Milliseconds to wait before each retry                                                                                             |
| `verify`          | `true`    | Whether the collections of the queries are checked when the service starts, and a step's own when it first runs                    |
| `applicationName` | `tessere` | The name the connections give, as their `appName`, which MongoDB's logs and `$currentOp` show                                      |

- **The uri.** MongoDB names a deployment by a uri, with its replica set, SRV records and options, such as `replicaSet`, `tls`, `authSource` or `readPreference`, which the driver takes as MongoDB documents them. So the uri may hold options, unlike the MySQL connector's, except those the connector's own settings say: `appName`, `maxPoolSize`, `serverSelectionTimeoutMS`, `connectTimeoutMS` and `waitQueueTimeoutMS`, and `tlsCAFile` beside `tlsCa`, each of which stops the service from starting, naming the setting to use. A uri may hold the user and password, and then it is a secret as a whole; `user` and `password` beside such a uri are an error. Errors never name the uri.
- **Each operation is one command.** MongoDB changes one document all at once or not at all, so `insertOne`, `updateOne`, `replaceOne`, `deleteOne` and the `findOneAnd` operations either happen or don't. An operation on several documents is not a transaction: an `insertMany` or `updateMany` that fails part way has made some of its changes, and the step fails; for `insertMany`, which inserts in order and stops at the first failure, the error says how many were inserted. Most failures happen before anything is sent: a request, a value or a collection the connector refuses, and a write on a `readOnly` connector. A write that succeeded but whose result can't be given, such as a `findOneAndUpdate` whose document holds a 64-bit integer beyond 2^53, fails the step, and its error says MongoDB made the change all the same. Transactions are an open question (section 12).
- **`readOnly`** refuses every operation but `find`, `count` and `aggregate`, before anything is sent, with `MONGODB_READ_ONLY`, and a `readOnly` connector with a query that writes doesn't start. MongoDB has no setting of a session that refuses writes, as Postgres and MySQL have; a user with only the role `read` is the database's own guard, and the documentation recommends one.
- **The timeout** (CONN-002) bounds each attempt: finding a server, which the driver's `serverSelectionTimeoutMS` bounds too, connecting, waiting for a connection of the pool, and running the operation, which MongoDB itself stops at `maxTimeMS`, set to `timeout`. A read is stopped through the driver's abort signal. The driver can't stop a write, so the attempt ends when its time is up, and its error says whether MongoDB made the change is not known; MongoDB stops the write at `maxTimeMS`. The driver waits for a server for as long as the attempt may take, so an attempt against a deployment it can't reach runs out of time first: when the driver knew no server from the attempt's start to its end, nothing can have been sent, and the attempt fails with `MONGODB_CONNECTION`, which is safe to repeat.
- **Retries** are off by default (CONN-003). With `retryCount`, an operation is tried again only when it can't have changed anything: when no server could be reached, so nothing was sent; when a server that isn't the primary refused it (`10107`, `13435`, `13436`), which it does before writing; and, for a read, when the connection failed, or the server was shutting down, stepping down or unreachable, as the driver's own retries consider. An operation that timed out is not tried again, unless no server was known all the while. The driver's own retryable reads and writes stay as the uri says, on by default: the driver tries a read, or a write of one document, once more after a failover, and MongoDB makes sure a retried write is made once, so CONN-003's rule for operations that aren't idempotent holds.
- **Closing** (CONN-005): `close()` ends the client and its connections. A connection that fails while it is idle is the driver's to replace, and doesn't end the process: the client listens for its own errors.
- **Events**, none of which holds a value of a parameter or a document:

| Event             | Level | When                                                | Data                                                                                      |
| ----------------- | ----- | --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `queries.checked` | debug | The collections of the queries were found           | `count`, `duration`                                                                       |
| `call.completed`  | debug | An operation completed                              | `query`, the query's id, if it is one; `collection`, `operation`, `count`, `duration`     |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat | `query`, `collection`, `operation`, `attempt`, `serverCode`, `codeName`, `error`          |
| `call.failed`     | warn  | An operation failed                                 | `query`, `collection`, `operation`, `code`, `serverCode`, `codeName`, `error`, `duration` |

The collection and the operation are part of the script, not data, so every event names them. MongoDB's number for an error is `serverCode`, such as `11000`, and its name `codeName`, such as `DuplicateKey`; `code` is the connector's, as for the other connectors.

## 9. Failures

| Code                         | When                                                                                                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MONGODB_INVALID_REQUEST`    | `params` misses a name the documents use, gives one they don't, gives `undefined`, or isn't an object; or the request gives a query and an operation, neither, or a query of another connector      |
| `MONGODB_INVALID_QUERY`      | A step's own operation breaks a rule of sections 3 or 5, its collection doesn't exist, or MongoDB refuses the query, as for an unknown operator (`2`, `9`, `40`, `52`, `168`, `40324` and the like) |
| `MONGODB_INVALID_VALUE`      | A value isn't JSON data, holds a key that starts with `$`, isn't of the type its document names, or MongoDB can't convert it (`14`, `241`)                                                          |
| `MONGODB_CONSTRAINT`         | A unique index (`11000`) or the collection's validation (`121`) refused a document                                                                                                                  |
| `MONGODB_READ_ONLY`          | A write on a `readOnly` connector                                                                                                                                                                   |
| `MONGODB_PERMISSION`         | The user may not do it (`13`)                                                                                                                                                                       |
| `MONGODB_CONNECTION`         | No server could be reached, the credentials were refused (`18`), or the connection was lost                                                                                                         |
| `MONGODB_TIMEOUT`            | The attempt took longer than `timeout`, or MongoDB stopped it at `maxTimeMS` (`50`)                                                                                                                 |
| `MONGODB_TOO_MANY_DOCUMENTS` | A `find` or a pipeline found more than `maxDocuments`                                                                                                                                               |
| `MONGODB_UNSAFE_NUMBER`      | A 64-bit integer, a decimal or a date can't be given exactly                                                                                                                                        |
| `MONGODB_ERROR`              | Anything else, with MongoDB's `serverCode` and `codeName`                                                                                                                                           |

The error gives MongoDB's `serverCode` and `codeName`, and for a unique index, its name and the names of its fields. **No data in errors**: MongoDB quotes values in its messages, as in `E11000 duplicate key error collection: shop.customers index: customers_email dup key: { email: "ann@example.com" }`, and a message about a value it can't convert quotes the value, as a refused command quotes the command. So:

- a duplicate key is said in the connector's own words, `a document with the same email exists, which the unique index 'customers_email' refuses`, from the index's fields, never their values;
- a document that fails the collection's validation is said as `a document doesn't match the collection's validation rules`, without MongoDB's details, which hold the document's values;
- in any other message, every document, `{…}`, and every quoted text, `'…'` or `"…"`, is left out, except the quoted name of an operator, such as `'$foo'`, which comes from the script.

**Answers, not failures**, since a workflow can't catch a step that fails yet ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)): a lookup gives `document = null`; an update of an order that isn't open gives `count = 0`; and an insert that may clash with a document that exists is better written as an `updateOne` with `upsert` and `$setOnInsert`, whose `insertedId` is `null` when it inserted nothing.

## 10. Changes to existing packages

| Package                      | Change                                                                                             | Files                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `@tessere/connector-mongodb` | Implemented, in place of its scaffold                                                              | `packages/components/connector-mongodb`                                                              |
| `@tessere/tessere`           | The Standard Distribution includes it                                                              | `services.yaml`, `package.json`, `tsconfig.json`                                                     |
| Examples                     | `hello-mongodb`, with its Compose file; the extended example keeps each order's history in MongoDB | `examples/hello-mongodb`, `examples/extended`                                                        |
| Documentation                | The Reference, the User Guide, the Internals and the logger SPEC's events                          | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md` |

Nothing changes in the platform. The declared request of [the Postgres proposal](postgres.md#9-declared-requests) holds the documents as literals, and checks them as `tessere validate` checks any value, and a `Query` is of the kind `query`, so that `query = @order-by-id` is found among the step's own connector's queries. The scaffold's manifest gave the connector `@Logger`; it takes its emitter, `$events`, as the other connectors do.

## 11. Alternatives considered

- **Expressions inside documents**, as in `filter = { email = {{ params.email }} }`. The shortest to write, but the permission of an expression holds for every value nested in it (DSL-092), so `filter = {{ ... }}` couldn't be refused, and the connector would get the filter whole, unable to tell a value a run gave from one the script wrote, and so unable to send it as a value. It is how NoSQL injection is usually written.
- **Queries as text**, in the syntax of MongoDB's shell, with `:name` as in SQL. One more language for the connector to parse, and for `tessere validate` to leave unchecked; documents of the script are values the DSL already reads and checks, and `%json(...)%` holds a long one.
- **MongoDB's own variables**, `let` with `$$name`, which send values apart in the command, as a parameter of SQL is. Only an aggregation expression reads them, so every filter would be an `$expr`, which uses fewer indexes and compares otherwise: `{ $expr: { $eq: ["$tags", "$$tag"] } }` doesn't match an element of a list, as `{ tags: tag }` does.
- **`$eq` around every value**, as Mongoose's `sanitizeFilter` does. It covers filters, but not an aggregation expression, where a value of `"$status"` is still a field, nor an update. Refusing keys that start with `$` covers every place, and `$literal` covers expressions.
- **A placeholder as an object**, `{ "$param" = "id" }`. No string could be mistaken for one, but every value would take three times the space; `":id"` reads as the SQL connectors' parameters, and a text that is exactly a colon and a name is rare enough to give as a value.
- **Connection settings in parts**, `host`, `port` and the like, as the SQL connectors have. A MongoDB deployment is a replica set or a cluster behind SRV records, which only a uri names, with options MongoDB documents for every driver.
- **Refusing the uri's options**, as the MySQL connector refuses a connection string's. The MySQL driver's options include running several statements at once; MongoDB's are those of the deployment, such as its replica set and TLS, which a service must be able to give. Those the connector sets itself are refused, so that each setting is said once.
- **A transaction around every operation.** It would give the SQL connectors' guarantee that a step that fails has changed nothing, but MongoDB has transactions only on a replica set or a sharded cluster, not on a server of its own, which is what most development uses. Left open.
- **`$out` and `$merge` in `aggregate`.** A pipeline that writes would be a write that `readOnly` must know of, that `maxDocuments` doesn't bound, and that replaces a whole collection with `$out`. Writes have their own operations.
- **`findOne`.** A `find` gives `document`, the first, and `limit = 1` asks for one.
- **An ODM, such as Mongoose.** Its models would describe the documents in code; a workflow describes them in its `Params` and `Result`, which are checked.

## 12. Open questions

- **Transactions.** On a replica set, an option could run each write, and several operations of one step, in a transaction committed once their results are read, as the SQL connectors do, so that a step that fails has changed nothing.
- **Stages the connector doesn't know yet.** A stage whose argument holds values that MongoDB doesn't read as expressions, such as `$bucket`'s `boundaries`, `$densify`'s `range` or a stage of Atlas other than `$search`, `$searchMeta` and `$vectorSearch`, takes no parameter yet: the connector sends one inside `$literal`, which MongoDB refuses (section 5). Each could be added to the connector's table of stages.
- **End-to-end tests against MongoDB itself.** The unit tests need no database: they stand in for the driver, and for MongoDB's server. What only MongoDB can show, such as how it evaluates a filter, belongs in end-to-end tests. Answered: `npm run test:systems mongodb` runs them, with scripts of their own (NFR-018, NFR-024).
- **The MongoDB listener.** `@tessere/listener-mongodb`, a scaffold, is meant to start workflows on a collection's changes, through change streams, which need a replica set. It could take its client from a `MongodbConnector`.
- **Aggregations of a database**, such as `$documents` or `$currentOp`, which need no collection.
- **Options of an operation**: `collation`, `hint`, a read preference or a write concern of its own, and `arrayFilters` for an update.
- **Large results.** A step gets at most `maxDocuments` documents. Reading a result in pages across steps, as with a range of `_id`, works today; handing on a cursor would let a workflow handle more.
- The open questions of [the Postgres proposal](postgres.md#15-open-questions) that apply to every database connector: queries as tools for agents, the parameters of a query declared, checking a step's own operation when the service starts, declared responses, and health (CONN-006).

## 13. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `CMG-`, is added to the [connector-mongodb SPEC](../../packages/components/connector-mongodb/SPEC.md), as `CPG-` is for Postgres. It covers the connector's settings and its uri; queries, their operations and their documents; parameters, their types, and the rules of section 5 by which a value is sent; the checks of collections; the response and its values; `maxDocuments`; what is atomic; the timeout, retries and closing; the failures, their codes and what their messages leave out; and the events.
- CONN-007 names `MongodbConnector` among the Standard Distribution's connectors.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the connector's.
- Appendix C notes that a document of an operation is fixed when a script is written, and that a value can't hold an operator, nor be read in an expression as more than a value.
- The open questions of section 12 become open questions of the specification.
