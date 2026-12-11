# @tessere/connector-mongodb

MongoDB connector component for Tessere: reads and writes the documents of a MongoDB database, with the documents of each operation fixed in the script and the values a run gives sent so that MongoDB can only read them as values.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/mongodb.md), which builds on [the Postgres connector's](../../../docs/proposals/postgres.md). It works with MongoDB 4.4 or later, the versions its driver supports.

## Usage

Declare a `MongodbConnector` once, directly in `Service`, with where the deployment is and the operations the service runs:

```text
Config
  mongodb
    uri = %secret(MONGODB_URI)%

MongodbConnector(shop)
  Config
    uri = {{ config.mongodb.uri }}
    database = "shop"

  Queries
    Query(order-by-id)
      collection = "orders"
      operation = "find"
      filter
        _id
          "$oid" = ":id"
```

A `ConnectorStep`'s `options` name one of the connector's queries, or give an operation of the step's own, with `collection`, `operation` and its documents, and give the values of the parameters by name:

```text
ConnectorStep(order)
  connector = @shop
  options
    query = @order-by-id
    params
      id = {{ params.id }}
```

The step stores `documents`, the documents found; `document`, the first or `null`; `count`, the documents found, counted, inserted, matched or deleted; and `insertedIds` and `insertedId`, the `_id` of each document inserted. [examples/hello-mongodb](../../../examples/hello-mongodb/index.tess) is a small service to try, with a Compose file that starts its database.

## Operations and parameters

- **Operations**: `find`, `count`, `aggregate`, `insertOne`, `insertMany`, `updateOne`, `updateMany`, `replaceOne`, `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndReplace` and `findOneAndDelete`, each with the documents it takes: `filter`, `projection`, `sort`, `skip`, `limit`, `pipeline`, `document`, `documents`, `update`, `replacement` and `upsert`. A write needs a `filter`; an empty one, its name with nothing below it, matches every document.
- **A document** is an object of the script, with quoted keys for operators, as `"$set"` with `status = "paid"` below it, or a file of the project, as `%json("queries/sales.json")%`. It is never an expression.
- **A parameter** is a whole string, `":name"`, where its value goes, and `params` gives the value under that name. `params` must give exactly the names the documents use; `null` is MongoDB's `null`, and `undefined` is refused, so write an optional value as `{{ params.status ?? null }}`.
- **Types JSON lacks** are named around a parameter, or a literal, in MongoDB's Extended JSON, as an object whose one key names the type, such as `_id` with `"$oid" = ":id"` below it: `"$oid"` for an ObjectId of its 24 hexadecimal digits, `"$date"` for a date of ISO 8601 text with its offset, `"$numberLong"`, `"$numberDecimal"` and `"$uuid"`.

## Safety

- **No operator injection.** A value of `params` can't hold a key that starts with `$`, so it is never an operator, such as `{ "$ne": null }`. In an aggregation expression, such as in `$expr`, a projection or a `$group`, a parameter is sent inside `$literal`, so that `"$status"` is text, not a field. A parameter can't stand where MongoDB reads names or conditions: a whole filter or update, what an update operator holds, a stage, a sort, or the names of `$lookup` and `$rename`.
- **No server-side JavaScript, and an `aggregate` that only reads.** `$where`, `$function` and `$accumulator` are refused, and so are `$out` and `$merge`.
- **Collections that exist.** When the service starts, the connector checks that the collection of every query exists, since MongoDB makes a misspelt one on the first insert into it, and a step's own operation the first time it runs. `verify = false` starts the service without the check.
- **What is atomic.** Each operation is one command of MongoDB's. A change to one document is all or nothing; an operation on several, such as `updateMany`, that fails part way has made some of its changes, and for `insertMany` the error says how many it inserted. Most failures, those of a request, a value or a collection, happen before anything is sent.
- **Nothing silently wrong.** A 64-bit integer or a decimal that a JavaScript number can't hold exactly fails with `MONGODB_UNSAFE_NUMBER`, naming its field, rather than be rounded. An ObjectId is its hexadecimal digits, a date ISO 8601 in UTC, and a UUID its text.
- **No data in errors or events.** A duplicate key and a document that fails validation are said in the connector's own words, from the names of the index's fields; in any other message of MongoDB's, documents and quoted text are written `…`.

What an operation may do is up to the script and the database user. Give the user only the privileges the service needs, and set `readOnly = true` for a connector that only reads: it then refuses every write before anything is sent.

## Config

| Setting                    | Default   | Meaning                                                                                                                       |
| -------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `uri`                      |           | Required. `mongodb://host:27017` or `mongodb+srv://cluster.example.com`, with MongoDB's options after `?`                     |
| `database`                 |           | Required. The database the connector works in                                                                                 |
| `user`, `password`         |           | The user it signs in as, when the uri doesn't say                                                                             |
| `tlsCa`                    |           | The certificate of the authority to trust, in PEM; it turns TLS on                                                            |
| `readOnly`                 | `false`   | Whether the connector refuses every write                                                                                     |
| `poolSize`                 | `10`      | How many connections it keeps at most                                                                                         |
| `timeout`                  | `30000`   | Milliseconds an attempt may take: finding a server, connecting, and running the operation, which MongoDB stops at `maxTimeMS` |
| `maxDocuments`             | `1000`    | Documents a step may get; a `find` or a pipeline that gives more fails, without the rest being read                           |
| `retryCount`, `retryDelay` | `0`, `0`  | Retries, only of what can't have changed anything                                                                             |
| `verify`                   | `true`    | Whether the collections of the queries are checked when the service starts                                                    |
| `applicationName`          | `tessere` | The connections' `appName`                                                                                                    |

A uri that sets what these settings say, `appName`, `maxPoolSize`, `serverSelectionTimeoutMS`, `connectTimeoutMS` or `waitQueueTimeoutMS`, stops the service from starting. An operation is tried again only when no server could be reached, when a server that isn't the primary refused it, or, for a read, when its connection failed; never after a timeout. The driver's own retryable reads and writes stay as the uri says.

## Failures

A step that fails has one of these codes: `MONGODB_INVALID_REQUEST`, `MONGODB_INVALID_QUERY`, `MONGODB_INVALID_VALUE`, `MONGODB_CONSTRAINT`, `MONGODB_READ_ONLY`, `MONGODB_PERMISSION`, `MONGODB_CONNECTION`, `MONGODB_TIMEOUT`, `MONGODB_TOO_MANY_DOCUMENTS`, `MONGODB_UNSAFE_NUMBER` and `MONGODB_ERROR`. The error gives MongoDB's number for it, `serverCode`, and its name, `codeName`, and for a unique index its name and the names of its fields. The [Reference](../../../docs/reference.md#mongodbconnector) says when each code happens.

## Events

| Event             | Level | When                                                |
| ----------------- | ----- | --------------------------------------------------- |
| `queries.checked` | debug | The collections of the queries were found           |
| `call.completed`  | debug | An operation completed                              |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat |
| `call.failed`     | warn  | An operation failed                                 |

None holds the value of a parameter or a document.

## Testing

`npm test connector-mongodb` runs the connector's unit tests, which need no database. [src/MongodbConnector.test.ts](src/MongodbConnector.test.ts) stands in for the driver's client, to try every request, failure, retry and setting. [src/Driver.test.ts](src/Driver.test.ts) runs the connector with the real driver against a stand-in for MongoDB's server: a server of the test's own that speaks MongoDB's wire protocol, records each command the driver sends, and gives the reply the test scripts. So it shows what the connector asks of MongoDB, and what it makes of the driver's own cursors, values and errors.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-mongodb
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
