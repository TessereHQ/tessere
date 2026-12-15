---
description: >-
  Read it before you read or write a MongoDB database: how filters, updates and pipelines are written in a script, ids,
  dates and decimals in and out, optional values, upserts, changing a document that others change too, and why a test
  with a mock doesn't see a wrong filter.
---

# MongoDB

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type MongodbConnector` lists its settings, the operations, and what a step sends and stores.

```tess
MongodbConnector(museum)
  Config
    uri = {{ config.mongodb_uri }}
    database = "museum"
  Queries
    // ...
    // Finds it and changes it at once, so that nobody else lends it in between.
    Query(lend-object)
      collection = "objects"
      operation = "findOneAndUpdate"
      filter
        _id
          "$oid" = ":id"
        // Also matches an object without a loan.
        loan = null
      update
        "$set"
          loan
            to = ":to"
            until
              "$date" = ":until"
```

```tess
ConnectorStep(object)
  connector = @museum
  options
    query = @lend-object
    params
      id = {{ params.id }}
      // ...

// The object as it is now, or null if none matched.
DataStep(result)
  resolver
    lent = {{ state.object.document !== null }}
```

A step gives a `query`, or the `collection`, `operation` and the rest itself. Prefer a `Query`: the start checks its form, and that its collection exists, while a step's own operation is checked when it first runs. Nothing checks the fields: a misspelt one in a filter finds nothing, and one in `"$set"` is added.

## Filters and updates

- **A key with a `$` or a dot needs quotes:** `"$set"`, `"size.height"`. A list of documents, such as a pipeline, has a `-` before each.
- **No expression stands in a filter or an update.** A value that varies is a parameter, the whole string `":name"`, and the step gives it in `params`. In `"^:name"` it is plain text. It is only ever a value: not a key, a sort direction, a whole filter, or what `"$set"` holds. Nor can its value bring an operator along: `{ $ne: null }` is refused.
- **`params` gives exactly the names that are used.** One too few, one too many or an `undefined` fails the step when it runs, so write `{{ params.room ?? null }}`. `validate` doesn't compare them.
- **A `null` in a filter matches documents where the field is `null` or missing,** and not every document. Where it should mean "any", make an `"$or"` of `room = ":room"` and an `"$expr"` with `"$eq" = [":room", null]`.
- An update needs an operator such as `"$set"`, and an update or a delete needs a `filter`: the name alone, `filter`, is an empty one, for every document. `validate` and a mocked test accept what is wrong here, and the start refuses it, with or without a database.
- In an update, a `null` is stored. To leave a field as it is, use a pipeline, where `"$$NOW"` is the time:

```tess
update
  - "$set"
      // ...
      room
        "$ifNull" = [":room", "$room"]
      changed = "$$NOW"
```

## Ids, dates and numbers

**A value goes as JSON has it, so an id or a date as text matches nothing,** and nothing fails. Name the type where the value stands, as `lend-object` does:

- `"$oid"` takes 24 hexadecimal digits, and any other text fails the step: check it in `Params`, with `id: string` and `pattern = "[0-9a-f]{24}"`.
- `"$date"` takes a day, or a date-time with an offset or a `Z`. `"$numberDecimal"` takes text, which keeps it exact. `"$numberLong"` and `"$uuid"` are there too.
- None of them takes `null` or a list. For a list of ids, compare in an expression: `"$in"` with `"$map"` and `"$toObjectId"`, within `"$expr"`.
- A document given as one parameter, `document = ":object"`, keeps its ids and dates as text. Write out its fields instead.
- **What a step stores is plain again:** an id is its digits, a date is text such as `2027-09-01T00:00:00.000Z`, a decimal is a number. A number that JavaScript can't hold exactly fails the step, as an average of decimals may: `"$round"` it, or give it as `"$toString"`.

## What a step stores

`documents`, the first of them as `document`, `count`, `insertedIds`, and the first of those as `insertedId`.

- **Finding nothing is no failure:** `document` is `null` and `count` is `0`, so check it before you read from it.
- A `Result` refuses a field that it doesn't declare, so give a `projection`. It gives `_id` too, unless it says `_id = 0`. More than 1000 documents fail the step, rather than be cut off: use `limit`, or raise `maxDocuments`.
- **`count` of an update is how many matched,** also when they had the value already. `updateOne` and `updateMany` give no document. `findOneAndUpdate` and `findOneAndReplace` give the document **after** the change, not before, as the driver does by default. `findOneAndDelete` gives the one it deleted.

## Changes at the same time

**There are no transactions,** so each step stands on its own, and what it changed stays when a later one fails. Keep what belongs together in one document, and put the condition of a change in its `filter`, as `lend-object` does: a step that looks first and another that changes lets two calls lend the same object.

To add a document unless it is there, use an upsert, with a unique index on the field of its filter. Its `count` is `1` in both cases, and **`insertedId` tells them apart:** it is `null` when the document was there.

```tess
operation = "updateOne"
filter
  number = ":number"
update
  "$setOnInsert"
    title = ":title"
    // ...
upsert = true
```

## What fails the step

A unique index or a validation that refuses a document, a timeout and a server that doesn't answer fail the step, and the workflow with it, and nothing can catch that. `insertMany` stops at the first document that is refused, and those before it stay. `retryCount` repeats only what can't have changed anything. A change that timed out may have been made.

## The connection

- A `uri` often holds the password, so take it whole from `%secret(MONGODB_URI)%` in the root block's `Config`. `user` and `password` may also stand apart from it: add the database that knows the user to the `uri`, if that isn't `admin`. TLS and a replica set are options of the `uri`, as in `?tls=true`.
- **With `Queries`, nothing starts without the database, or without one of their collections.** `verify = false` leaves that to their first run, and lets an insert make the collection.
- It can't make an index, so say in the script which collections and indexes it expects. Not there either: change streams, `bulkWrite`, `distinct`, `"$out"`, `"$merge"`, `arrayFilters`, a collation and a hint.

## Test it

```tess
// The object after the change, as the step stores it.
response
  documents
    - _id = "6b1a01c0a1b2c3d4e5f60718"
      title = "Harbour at dawn"
  document
    _id = "6b1a01c0a1b2c3d4e5f60718"
    title = "Harbour at dawn"
  count = 1
```

**A mock asks no database.** A misspelt field or operator, an id compared as text and a name in `params` that the query doesn't use all pass. So give the `request` with all its `params`, write the `response` with ids and dates as text, and tell the user that the queries are untested. A unique index that refuses is an `error` with the `code` `MONGODB_CONSTRAINT`, and a server that can't be reached one with `MONGODB_CONNECTION`.
